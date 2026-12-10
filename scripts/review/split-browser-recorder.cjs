/* global document, localStorage, location -- read inside page.evaluate, in the browser */
// AC-4: every reserved chord pressed in the settings shortcut recorder must reach it (refused with
// the owner's name) and must not run its own action behind the dialog (route, workspace, dialogs).
// Usage: NODE_PATH=<dir with playwright> node scripts/review/split-browser-recorder.cjs <ui> <out>
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [ui = 'http://localhost:5691', out = 'review-split-browser-recorder'] = process.argv.slice(2);
// macOS chords from utils/shortcutConflicts.ts that a web page receives (the browser keeps ⌘Q/⌘H/⌘M/⌘T/⌘N/⌘W)
const CHORDS = [
  'Meta+p',
  'Meta+k',
  'Meta+b',
  'Meta+o',
  'Meta+Alt+n',
  'Meta+Alt+b',
  'Meta+Enter',
  'Meta+Shift+Enter',
  ...'123456789'.split('').map((n) => `Meta+${n}`),
  ...'123456789'.split('').map((n) => `Control+${n}`),
  ...'123456789'.split('').map((n) => `Alt+${n}`),
  'Control+s',
  'Control+t',
  'Alt+p',
  'Control+r',
  'Control+x',
  'Control+z',
  'Control+c',
  'Control+o',
  'Control+g',
  'Control+j',
  'Meta+[',
  'Meta+]',
  'Meta+,',
  'Meta+0',
  'Meta+=',
  'Meta+-',
];

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${ui}/agents`);
  await page.getByRole('group', { name: 'Mode' }).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  const state = () =>
    page.evaluate(() => ({
      route: location.pathname + location.search,
      ws: localStorage.getItem('devOrbitAgentWorkspace.v2'),
      dialogs: [...document.querySelectorAll('[role="dialog"]')]
        .map((d) => d.getAttribute('aria-label'))
        .join('|'),
    }));
  await page
    .getByRole('button', { name: 'Settings' })
    .first()
    .click()
    .catch(() => page.keyboard.press('Meta+,'));
  const edit = page.locator('[data-shortcut="splitRight"]');
  await edit.waitFor({ timeout: 15_000 });
  const rows = [];
  for (const chord of CHORDS) {
    await edit.scrollIntoViewIfNeeded();
    await edit.click();
    const before = await state();
    await page.keyboard.press(chord);
    await page.waitForTimeout(250);
    const note =
      (await page
        .locator('[data-shortcut-note="splitRight"]')
        .textContent()
        .catch(() => '')) ?? '';
    const after = await state();
    const recording = await page.locator('[data-shortcut-recorder="splitRight"]').count();
    const untouched =
      before.route === after.route && before.ws === after.ws && before.dialogs === after.dialogs;
    const ok = /Already used by/.test(note) && untouched && recording === 1;
    rows.push({
      chord,
      ok,
      note: note.replace(/\. Press.*/, ''),
      untouched,
      after: untouched ? '' : after,
    });
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${chord}: ${note.replace(/\. Press.*/, '')}${untouched ? '' : ` CHANGED ${JSON.stringify(after)}`}`
    );
    // leave the recorder without saving: the refusal goes with it; reopen settings if a chord closed them
    await page.keyboard.press('Escape');
    const stale = await page.locator('[data-shortcut-note="splitRight"]').count();
    if (stale) {
      rows[rows.length - 1].ok = false;
      console.log(`FAIL ${chord}: refusal still shown after Esc`);
    }
    if (!(await edit.count())) {
      await page.keyboard.press('Escape');
      await page.goto(`${ui}/agents`);
      await page.getByRole('group', { name: 'Mode' }).waitFor();
      await page.keyboard.press('Meta+,');
      await edit.waitFor({ timeout: 15_000 });
    }
  }
  await page.screenshot({ path: path.join(out, 'recorder-last.png') });
  fs.writeFileSync(path.join(out, 'recorder.json'), JSON.stringify({ rows, errors }, null, 2));
  console.log(
    `${rows.filter((r) => r.ok).length}/${rows.length} refused without side effects; console errors ${errors.length}`
  );
  await browser.close();
  process.exit(rows.every((r) => r.ok) ? 0 : 1);
})();
