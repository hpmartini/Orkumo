import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createModuleHost } from '../server/services/moduleLoader.js';

const ROOT = process.cwd();
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

// #420: the Tailwind Play CDN recompiled on every DOM change, 60 % of the renderer's time under load
describe('Tailwind is compiled ahead of the page (#420)', () => {
  let tmp;
  let server;
  let host;

  afterEach(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    await host?.reload();
  });

  it('the page loads no in-browser compiler', () => {
    expect(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')).not.toContain('tailwindcss.com');
  });

  it('serves modules a stylesheet with their classes, host classes in cascade order', async () => {
    tmp = fs.mkdtempSync(path.join(ROOT, 'test/fixtures/tmp-styles-'));
    const dir = path.join(tmp, 'styled');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(
      path.join(dir, 'index.js'),
      "export default { id: 'styled', name: 'Styled', ui: './ui.js', register() {} };"
    );
    fs.writeFileSync(
      path.join(dir, 'ui.js'),
      "export const mount = (el) => { el.className = 'flex md:hidden mt-[137px] bg-gray-850'; };"
    );
    host = createModuleHost({ services: {}, logger, hostRoot: ROOT });
    const app = express();
    app.use('/api/modules', host.router);
    expect(await host.load(tmp)).toEqual([{ id: 'styled', name: 'Styled' }]);
    server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    const res = await fetch(`http://localhost:${server.address().port}/api/modules/_ui.css`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/css');
    const css = await res.text();
    expect(css).toContain('.mt-\\[137px\\]');
    expect(css).toContain('rgb(44 64 112'); // gray-850 of the host's own scale
    expect(css).toContain('.truncate'); // a host class: its order against module classes is fixed
    // plain utilities before responsive ones, else `flex md:hidden` would stay visible
    expect(css.indexOf('.flex{') >= 0 || css.indexOf('.flex {') >= 0).toBe(true);
    expect(css.search(/\.flex\s*\{/)).toBeLessThan(css.search(/\.md\\:hidden\s*\{/));
  }, 30_000);
});
