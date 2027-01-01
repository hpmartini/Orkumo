// A module whose own timer throws after `GET /boom` (server) and whose view dies when told to (ui.js)
import net from 'net';

export default {
  id: 'ticker',
  name: 'Ticker',
  ui: './ui.js',
  mode: { label: 'Ticker', icon: 'Timer' },
  register(ctx) {
    ctx.router.get('/boom', (_req, res) => {
      setTimeout(() => {
        throw new Error('ticker timer failed');
      }, 5);
      res.json({ ok: true });
    });
    // errors that name no line of this file: a thrown text, a socket error nobody handles
    ctx.router.get('/boom-text', (_req, res) => {
      setTimeout(() => {
        throw 'plain text';
      }, 5);
      res.json({ ok: true });
    });
    ctx.router.get('/boom-bare', (_req, res) => {
      setTimeout(() => {
        throw Object.create(null);
      }, 5);
      res.json({ ok: true });
    });
    ctx.router.get('/boom-socket', (_req, res) => {
      net.connect(1, '127.0.0.1');
      res.json({ ok: true });
    });
  },
};
