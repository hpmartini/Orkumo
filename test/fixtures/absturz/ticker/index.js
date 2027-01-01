// A module whose own timer throws after `GET /boom` (server) and whose view dies when told to (ui.js)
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
  },
};
