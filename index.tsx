import React from 'react';
import ReactDOM from 'react-dom/client';
import { configureLinks } from '@hpmartini/agents-ui';
import App from './App';
import { APP_NAME } from './constants';
import { pairing } from './utils/apiConfig';
import { installRemoteAuth } from './utils/remoteClient';
// last: utilities win over the CSS the components bring along
import './index.css';

// Set document title
document.title = APP_NAME;

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

// Paired (Electron via ORKUMO_REMOTE, browser via the `#pair=` link): every request carries the token.
if (pairing) {
  installRemoteAuth(pairing, () => console.error('[Remote] Pairing token rejected by the server'));
}

// Links (agents-ui): the system browser through Electron's shell; its BrowserView frames any site
configureLinks({
  openExternal: window.electronAPI?.openExternal,
  embedsAnySite: !!window.electronAPI?.browserView,
});

// Bundled clients (iOS app in DevHub-pro) use their own entry around App, apiConfig and remoteClient.
ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// After the start, never in index.html: there it blocks the window until the font server answers
const fonts = document.createElement('link');
fonts.rel = 'stylesheet';
fonts.href =
  'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap';
document.head.append(fonts);
