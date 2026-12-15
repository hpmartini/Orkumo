/**
 * Remote access for the iOS app (Issue #120).
 *
 * Opt-in via the Admin setting "Remote-/Cluster-Zugang" (applied at boot) or DEVORBIT_REMOTE=true. The server is then meant to be reached through
 * `tailscale serve` (HTTPS proxy on the tailnet to localhost). Every request that
 * is not a direct loopback request needs the pairing token, sent as
 * `X-DevOrbit-Token` header; the `token` query param only for WebSocket upgrades under /api and SSE.
 * Without the opt-in nothing changes: no token, no extra CORS origin.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getDataPath } from './dataPath.js';

// Capacitor's WKWebView serves the bundled app from this origin.
export const CAPACITOR_ORIGIN = 'capacitor://localhost';

export const isRemoteEnabled = () => process.env.DEVORBIT_REMOTE === 'true';

let envAtBoot = null;
/**
 * Boot: the saved Admin setting turns remote access on through DEVORBIT_REMOTE, so every reader
 * (host, modules) sees one value; an explicit DEVORBIT_REMOTE wins. Takes effect on the next start.
 * @param {boolean} saved settings.json `remoteAccess`
 */
export function applyRemoteSetting(saved) {
  envAtBoot = process.env.DEVORBIT_REMOTE ?? null;
  if (saved === true && envAtBoot === null) process.env.DEVORBIT_REMOTE = 'true';
}
/** DEVORBIT_REMOTE as set before boot, null when the Admin setting decides */
export const remoteEnv = () => envAtBoot;

// On a shared machine (VPS) every local process reaches loopback; DEVORBIT_TRUST_LOOPBACK=false makes it pair too.
export const trustsLoopback = () => process.env.DEVORBIT_TRUST_LOOPBACK !== 'false';

export const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
// Set by proxies (tailscale serve, reverse proxies): a loopback peer carrying them speaks for a remote client.
const FORWARD_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'forwarded',
  'tailscale-user-login',
];

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// Browsers send Origin on cross-site POSTs; cors() is open, so host-launching routes refuse non-loopback origins.
export function isLoopbackOrigin(origin) {
  if (!origin) return true;
  try {
    return LOCAL_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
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
 * Direct request from this machine, not relayed by a proxy on its behalf. The Host header must
 * name loopback too: that rejects DNS rebinding (attacker domain resolving to 127.0.0.1) and
 * proxies like `tailscale serve`, which keep the tailnet name as Host.
 */
export function isLocalRequest(req) {
  if (!LOOPBACK.has(req.socket?.remoteAddress)) return false;
  if (!LOCAL_HOSTS.has(hostName(req.headers.host))) return false;
  return !FORWARD_HEADERS.some((h) => req.headers[h] !== undefined);
}

// Per-launch secret Electron main adds to its own windows' requests (electron/rendererSecret.js);
// it reaches the server over the fork IPC channel (server/services/rendererSecretChannel.js).
let rendererSecret = Buffer.alloc(0);
/** @param {string} value the secret main sent; shorter than 32 bytes disables it */
export function setRendererSecret(value) {
  rendererSecret = Buffer.from(value ?? '');
}

/** Request from the Electron renderer of this launch (header `x-orkumo-renderer`) */
export function hasRendererSecret(req) {
  const sent = Buffer.from(String(req.headers['x-orkumo-renderer'] ?? ''));
  return (
    rendererSecret.length >= 32 &&
    sent.length === rendererSecret.length &&
    crypto.timingSafeEqual(sent, rendererSecret)
  );
}

/** This machine's own UI: a direct loopback request from a loopback page or the Electron renderer */
export const isLocalAdmin = (req) =>
  isLocalRequest(req) && (isLoopbackOrigin(req.headers.origin) || hasRendererSecret(req));

/**
 * The web UI reached through `tailscale serve`: a valid pairing token AND a page Origin of the same
 * host the request names (the proxy keeps the tailnet name as Host). The token alone is no proof:
 * the `orkumo` CLI sends it too (orkumo.json), but never an Origin.
 */
export function isRemoteUiRequest(req) {
  const origin = req.headers.origin;
  if (!origin || !hasValidToken(req)) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/**
 * Orkumo's own UI: the Electron renderer (secret), a page on a loopback origin, or the remote web
 * UI (isRemoteUiRequest). A request without Origin (the `orkumo` CLI, curl) is an agent's. Tells UI
 * from agent for the C4 guards; an agent that forges these headers passes: this is no login.
 */
export const isUiRequest = (req) =>
  hasRendererSecret(req) ||
  (!!req.headers.origin && isLoopbackOrigin(req.headers.origin)) ||
  isRemoteUiRequest(req);

const secrets = new Map();

/** Random secret, created on first use and kept in the data dir (mode 600). */
function secret(name) {
  let value = secrets.get(name);
  if (value) return value;
  const file = path.join(getDataPath(), name);
  try {
    value = fs.readFileSync(file, 'utf8').trim();
  } catch {
    value = '';
  }
  if (!value) {
    value = crypto.randomBytes(32).toString('base64url');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value, { mode: 0o600 });
  }
  secrets.set(name, value);
  return value;
}

/** Pairing token. */
export const getToken = () => secret('remote-token');

/** Constant-time comparison; hashing first equalises lengths for timingSafeEqual. */
export const sameSecret = (candidate, expected) => {
  const hash = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(hash(candidate), hash(expected));
};

export function isValidToken(candidate) {
  if (typeof candidate !== 'string' || !candidate) return false;
  return sameSecret(candidate, getToken());
}

/**
 * Path secret for `tailscale serve`: set up with `http://127.0.0.1:<port>/<secret>` as target, only
 * serve's relayed requests arrive under that prefix. That is what makes its identity headers
 * (Tailscale-User-Login) believable: any other local process can set them, but does not know the path.
 */
export const getServeSecret = () => secret('serve-secret');

const viaServe = new WeakSet();

/** Strips the serve prefix from `req.url` and remembers the request; any other request stays as it is. */
export function takeServePrefix(req) {
  if (!isRemoteEnabled()) return;
  const length = getServeSecret().length + 1;
  const rest = req.url.slice(length);
  if (rest && rest[0] !== '/' && rest[0] !== '?') return;
  if (!sameSecret(req.url.slice(0, length), `/${getServeSecret()}`)) return;
  req.url = rest.startsWith('/') ? rest : `/${rest}`;
  viaServe.add(req);
}

/** True for a request that came in under the serve prefix (takeServePrefix). */
export const isViaServe = (req) => viaServe.has(req);

/**
 * EventSource and WebSocket cannot set headers; only they may carry the token in the URL (logs,
 * history). Every upgrade under /api: the PTY, relayed PTYs (`/api/modules/<id>/.../pty`) and
 * code-server's WebSockets (`/api/code-server/proxy/...`, also relayed).
 */
function allowsQueryToken(req, url) {
  if (url.pathname.startsWith('/api/') && req.headers.upgrade?.toLowerCase() === 'websocket')
    return true;
  return req.method === 'GET' && (req.headers.accept ?? '').includes('text/event-stream');
}

function tokenFrom(req) {
  const header = req.headers['x-devorbit-token'];
  if (typeof header === 'string') return header;
  const url = new URL(req.url, 'http://x');
  if (!allowsQueryToken(req, url)) return undefined;
  return url.searchParams.get('token') ?? undefined;
}

/** Renderer of a packaged Electron app: "file://" on WebSocket upgrades, "null" on module scripts. */
export const isOpaqueOrigin = (origin) => origin === 'null' || origin === 'file://';

/**
 * Valid pairing token on the request (remote mode only). Unlike loopback reach or a cookie the
 * token is no ambient credential: a foreign page cannot attach it, so its Origin does not matter.
 */
export const hasValidToken = (req) => isRemoteEnabled() && isValidToken(tokenFrom(req));

const authorizers = [];

/**
 * Extra sync check a module adds (docs/MODULES.md, ctx.addAuthorizer): `fn(req) === true` lets a
 * non-local request in without the pairing token. A throwing authorizer counts as a no.
 * @returns {() => void} removes it again (module unload)
 */
export function addAuthorizer(fn) {
  if (typeof fn !== 'function') throw new Error('authorizer must be a function');
  authorizers.push(fn);
  return () => {
    const i = authorizers.indexOf(fn);
    if (i !== -1) authorizers.splice(i, 1);
  };
}

const passesAuthorizer = (req) =>
  authorizers.some((fn) => {
    try {
      return fn(req) === true;
    } catch {
      return false;
    }
  });

/**
 * How a request may pass the gate: `local` (trusted loopback), `open` (remote access off),
 * `authorizer` (a module authorizer said yes), `token` (pairing token), or null (refused).
 * The authorizer goes first: a request it accepts counts as such even if it carries a token.
 */
function gateVia(req) {
  if (trustsLoopback() && isLocalRequest(req)) return 'local';
  if (!isRemoteEnabled()) return 'open';
  if (passesAuthorizer(req)) return 'authorizer';
  return isValidToken(tokenFrom(req)) ? 'token' : null;
}

/** True when the request may proceed. Used for HTTP requests and WebSocket upgrades alike. */
export function isAuthorized(req) {
  return gateVia(req) !== null;
}

const passedVia = new WeakMap();

/** How the request passed requireRemoteToken (see gateVia), null if it did not run */
export const authVia = (req) => passedVia.get(req) ?? null;

export function requireRemoteToken(req, res, next) {
  // CORS preflights carry no custom headers; the cors middleware answers them before this runs.
  const via = gateVia(req);
  if (via === null) return res.status(401).json({ error: 'Pairing token missing or invalid' });
  passedVia.set(req, via);
  next();
}

/** Deep link the app understands; also what a QR code would encode. */
export function pairingLink(serverUrl) {
  const params = new URLSearchParams({ url: serverUrl, token: getToken() });
  return `devorbit://pair?${params.toString()}`;
}

/** For tests: forget the cached token so a new data dir takes effect. */
export function resetTokenCache() {
  secrets.clear();
}
