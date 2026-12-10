// Two local pages for the browser-tab evidence (split-browser AC-5): /a links to /b, /redirect
// replaces itself with /b on load (two quick navigations). Synthetic content only.
//   node scripts/review/split-browser-pages.cjs [port=3697]
const http = require('http');

const port = Number(process.argv[2] || 3697);
const page = (title, body) =>
  `<!doctype html><title>${title}</title><body style="font:16px system-ui;padding:24px"><h1>${title}</h1>${body}</body>`;
const pages = {
  '/a': page('Page A', '<a id="to-b" href="/b">Go to page B</a>'),
  '/b': page('Page B', '<p>Second page</p>'),
  '/redirect': page('Redirecting', '<script>location.replace("/b")</script>'),
};

http
  .createServer((req, res) => {
    const html = pages[req.url.split('?')[0]];
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html ?? page('Not found', ''));
  })
  .listen(port, '127.0.0.1', () => console.log(`pages on http://127.0.0.1:${port}`));
