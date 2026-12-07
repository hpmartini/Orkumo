/**
 * API configuration utility for handling different environments
 * (Vite dev server with proxy vs Electron production with direct API calls)
 */

import { PORTS } from '../config/defaults';
import { browserPairing, parsePairingLink, readPairing, type Pairing } from './remoteClient';
import { getBackend } from './backendTarget';

// Detect if running in Electron
// In production: file:// protocol
// In dev mode: check for electronAPI which is exposed by preload.js
export const isElectron =
  typeof window !== 'undefined' &&
  (window.location.protocol === 'file:' || typeof window.electronAPI !== 'undefined');

// Server port: in Electron the main process owns the backend and reports the port
// it actually bound (SERVER_PORT / .env.local). Falling back to the compiled-in
// default silently breaks every request whenever the port is customised.
const SERVER_PORT =
  (typeof window !== 'undefined' && window.electronAPI?.serverPort) || PORTS.server;

/** A bundle loaded from a non-web origin (e.g. capacitor://) has no server of its own. */
export const isBundledOrigin = (protocol: string): boolean => !/^(https?|file):$/.test(protocol);

// Bundled client such as the iOS app from DevHub-pro: talks to the paired Mac (remoteClient).
export const isNativeApp =
  typeof window !== 'undefined' && isBundledOrigin(window.location.protocol);
// Electron as client of another machine's server (ORKUMO_REMOTE): pairing comes from the main process.
const remoteLink = typeof window !== 'undefined' ? window.electronAPI?.remoteLink : null;
// Browser served by this server (Safari through `tailscale serve`): paired by the `#pair=` link.
export const pairing = isNativeApp
  ? readPairing()
  : remoteLink
    ? parsePairingLink(remoteLink)
    : typeof window !== 'undefined' && !isElectron
      ? browserPairing()
      : null;

/** Server origin when the API is not same-origin (Electron, iOS app); '' otherwise. */
export const serverOrigin = (native: boolean, paired: Pairing | null, electron: boolean): string =>
  native ? (paired?.url ?? '') : electron ? (paired?.url ?? `http://localhost:${SERVER_PORT}`) : '';

const SERVER_ORIGIN = serverOrigin(isNativeApp, pairing, isElectron);

// Backend target (docs/MODULES.md): another instance relayed by a module route of this server
const BACKEND_PREFIX = getBackend()?.prefix ?? '';

/**
 * Whether this client can prove to the server that it is the app itself: only the local Electron
 * renderer, whose requests main marks with the renderer secret. A browser (dev UI, the page served
 * through `tailscale serve`), the iOS app, an Electron paired to another machine (pairing token
 * only) and a relayed backend target cannot, and the server refuses their owner-only requests.
 */
export const canProveOwner = (client: {
  electron: boolean;
  paired: boolean;
  backendPrefix: string;
}): boolean => client.electron && !client.paired && !client.backendPrefix;

export const isOwnerClient = canProveOwner({
  electron: isElectron,
  paired: pairing !== null,
  backendPrefix: BACKEND_PREFIX,
});

// Base URL for API requests
export const API_BASE_URL = `${SERVER_ORIGIN}/api${BACKEND_PREFIX}`;

// WebSocket URL for PTY terminal connections; `/api/...` paths go to the backend target
export const getWsUrl = (path: string = '/api/pty'): string => {
  const target = path.startsWith('/api/') ? `/api${BACKEND_PREFIX}${path.slice(4)}` : path;
  if (SERVER_ORIGIN) {
    return `${SERVER_ORIGIN.replace(/^http/, 'ws')}${target}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${target}`;
};

// SSE URL for Server-Sent Events: follows API_BASE_URL, so the backend target too
export const getSSEUrl = (path: string): string => {
  return `${API_BASE_URL}${path.startsWith('/') ? path.slice(4) : path}`;
};
