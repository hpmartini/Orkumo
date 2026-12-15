/**
 * Login for Orkumo's Vite previews (E-60, option a). A preview listens on the tailnet or LAN
 * (`--host 100.x`, default 0.0.0.0) and its /api proxy reaches the API from loopback, where the
 * API grants full local access; Vite also serves the source tree and /@fs. So every request and
 * WebSocket upgrade that does not come from this machine needs the preview key: once through the
 * login page (cookie, 30 days) or as `X-DevOrbit-Token` header.
 *
 * One key for every preview: `~/.config/orkumo/preview-token` (mode 600, created on first use;
 * its content may be replaced by an own password, read at server start).
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { LOOPBACK, isLocalRequest, sameSecret } from '../server/services/remoteAccess.js';

const LOGIN_PATH = '/__orkumo/login';
const COOKIE = 'orkumo_preview';
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60;
const MAX_FAILURES = 10;
// Expired entries are pruned once this many addresses are tracked
const MAX_TRACKED_ADDRESSES = 1000;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FORM_BYTES = 4096;

export const defaultTokenFile = () =>
  process.env.ORKUMO_PREVIEW_TOKEN_FILE ||
  path.join(os.homedir(), '.config', 'orkumo', 'preview-token');

/** The key, created on first use; null when it can neither be read nor created (fail closed) */
function readKey(file) {
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    if (value) return value;
  } catch {
    // missing: create below
  }
  try {
    const value = crypto.randomBytes(18).toString('base64url');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value, { mode: 0o600, flag: 'wx' });
    return value;
  } catch {
    return null;
  }
}

const hostName = (host) => {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return '';
  }
};

/**
 * This machine: loopback (remoteAccess's rules, incl. no proxy headers), or a connection from
 * this machine to its own tailnet/LAN address. WireGuard binds a peer to its tailnet IP and a
 * spoofed TCP source never completes the handshake, so remote == local address is this machine.
 * The Host must name that address too, else a DNS-rebound page on this machine would pass.
 */
export function isFromThisMachine(req) {
  if (isLocalRequest(req)) return true;
  const { remoteAddress, localAddress } = req.socket ?? {};
  // loopback is isLocalRequest's call alone (it refuses proxy-relayed requests)
  if (!remoteAddress || remoteAddress !== localAddress || LOOPBACK.has(remoteAddress)) return false;
  return (
    hostName(req.headers.host).replace(/^\[|\]$/g, '') === remoteAddress.replace(/^::ffff:/, '')
  );
}

function cookieValue(req) {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return undefined;
}

/** A write or upgrade from a page of another origin (other port, other site) rides the cookie: refuse */
function foreignOrigin(req) {
  const origin = req.headers.origin;
  const risky = req.headers.upgrade || !['GET', 'HEAD'].includes(req.method);
  if (!origin || !risky) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

/** Only a path on this server, never `//host` or `/\host` */
const safeNext = (next) => (typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : '/');

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function loginPage(next, error) {
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Orkumo-Vorschau · Anmelden</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
    background: #172340; color: #e8eefa;
    font: 16px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 360px; background: #1e2c50; border: 1px solid #34497a;
    border-radius: 12px; padding: 28px 24px; }
  h1 { margin: 0 0 4px; font-size: 20px; line-height: 1.3; letter-spacing: -0.01em; }
  p { margin: 0 0 20px; color: #a8bbe2; font-size: 14px; }
  code { font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; color: #c9d6f0; white-space: nowrap; }
  label { display: block; font-size: 14px; margin-bottom: 6px; }
  input { width: 100%; min-height: 44px; padding: 10px 12px; border-radius: 8px;
    border: 1px solid #34497a; background: #101a33; color: inherit; font: inherit; caret-color: #60a5fa; }
  ::selection { background: #2563eb; color: #fff; }
  input:focus-visible, button:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
  button { width: 100%; min-height: 44px; margin-top: 16px; border: 0; border-radius: 8px;
    background: #2563eb; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button:hover { background: #1d4ed8; }
  .error { margin: 12px 0 0; color: #fb7185; font-size: 14px; }
</style>
</head>
<body>
<main>
  <h1>Orkumo-Vorschau</h1>
  <p>Schlüssel aus <code>~/.config/orkumo/preview-token</code> auf dem Mac. Gilt 30 Tage für alle Vorschauen dieses Hosts.</p>
  <form method="post" action="${LOGIN_PATH}">
    <input type="hidden" name="next" value="${escapeHtml(safeNext(next))}">
    <label for="password">Schlüssel</label>
    <input id="password" name="password" type="password" autocomplete="current-password" autofocus required${error ? ' aria-invalid="true" aria-describedby="error"' : ''}>
    ${error ? `<p class="error" id="error" role="alert">${escapeHtml(error)}</p>` : ''}
    <button type="submit">Anmelden</button>
  </form>
</main>
</body>
</html>`;
}

function readForm(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > MAX_FORM_BYTES) {
        req.destroy();
        resolve(new URLSearchParams());
      }
    });
    req.on('end', () => resolve(new URLSearchParams(body)));
    req.on('error', () => resolve(new URLSearchParams()));
  });
}

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

/** Vite plugin: the gate for `vite` (dev) and `vite preview` */
export function previewLogin({ tokenFile = defaultTokenFile() } = {}) {
  let key;
  let cookieToken;
  const failures = new Map();

  const ensureKey = () => {
    if (key === undefined) {
      key = readKey(tokenFile);
      // The cookie carries a value derived from the key, never the key itself
      cookieToken =
        key && crypto.createHmac('sha256', key).update('orkumo-preview-v1').digest('base64url');
    }
    return key;
  };

  const loggedIn = (req) => {
    if (!ensureKey()) return false;
    const cookie = cookieValue(req);
    if (cookie && sameSecret(cookie, cookieToken)) return true;
    const header = req.headers['x-devorbit-token'];
    if (typeof header !== 'string' || !header) return false;
    // The header carries the key itself, so it shares the login form's rate limit
    const ip = req.socket?.remoteAddress ?? '';
    if (blocked(ip)) return false;
    if (sameSecret(header, key)) return true;
    recordFailure(ip);
    return false;
  };

  const blocked = (ip) => {
    const entry = failures.get(ip);
    if (!entry || entry.until < Date.now()) return false;
    return entry.count >= MAX_FAILURES;
  };
  const recordFailure = (ip) => {
    if (failures.size >= MAX_TRACKED_ADDRESSES) {
      for (const [k, v] of failures) if (v.until < Date.now()) failures.delete(k);
    }
    const entry = failures.get(ip);
    if (!entry || entry.until < Date.now())
      failures.set(ip, { count: 1, until: Date.now() + FAILURE_WINDOW_MS });
    else entry.count += 1;
  };

  async function handleLogin(req, res) {
    const url = new URL(req.url, 'http://x');
    if (req.method !== 'POST') {
      return send(res, 200, loginPage(url.searchParams.get('next')), {
        'Content-Type': 'text/html; charset=utf-8',
      });
    }
    const ip = req.socket?.remoteAddress ?? '';
    if (blocked(ip)) {
      return send(
        res,
        429,
        loginPage('/', 'Zu viele Fehlversuche. In 15 Minuten erneut versuchen.'),
        {
          'Content-Type': 'text/html; charset=utf-8',
        }
      );
    }
    const form = await readForm(req);
    const password = form.get('password') ?? '';
    const next = safeNext(form.get('next'));
    if (!ensureKey() || !password || !sameSecret(password, key)) {
      recordFailure(ip);
      return send(
        res,
        401,
        loginPage(next, 'Schlüssel stimmt nicht. Inhalt der Datei auf dem Mac erneut kopieren.'),
        {
          'Content-Type': 'text/html; charset=utf-8',
        }
      );
    }
    failures.delete(ip);
    return send(res, 303, '', {
      Location: next,
      'Set-Cookie': `${COOKIE}=${cookieToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}`,
    });
  }

  function gate(req, res, next) {
    if (isFromThisMachine(req)) return next();
    if (foreignOrigin(req)) return send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain' });
    if (new URL(req.url, 'http://x').pathname === LOGIN_PATH) return handleLogin(req, res);
    if (loggedIn(req)) return next();
    const wantsPage = req.method === 'GET' && (req.headers.accept ?? '').includes('text/html');
    if (wantsPage) {
      return send(res, 401, loginPage(req.url), { 'Content-Type': 'text/html; charset=utf-8' });
    }
    return send(res, 401, 'Login required', { 'Content-Type': 'text/plain' });
  }

  /** WebSocket upgrades (HMR, /api proxy) bypass middlewares: answer before Vite's listeners see them */
  function guardUpgrades(httpServer) {
    if (!httpServer) return;
    const emit = httpServer.emit;
    httpServer.emit = function (event, req, socket, ...rest) {
      if (event === 'upgrade' && !isFromThisMachine(req)) {
        const status = foreignOrigin(req)
          ? '403 Forbidden'
          : loggedIn(req)
            ? null
            : '401 Unauthorized';
        if (status) {
          socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
          return true;
        }
      }
      return emit.call(this, event, req, socket, ...rest);
    };
  }

  const install = (server) => {
    ensureKey();
    // Registered directly (not returned) so it runs before Vite's proxy and its own middlewares
    server.middlewares.use(gate);
    guardUpgrades(server.httpServer);
  };

  return {
    name: 'orkumo-preview-login',
    configureServer: install,
    configurePreviewServer: install,
  };
}
