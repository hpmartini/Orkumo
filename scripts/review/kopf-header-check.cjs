/* global document, getComputedStyle, innerWidth, localStorage -- page.evaluate and init scripts run in the browser */
// Header check: everything above the pane content (title bar with the agent tabs, summary bar,
// pane headers, thread list head, thread tabs) at every width, alone and split, with the setting
// "horizontal thread tabs" off (default) and on, plus the pane's side panel (threads, plan,
// background work). FAIL when a header element scrolls sideways, a control is clipped, off-screen
// or covered, or a header row wraps. Runs against the isolated
// instance (kopf-instance.sh).
// Usage: NODE_PATH=<dir with playwright> node scripts/review/kopf-header-check.cjs <out dir> [ui] [api]
// Writes <out>/check.md, <out>/console.txt and <out>/<w>-<split|single>-<layout>.png; exit 1 on FAIL.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { openBusy } = require('./kopf-setup.cjs');

const [
  out = 'docs/nachweise/kopfbereich/nachher',
  UI = 'http://localhost:5681',
  API = 'http://localhost:3681/api',
] = process.argv.slice(2);
// 1024 = the Electron window's minWidth (electron/main.js), the narrowest the app gets
const WIDTHS = [1024, 1280, 1600, 2560];

/** Runs in the page: the findings of the header zone */
function measure() {
  const vw = innerWidth;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && +s.opacity > 0;
  };
  const panes = [...document.querySelectorAll('[data-agent-pane]')].filter(visible);
  const heads = [
    ...panes.map((p) => p.firstElementChild),
    ...[...document.querySelectorAll('[data-thread-head]')].filter(visible),
  ].filter(Boolean);
  const strips = [...document.querySelectorAll('[data-thread-tabs]')].filter(visible);
  // the pane's side panel (thread list, plan, background work) counts too; it scrolls vertically
  const panels = [...document.querySelectorAll('[data-side-panel]')].filter(visible);
  const inPanel = (el) => panels.some((p) => p.contains(el));
  const bottom = Math.max(
    80,
    ...[...heads, ...strips].map((e) => e.getBoundingClientRect().bottom)
  );
  // inside a pane only its header and thread strip count, never the (scrolled) chat below
  const inZone = (el) => {
    const pane = el.closest('[data-agent-pane]');
    if (pane) return [...heads, ...strips, ...panels].some((h) => h.contains(el));
    // the agent list scrolls to the active card; its rows are list content, not header
    if (el.closest('[role="listbox"]')) return false;
    const r = el.getBoundingClientRect();
    return r.top >= -2 && r.bottom <= bottom + 1;
  };
  const name = (el) =>
    (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.tagName)
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 50);
  const findings = [];
  // 1. sideways scrolling
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || !inZone(el)) continue;
    const ox = getComputedStyle(el).overflowX;
    if ((ox === 'auto' || ox === 'scroll') && el.scrollWidth > el.clientWidth + 1)
      findings.push(
        `scrollbar: <${el.tagName.toLowerCase()} ${[...el.attributes]
          .map((a) => a.name)
          .filter((n) => n.startsWith('data-') || n === 'role')
          .join(' ')}> ${el.scrollWidth}>${el.clientWidth}px`
      );
  }
  // 2. controls clipped, off-screen or covered
  const controls = [
    ...document.querySelectorAll('button, [role="tab"], a[href], input, select'),
  ].filter((el) => visible(el) && inZone(el));
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.right > vw + 1) {
      findings.push(`off-screen: "${name(el)}"`);
      continue;
    }
    let clipped = false;
    // in the side panel a row scrolled below its fold is reachable: only a vertical cut there
    let scrolledAway = false;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const ar = a.getBoundingClientRect();
      const sideways = r.left < ar.left - 1 || r.right > ar.right + 1;
      const vertical = r.top < ar.top - 1 || r.bottom > ar.bottom + 1;
      // reachable only where the ancestor scrolls; hidden/clip cuts it off for good
      if (vertical && !sideways && inPanel(el) && ['auto', 'scroll'].includes(s.overflowY)) {
        scrolledAway = true;
        continue;
      }
      // past a scrolling ancestor the row is reachable: outer containers cut the scroller, not it
      if (sideways || (vertical && !scrolledAway)) {
        clipped = true;
        break;
      }
    }
    if (clipped) {
      findings.push(`clipped: "${name(el)}"`);
      continue;
    }
    if (scrolledAway) continue;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (hit && !el.contains(hit) && !hit.contains(el))
      findings.push(`covered: "${name(el)}" by <${hit.tagName.toLowerCase()}> "${name(hit)}"`);
  }
  // 3. header rows that wrap (one line each)
  for (const h of heads) {
    const ht = h.getBoundingClientRect().height;
    if (ht > 36)
      findings.push(`wraps: pane header "${name(h).slice(0, 30)}" ${Math.round(ht)}px high`);
  }
  const newTask = [...document.querySelectorAll('button')].find((b) =>
    /New task/.test(b.textContent)
  );
  const bar = newTask?.closest('[class*="border-b"]');
  if (bar && bar.getBoundingClientRect().height > 44)
    findings.push(`wraps: summary bar ${Math.round(bar.getBoundingClientRect().height)}px high`);
  for (const s of strips) {
    const tabs = s.querySelectorAll('[role="tab"]').length;
    if (s.getBoundingClientRect().height > 36)
      findings.push(`wraps: thread tabs ${Math.round(s.getBoundingClientRect().height)}px`);
    findings.push(
      `info: thread strip ${Math.round(s.getBoundingClientRect().width)}px shows ${tabs} tabs`
    );
  }
  const titleTabs = document.querySelector('[data-title-tabs]');
  const shownTabs = titleTabs
    ? [...titleTabs.querySelectorAll('[role="tab"]')].filter(visible).length
    : 0;
  const more = titleTabs?.querySelector('button[aria-label^="All tabs"]');
  if (!shownTabs) findings.push('missing: no agent tab in the title bar');
  findings.push(`info: title bar shows ${shownTabs} agent tabs${more ? ` + "${name(more)}"` : ''}`);
  return { bottom: Math.round(bottom), controls: controls.length, panels: panels.length, findings };
}

module.exports = { measure };

if (require.main === module)
  (async () => {
    fs.mkdirSync(out, { recursive: true });
    const browser = await chromium.launch();
    const lines = [
      '# Kopfzone: AC-3-Prüfung (Agent-Tabs in der Titelleiste)',
      '',
      `UI ${UI} · ${new Date().toISOString()}`,
      '',
    ];
    const consoleLines = [];
    let fails = 0;
    const call = async (method, url, body) => {
      const res = await fetch(`${API}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: new URL(API).origin },
        body: body && JSON.stringify(body),
      });
      return res.json();
    };
    // without the tab row the list stands beside the chat ("liste") or is hidden, its controls then
    // sit in the pane header ("kopf")
    const runs = [
      { threadTabs: false, layout: 'side', name: 'liste' },
      { threadTabs: false, layout: 'tabs', name: 'kopf' },
      { threadTabs: true, layout: 'side', name: 'tabzeile' },
    ];
    for (const { threadTabs, layout, name } of runs) {
      const view = await call('GET', '/settings/agent-view');
      await call('PUT', '/settings/agent-view', { revision: view.revision, threadTabs });
      for (const split of [false, true])
        for (const w of WIDTHS) {
          const ctx = await browser.newContext({
            viewport: { width: w, height: w > 2000 ? 1440 : 900 },
          });
          await ctx.addInitScript((l) => localStorage.setItem('agents-ui.threadLayout', l), layout);
          const p = await ctx.newPage();
          const tag = `${w}-${split ? 'split' : 'single'}-${name}`;
          p.on(
            'console',
            (m) =>
              ['error', 'warning'].includes(m.type()) &&
              consoleLines.push(`[${tag}] [${m.type()}] ${m.text()}`)
          );
          p.on('pageerror', (e) => consoleLines.push(`[${tag}] [pageerror] ${e.message}`));
          await openBusy(p, UI, API, { split });
          const r = await p.evaluate(measure);
          // with a side panel the whole view, else the header strip
          await p.screenshot({
            path: path.join(out, `${tag}.png`),
            ...(!r.panels && { clip: { x: 0, y: 0, width: w, height: Math.min(r.bottom + 40, 400) } }),
          });
          const bad = r.findings.filter((f) => !f.startsWith('info:'));
          fails += bad.length;
          lines.push(
            `## ${tag}: ${bad.length ? `FAIL (${bad.length})` : 'PASS'}`,
            '',
            `Kopfzone bis y=${r.bottom}px, ${r.panels} Side-Panel(s), ${r.controls} Controls geprüft`,
            '',
            ...r.findings.map((f) => `- ${f}`),
            ''
          );
          await ctx.close();
          // agent routes allow 60 requests a minute (server agentLimiter); a page with 7 agent tabs
          // takes a good part of that, so every view starts in a fresh window
          await new Promise((r) => setTimeout(r, 60_000));
        }
    }
    // back to the default
    const view = await call('GET', '/settings/agent-view');
    await call('PUT', '/settings/agent-view', { revision: view.revision, threadTabs: false });
    await browser.close();
    lines.splice(3, 0, `Ergebnis: ${fails ? `FAIL, ${fails} Befunde` : 'PASS, 0 Befunde'}`, '');
    fs.writeFileSync(path.join(out, 'check.md'), lines.join('\n'));
    fs.writeFileSync(path.join(out, 'console.txt'), consoleLines.join('\n') + '\n');
    console.log(lines.slice(0, 5).join('\n'));
    process.exit(fails ? 1 : 0);
  })().catch((e) => {
    console.error(e);
    process.exit(2);
  });
