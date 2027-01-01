// The neighbour that has to keep running
export default {
  id: 'ruhig',
  name: 'Ruhig',
  ui: './ui.js',
  mode: { label: 'Ruhig', icon: 'Leaf' },
  register(ctx) {
    ctx.router.get('/ping', (_req, res) => res.json({ ok: true }));
  },
};
