// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { createServer } from 'vite';
import { WebSocketServer } from 'ws';
import { previewLogin, isFromThisMachine } from '../config/previewLogin.js';

// A tailnet peer: the request names the tailnet address, not loopback, so the gate treats it as remote
const REMOTE_HOST = '100.64.0.9:5801';
const TOKEN = 'test-preview-key';

// Created up front: the /@fs case below names a file inside it
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-preview-login-'));
let vite;
let api;
let port;

function request({ method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: p, headers: { host: REMOTE_HOST, ...headers } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** Raw WebSocket upgrade; resolves with the status line the server answers */
function upgrade(p, headers = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const all = {
        host: REMOTE_HOST,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...headers,
      };
      const lines = Object.entries(all).map(([k, v]) => `${k}: ${v}`);
      socket.write(`GET ${p} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
    });
    socket.once('data', (d) => {
      resolve(d.toString().split('\r\n')[0]);
      socket.destroy();
    });
    socket.on('error', reject);
  });
}

async function login(password = TOKEN, extra = {}) {
  return request({
    method: 'POST',
    path: '/__orkumo/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...extra },
    body: new URLSearchParams({ password, next: '/api/ping' }).toString(),
  });
}

beforeAll(async () => {
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>app</title>');
  fs.writeFileSync(path.join(dir, 'main.js'), 'export const secretSource = 1;');
  fs.writeFileSync(path.join(dir, 'preview-token'), `${TOKEN}\n`, { mode: 0o600 });

  // Stand-in for the Orkumo API behind Vite's /api proxy
  api = http.createServer((_req, res) => res.end('api ok'));
  new WebSocketServer({ server: api });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));

  vite = await createServer({
    configFile: false,
    root: dir,
    logLevel: 'silent',
    server: {
      host: '127.0.0.1',
      port: 0,
      proxy: { '/api': { target: `http://127.0.0.1:${api.address().port}`, ws: true } },
    },
    plugins: [previewLogin({ tokenFile: path.join(dir, 'preview-token') })],
  });
  await vite.listen();
  port = vite.httpServer.address().port;
});

afterAll(async () => {
  await vite?.close();
  await new Promise((r) => api?.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('preview login gate', () => {
  it('answers a remote page request without login with 401 and the login page', async () => {
    const res = await request({ headers: { accept: 'text/html' } });
    expect(res.status).toBe(401);
    expect(res.body).toContain('action="/__orkumo/login"');
    expect(res.body).not.toContain('<title>app</title>');
  });

  it.each(['/api/ping', '/main.js', '/@vite/client', `/@fs${dir}/main.js`])(
    'refuses %s without login',
    async (p) => {
      const res = await request({ path: p });
      expect(res.status).toBe(401);
      expect(res.body).not.toContain('secretSource');
    }
  );

  it('refuses API and HMR WebSocket upgrades without login', async () => {
    expect(await upgrade('/api/pty')).toMatch(/^HTTP\/1\.1 401/);
    expect(await upgrade('/', { 'sec-websocket-protocol': 'vite-hmr' })).toMatch(/^HTTP\/1\.1 401/);
  });

  it('lets loopback through without login', async () => {
    const res = await request({ path: '/api/ping', headers: { host: `127.0.0.1:${port}` } });
    expect(res.status).toBe(200);
    expect(res.body).toBe('api ok');
  });

  it('treats a loopback peer relayed by a proxy as remote', async () => {
    const res = await request({
      path: '/api/ping',
      headers: { host: `127.0.0.1:${port}`, 'x-forwarded-for': '100.64.0.9' },
    });
    expect(res.status).toBe(401);
  });

  it('rejects a wrong password', async () => {
    const res = await login('wrong');
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body).toContain('role="alert"');
  });

  it('logs in with the key: cookie (not the key) opens page, API, source and WebSockets', async () => {
    const res = await login();
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/api/ping');
    const cookie = res.headers['set-cookie'][0];
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toContain(TOKEN);
    const jar = cookie.split(';')[0];

    expect((await request({ headers: { cookie: jar, accept: 'text/html' } })).status).toBe(200);
    expect((await request({ path: '/api/ping', headers: { cookie: jar } })).body).toBe('api ok');
    expect((await request({ path: '/main.js', headers: { cookie: jar } })).body).toContain(
      'secretSource'
    );
    const origin = `http://${REMOTE_HOST}`;
    expect(await upgrade('/api/pty', { cookie: jar, origin })).toMatch(/^HTTP\/1\.1 101/);
    expect(
      await upgrade(`/?token=${vite.config.webSocketToken}`, {
        cookie: jar,
        origin,
        'sec-websocket-protocol': 'vite-hmr',
      })
    ).toMatch(/^HTTP\/1\.1 101/);
  });

  it('accepts the key as X-DevOrbit-Token header (curl)', async () => {
    const res = await request({ path: '/api/ping', headers: { 'x-devorbit-token': TOKEN } });
    expect(res.status).toBe(200);
  });

  it('refuses a logged-in WebSocket or write from a foreign origin', async () => {
    const jar = (await login()).headers['set-cookie'][0].split(';')[0];
    expect(await upgrade('/api/pty', { cookie: jar, origin: 'http://100.64.0.9:4401' })).toMatch(
      /^HTTP\/1\.1 403/
    );
    const post = await request({
      method: 'POST',
      path: '/api/ping',
      headers: { cookie: jar, origin: 'http://evil.example' },
    });
    expect(post.status).toBe(403);
  });

  it('only redirects to paths on this server after login', async () => {
    const res = await request({
      method: 'POST',
      path: '/__orkumo/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: TOKEN, next: '//evil.example/' }).toString(),
    });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/');
  });
});

describe('preview login without a readable key', () => {
  it('fails closed for remote requests', async () => {
    const closed = previewLogin({ tokenFile: '/dev/null/cannot-exist' });
    const handler = [];
    closed.configureServer({
      middlewares: { use: (fn) => handler.push(fn) },
      httpServer: null,
    });
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v;
      },
      end(b) {
        this.body = b;
      },
    };
    const req = {
      method: 'GET',
      url: '/',
      headers: { host: REMOTE_HOST },
      socket: { remoteAddress: '100.64.0.9', localAddress: '100.64.0.1' },
    };
    let passed = false;
    await handler[0](req, res, () => (passed = true));
    expect(passed).toBe(false);
    expect(res.statusCode).toBe(401);
  });
});

describe('isFromThisMachine', () => {
  const req = (remoteAddress, localAddress, host, headers = {}) => ({
    headers: { host, ...headers },
    socket: { remoteAddress, localAddress },
  });

  it('counts this machine on its own tailnet address as local', () => {
    expect(
      isFromThisMachine(req('100.107.167.100', '100.107.167.100', '100.107.167.100:5801'))
    ).toBe(true);
  });

  it('refuses a tailnet peer and a DNS-rebound name on this machine', () => {
    expect(isFromThisMachine(req('100.64.0.9', '100.107.167.100', '100.107.167.100:5801'))).toBe(
      false
    );
    expect(isFromThisMachine(req('100.107.167.100', '100.107.167.100', 'evil.example:5801'))).toBe(
      false
    );
  });
});

describe('login rate limit', () => {
  it('counts wrong X-DevOrbit-Token headers and then refuses even the right one', async () => {
    const withKey = (k) => request({ path: '/api/ping', headers: { 'x-devorbit-token': k } });
    for (let i = 0; i < 10; i++) expect((await withKey('wrong')).status).toBe(401);
    expect((await withKey(TOKEN)).status).toBe(401);
  });

  it('blocks an address after 10 wrong keys', async () => {
    let last;
    for (let i = 0; i < 11; i++) last = await login('wrong');
    expect(last.status).toBe(429);
    expect((await login()).status).toBe(429);
  });
});
