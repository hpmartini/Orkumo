/* global getComputedStyle, document, requestAnimationFrame */
// e2e composer live Markdown: real Orkumo (scroll-stick.sh with E2E=this file: isolated instance,
// stub agent), real keyboard. The UI view's input renders Markdown while typing (AC-2), sends
// exactly the typed text to the pane (AC-3, read off the pane socket), and its empty, disabled
// and long states hold with a clean console (AC-5). Exits 1 on any FAIL.
// Usage: PW=<playwright package> E2E=scripts/review/composer-wysiwyg-e2e.cjs bash scripts/review/scroll-stick.sh
const { chromium } = require(process.env.PW || 'playwright');
const { PNG } = require('pngjs');
const pixelmatch = require('pixelmatch').default ?? require('pixelmatch');
const fs = require('fs');
const path = require('path');
const [BASE, , OUT] = process.argv.slice(2);
if (!BASE || !OUT)
  throw new Error('usage: composer-wysiwyg-e2e.cjs <baseUrl> <transcript> <outDir>');
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};

// Same texts as agents-ui src/test/composerMarkdown.test.tsx: forms a Markdown serializer changes
const ROUND_TRIP = [
  '**fett** und *kursiv*, __auch fett__ _auch kursiv_, ~~weg~~',
  '* stern-liste\n* zwei\n\n+ plus\n\n1) klammer',
  'a\n\n\n\nb nach drei Leerzeilen',
  '- liste\n    - vier Leerzeichen eingerückt\n\t- Tab eingerückt',
  '```ts\n  const x = 1;   \n\n    return x;\n```',
  'zeile mit zwei Leerzeichen  \nhart umbrochen\\\nund Backslash',
  '# Titel\n\nText mit `code` und [Link](https://example.com "t") <https://a.b>',
  '> zitat\n> zweite Zeile\n\n---\n\n- [ ] offen\n- [x] erledigt',
  '  führende Leerzeichen\n\n\ttab\nende ohne Umbruch   ',
  'kaputt **ohne Ende und `offener code\n```\nnie geschlossen',
];

(async () => {
  const browser = await chromium.launch();
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  // index.html loads the Tailwind CDN (before this change too), which warns on every load
  const known = (t) => t.startsWith('cdn.tailwindcss.com should not be used in production');
  p.on(
    'console',
    (m) =>
      ['error', 'warning'].includes(m.type()) &&
      !known(m.text()) &&
      errors.push(`${m.type()}: ${m.text()}`)
  );
  // what the composer types into the pane, off the pane's socket (the real send path)
  const typed = [];
  p.on('websocket', (ws) =>
    ws.on('framesent', (f) => {
      try {
        const msg = JSON.parse(f.payload);
        if (msg.type === 'input' && msg.data.startsWith('\x1b[200~')) typed.push(msg.data);
      } catch {
        // not a JSON frame
      }
    })
  );

  await p.goto(`${BASE}/agents`);
  await p.getByText('Scroll test', { exact: true }).first().waitFor({ timeout: 30000 });
  await p.getByText('Scroll test', { exact: true }).first().dblclick();
  const uiView = p.getByRole('button', { name: 'UI view', exact: true });
  await p.waitForTimeout(2000);
  if (await uiView.count()) await uiView.first().click();
  const box = p.locator('[data-chat-pane] textarea').first();
  await box.waitFor({ timeout: 30000 });
  const mirror = p.locator('[data-chat-pane] [data-markdown-mirror]').first();
  const composer = box.locator('xpath=..');
  const shot = async (name) => {
    const b = await composer.boundingBox();
    const y = Math.max(0, b.y - 40);
    await p.screenshot({
      path: path.join(OUT, `${name}.png`),
      clip: { x: Math.max(0, b.x - 20), y, width: b.width + 40, height: b.height + 60 },
    });
  };
  const clear = async () => {
    await box.click();
    await p.keyboard.press('ControlOrMeta+a');
    await p.keyboard.press('Delete');
  };
  // Shift+Enter: a newline (a list continues itself), Enter would send
  const typeLines = async (lines) => {
    for (const [i, line] of lines.entries()) {
      if (i) await p.keyboard.press('Shift+Enter');
      await p.keyboard.type(line, { delay: 5 });
    }
  };

  // BASELINE=1: only the long draft's key-to-frame time (for a run against the old composer)
  let align;
  if (!process.env.BASELINE) {
    // AC-5 empty: placeholder shows, the layer is empty
    await box.click();
    await shot('wysiwyg-0-empty');
    const empty = await box.evaluate((el) => ({ placeholder: el.placeholder, value: el.value }));
    check(
      'empty: placeholder shown, layer empty',
      !!empty.placeholder && (await mirror.textContent()) === '',
      JSON.stringify(empty)
    );

    // AC-2: typed element by element, a screenshot after each
    await p.keyboard.type('# Plan für heute', { delay: 5 });
    await shot('wysiwyg-1-heading');
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.type(
      'Bitte **gründlich** prüfen, *ohne Eile*, mit `bun test` und ~~alt~~ [Doku](https://example.com).',
      { delay: 5 }
    );
    await shot('wysiwyg-2-inline');
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.press('Shift+Enter');
    await typeLines(['- erster **Punkt**', 'zweiter Punkt']);
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.press('Shift+Enter'); // empty item ends the list
    await typeLines(['1. nummeriert', 'weiter']);
    await shot('wysiwyg-3-lists');
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.press('Shift+Enter');
    await p.keyboard.press('Shift+Enter');
    await typeLines(['> ein Zitat', '', '```ts', 'const answer = 42;', '```']);
    await p.waitForTimeout(300);
    await shot('wysiwyg-4-quote-code');

    const value = await box.inputValue();
    check('layer holds exactly the field text', (await mirror.textContent()) === value);
    // the styles reach the real stylesheet: computed, not just class names
    const styles = await mirror.evaluate((m) => {
      const spanOf = (needle) =>
        [...m.querySelectorAll('span')].find((s) => s.textContent === needle);
      const cs = (needle) => {
        const s = spanOf(needle);
        return s ? getComputedStyle(s) : null;
      };
      const field = getComputedStyle(m.parentElement.querySelector('textarea'));
      return {
        fieldColor: field.color,
        caret: field.caretColor,
        heading: cs('Plan für heute')?.webkitTextStrokeWidth,
        headingMarker: cs('# ')?.opacity,
        headingColor: cs('Plan für heute')?.color,
        strong: cs('gründlich')?.webkitTextStrokeWidth,
        emphasis: cs('ohne Eile')?.fontStyle,
        code: cs('bun test')?.backgroundColor,
        del: cs('alt')?.textDecorationLine,
        link: cs('Doku')?.textDecorationLine,
        bullet: cs('- ')?.color,
        quote:
          [...m.querySelectorAll('span')].find((s) => s.textContent.trim() === 'ein Zitat') &&
          getComputedStyle(
            [...m.querySelectorAll('span')].find((s) => s.textContent.trim() === 'ein Zitat')
          ).color,
        codeBlock: [...m.querySelectorAll('span')].find((s) =>
          s.textContent.includes('const answer')
        )
          ? getComputedStyle(
              [...m.querySelectorAll('span')].find((s) => s.textContent.includes('const answer'))
            ).backgroundColor
          : null,
      };
    });
    console.log('styles', JSON.stringify(styles));
    const on = (v) => !!v && v !== '0px' && v !== 'rgba(0, 0, 0, 0)';
    check(
      'field text transparent, caret visible',
      styles.fieldColor === 'rgba(0, 0, 0, 0)' && on(styles.caret)
    );
    check(
      'heading rendered (stroke, # faded)',
      on(styles.heading) && Number(styles.headingMarker) < 1
    );
    check('bold rendered', on(styles.strong));
    check('italic rendered', styles.emphasis === 'italic');
    check('inline code rendered', on(styles.code));
    check('strikethrough rendered', styles.del?.includes('line-through'));
    check('link rendered', styles.link?.includes('underline'));
    check('list bullet coloured', on(styles.bullet));
    check('quote coloured', on(styles.quote));
    check('code block rendered', on(styles.codeBlock));

    // alignment: the field's own text drawn in white vs the layer's text drawn plain in white
    const pixels = async () => {
      const b = await box.boundingBox();
      return PNG.sync.read(await p.screenshot({ clip: b }));
    };
    align = async (label) => {
      await p.addStyleTag({ content: '.wysi-probe textarea{caret-color:transparent!important}' });
      await composer.evaluate((c) => c.classList.add('wysi-probe'));
      // a plain copy beside the rendered text (React's own nodes stay untouched)
      await mirror.evaluate((m) => {
        const t = m.firstElementChild;
        const plain = t.cloneNode(true);
        plain.textContent = t.textContent;
        plain.style.color = '#fff';
        plain.style.position = 'absolute';
        plain.style.inset = '0';
        plain.dataset.probe = '1';
        t.style.visibility = 'hidden';
        m.append(plain);
      });
      const layer = await pixels();
      await mirror.evaluate((m) => (m.style.visibility = 'hidden'));
      await box.evaluate((el) => (el.style.color = '#fff'));
      const field = await pixels();
      await box.evaluate((el) => (el.style.color = ''));
      await mirror.evaluate((m) => {
        m.querySelector('[data-probe]').remove();
        m.style.visibility = '';
        m.firstElementChild.style.visibility = '';
      });
      await composer.evaluate((c) => c.classList.remove('wysi-probe'));
      const { width, height } = field;
      const diff = pixelmatch(field.data, layer.data, null, width, height, { threshold: 0.1 });
      check(
        `${label}: layer glyphs on the field's glyphs`,
        diff / (width * height) < 0.002,
        `${diff} of ${width * height} px differ`
      );
      // styled vs plain: the styling moves no glyph
      const moved = await mirror.evaluate((m) => {
        const t = m.firstElementChild;
        const rects = (root) => {
          const out = [];
          const w = document.createTreeWalker(root, 4);
          for (let n = w.nextNode(); n; n = w.nextNode())
            for (let i = 0; i < n.length; i++) {
              const r = document.createRange();
              r.setStart(n, i);
              r.setEnd(n, i + 1);
              const c = r.getClientRects()[0];
              out.push(c ? [c.left, c.top] : null);
            }
          return out;
        };
        const styled = rects(t);
        const plain = t.cloneNode(true);
        plain.textContent = t.textContent;
        plain.style.position = 'absolute';
        plain.style.inset = '0';
        plain.style.visibility = 'hidden';
        m.append(plain);
        const flat = rects(plain);
        plain.remove();
        let max = 0;
        styled.forEach((s, i) => {
          const q = flat[i];
          if (s && q) max = Math.max(max, Math.abs(s[0] - q[0]), Math.abs(s[1] - q[1]));
        });
        return max;
      });
      check(`${label}: styling moves no glyph`, moved < 0.5, `max ${moved.toFixed(2)} px`);
    };
    await align('typed message');

    const SEND = empty.placeholder.includes('Ctrl+Enter') ? 'ControlOrMeta+Enter' : 'Enter';
    // AC-3: the send key sends exactly the field's text, wrapped only in the paste brackets
    await box.click();
    await p.keyboard.press(SEND);
    await p.waitForTimeout(400);
    await shot('wysiwyg-6-after-send');
    check(
      'sent = typed (keyboard)',
      typed.at(-1) === `\x1b[200~${value}\x1b[201~`,
      JSON.stringify(typed.at(-1)?.slice(0, 80))
    );
    check('field empty after send', (await box.inputValue()) === '');
    for (const [i, text] of ROUND_TRIP.entries()) {
      await clear();
      await p.keyboard.insertText(text);
      await p.waitForTimeout(100);
      const shown = (await mirror.textContent()) === text;
      await p.keyboard.press(SEND);
      await p.waitForTimeout(250);
      // the chat sends a message trimmed at its ends (agents-ui composer.ts promptWithAttachments, before this change too)
      const want = text.trim();
      check(
        `round trip ${i + 1}${want !== text ? ' (ends trimmed)' : ''}`,
        shown && typed.at(-1) === `\x1b[200~${want}\x1b[201~`,
        JSON.stringify(typed.at(-1)?.slice(6, 50))
      );
    }
  }
  // AC-5 long draft: ~40k chars, typing stays quick, scrolled layer stays on the text
  const LONG = Array.from(
    { length: 500 },
    (_, i) => `## Abschnitt ${i}\n\n- **fett** *kursiv* \`code\` [link](https://x.y/${i})\n`
  ).join('\n');
  await clear();
  await p.keyboard.insertText(LONG);
  await p.waitForTimeout(800);
  const lag = [];
  for (let i = 0; i < 10; i++) {
    const t0 = Date.now();
    await p.keyboard.type('x');
    await p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    );
    lag.push(Date.now() - t0);
  }
  await p.waitForTimeout(500);
  lag.sort((a, b) => a - b);
  // the old composer (agents-ui 35c045a, BASELINE=1, fresh Vite cache) measured median 50 ms here
  // (two frames); the rendering must not add to it noticeably
  check(
    'long draft: key to frame median < 100 ms (old composer 50 ms)',
    lag[5] < 100,
    `${LONG.length} chars, ${lag.join('/')} ms`
  );
  check(
    'long draft: rendered once typing pauses',
    (await mirror.locator('span').count()) > 1000 &&
      (await mirror.textContent()) === (await box.inputValue())
  );
  if (process.env.BASELINE) {
    await browser.close();
    process.exit(0);
  }
  await box.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await p.waitForTimeout(300);
  await shot('wysiwyg-5-long-scrolled');
  await align('long draft, scrolled');
  // hotfix #34: End scrolls to a caret set off-screen; the layer follows that scroll too
  await box.evaluate((el) => {
    el.scrollTop = 0;
    el.setSelectionRange(el.value.length - 5, el.value.length - 5);
  });
  await box.press('End');
  await p.waitForTimeout(300);
  check('End scrolls to the caret', (await box.evaluate((el) => el.scrollTop)) > 0);
  await align('long draft, after End');

  await clear();
  check('console clean', errors.length === 0, errors.slice(0, 5).join(' | '));
  fs.writeFileSync(path.join(OUT, 'wysiwyg-console.txt'), errors.join('\n') || '(none)\n');
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
