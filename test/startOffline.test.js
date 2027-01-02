import { it, expect } from 'vitest';
import fs from 'fs';

it('index.html waits for no other server: the window comes up offline too', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const blocking = [...html.matchAll(/<(?:link|script)\b[^>]*(?:href|src)="([^"]+)"/g)];
  expect(blocking.map(([, url]) => url).filter((url) => /^(https?:)?\/\//.test(url))).toEqual([]);
});
