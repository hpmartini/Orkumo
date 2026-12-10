# Black-box review, round 1: Orkumo PR #406 and agents-ui PR #45

I found no blocker, but five major findings are still open. Before writing these up I checked the following and found them clean:

- **New IPC:** `browser-view-app-chords` checks that the sender is the main window, and `setAppChords` validates each chord's shape and keeps at most 32.
- **Navigation:** navigate in `main.js` stays http(s)-only. `normalizeAddress` refuses `javascript:`, `data:` and `file:`. Stored locations are filtered to http(s).
- **Code hygiene:** there is no `as any`, the diff adds no eslint-disable, and there is no home path in code, tests or docs.
- **Shortcut recording:** app shortcuts are switched off while the settings panel is open (`App.tsx:229`), so the shortcut recorder can't trigger a split.

## Findings

**1. major: Cmd+D on a tab with one pane unmounts and remounts that pane** (`agents-ui AgentWorkspace.tsx:932-937` together with `orkumo ElectronBrowserView.tsx:129-131`)

- **Evidence:** `renderPanes` renders a single-pane root as a bare `renderNode`, but a split root inside an extra `<div className="h-full p-1">`. When a one-pane tab becomes a split, the existing pane moves to a different place in the tree and React mounts it again.
  - The cleanup in `ElectronBrowserView` calls `api.destroy(viewId)`, so the native view is thrown away and its Back history goes with it.
  - The VS Code pane reloads, and Pull Requests filters and module search state (both held only in component state) are lost.
  - An agent's xterm mounts again. No e2e checks that the PTY/xterm is taken over again: the Agent cells ran with focus in the chat composer ("Message"), never in the terminal.
- **Fix:** always render the root through the same wrapper, so the tree is identical for one pane and for a split. Add e2e checks that after Cmd+D:
  - the browser pane still has `canGoBack === true`;
  - the xterm instance and its scrollback are unchanged;
  - the PTY was not re-spawned.

**2. major: the AC-5 "Back" evidence contradicts itself** (`nachweise/app/app-ac5-back.png` vs `app-ac5-back-view0.png`; `split-browser-app-e2e.cjs:~180-183`)

- **Evidence:** after Back, the native page shows Page A, but the toolbar still shows `…/b`, with Back enabled and Forward disabled. The test only reads the URL from the main process and never checks the address bar or the history buttons.
- **Fix:** after Back, assert that the URL field ends in `/a` and that Forward is enabled, then take the screenshot again. If the field really stays stale, fix how `onNavigate` and `onNavigated` update it after history navigation.

**3. major: agents-ui is pinned to a commit hash, not a tag** (`orkumo package.json:50`)

- **Evidence:** `github:hpmartini/agents-ui#799ad320…`. The guardrail requires: merge agents-ui → tag → pin Orkumo to the tag → CI green. CI is still "offen bis PR".
- **Fix:** merge PR #45, tag it, pin that tag (it must be newer than any tag FOLG pins), get CI green, and only then hand over for merge.

**4. major: the console is not error-free (AC-6)** (`nachweise/web/matrix.md:47-56`)

- **Evidence:** 8× 404 on `/api/modules/mesh/peers`. The explanation is that the fixture has no mesh module, but no baseline run without this change is attached to prove it.
- **Fix:** stub the mesh endpoint in the fixture, or attach a baseline run of `/cluster` on `main` showing the same 404s and filter them explicitly in the report.

**5. major: AC-7 is open**

- **Evidence:** NACHWEISE says CI is "offen" in both repos and 4 Orkumo vitest tests fail. The claim that they also fail on base `bcadf17` comes with no output.
- **Fix:** attach the green CI status for both repos, plus the vitest output on base `bcadf17` for the 4 tests.

**6. minor: the address field is cut off in a half-width browser pane** (`app/app-ac1-browser-native-right.png`; `BrowserToolbar.tsx`)

- **Evidence:** the URL field shows only `http://127.0.0.1:` while the viewport, DevTools, external-link, maximize and close buttons stay visible. "Nothing cut off" is part of AC-6.
- **Fix:** below a certain pane width (container query), move the viewport and DevTools buttons into an overflow menu and give the field a minimum width (around 180px).

**7. minor: the AC-1 matrix doesn't test focus inside the pane** (`split-browser-e2e.cjs:~119-128`)

- **Evidence:** "Focus before" is `body` in every non-route VS Code, Workflow, Board, Issues, PRs, Dashboard and Cluster cell. The click lands on the ViewPane header, although the comment says "put the focus where a user works".
- **Fix:** add cells with focus inside the view:
  - Board filter input;
  - Issues list;
  - xterm in an agent pane;
  - VS Code editor in Electron, to show that the documented shared key really behaves as described there.

**8. minor: chords forwarded from the native view may break the documented VS Code exception** (`electron/main.js:707-725`, `shortcut-konflikte.md:15-20`)

- **Evidence:** `wireBrowserViewNav` forwards the app's chords from every BrowserView. If VS Code or the dev-app preview runs in a BrowserView, Cmd+D and Cmd+T are taken from it. That contradicts "Fokus im Editor: VS Code" and is not in the conflict list. Web pages in browser tabs also lose Cmd+D and Cmd+T, which is not listed either.
- **Fix:** only forward chords from views opened as workspace browser panes (pass a flag on `browser-view-create`), and add the page-level loss to the conflict list.

**9. minor: a stale "New agent" target can hijack a later attach** (`agents-ui AgentsView.tsx:961, 1241, 3533`)

- **Evidence:** `splitTargetRef` is only cleared by `attach` or by closing the composer. If the dispatch fails or doesn't attach, the next unrelated attach (for example a click in the rail) fills the empty split instead.
- **Fix:** clear the ref when the dispatch settles and when the empty pane closes, or pass the target with the submit.

**10. minor: panes for unknown views are never removed** (`agents-ui AgentWorkspace.tsx:506-509`, `agentWorkspace.ts:335/528`)

- **Evidence:** a `view:` pane whose key is missing from `hostViews` (module removed or disabled) resolves to `null`. Because `isLocalPane` exempts it from `pruneMissing`, it stays in storage forever. A tab holding only that pane stays hidden; inside a split it is silently left out.
- **Fix:** once modules are loaded, either show a "view unavailable" placeholder with a close button or remove panes with unknown keys.

**11. nit: the new pane types lack some features of their siblings**

- **Evidence:** ViewPane has no `renderPaneActions`. The empty split has no drag handle and no "move to own tab".
- **Fix:** pass `renderPaneActions` through, give the picker header `headerProps`, or state in the PR why these don't apply.

**12. nit: tab label for a tab whose active pane is the empty split**

- **Evidence:** the tab shows the dashed icon and "… + New …", cut off (`app-ac1`, `ac6-picker-no-match`).
- **Fix:** use the first non-empty pane for the icon.

**13. nit: forwarded chords are not cleared on unmount** (`useKeyboardShortcuts.ts:153-178`)

- **Evidence:** the effect cleanup only removes the listener; the main process keeps forwarding the old chord list.
- **Fix:** call `setAppChords([])` in the cleanup.

**14. nit: the reserved-key list is maintained by hand** (`shortcutConflicts.ts`)

- **Evidence:** the Electron menu chords are copied in rather than read from `menu.js`, so the two can drift apart.
- **Fix:** derive them from `buildMenuTemplate`, or add a test that compares the two.

## Verdict per AC

- **AC-1: met, with gaps.** 9 types × 2 keys are green (also from each type's own route), and in Electron Cmd+D works from inside the native view. Focus inside the view was not tested (#7), and splitting resets the pane (#1).
- **AC-2: met.** All four options pass by keyboard and by mouse, Esc clears and then closes, and the listbox follows the WAI-ARIA combobox pattern.
- **AC-3: met.** The Electron run uses a real `settings.json` seeded as an old file. The new key works at once, Cmd+D no longer does, and after a restart the new key still works.
- **AC-4: met.** There is a conflict list and tests, and the settings refuse a taken key with a visible alert. The gap in #8 should be closed.
- **AC-5: partly met.** "+" and the shortcut open a tab and a typed URL loads. Back is not proven reliably (#2), and history is lost after a split (#1).
- **AC-6: not met.** The console has 8× 404 (#4) and the address field is cut off (#6). The empty split, empty tab, refused address and no-match states look clean. I could not view the GIF.
- **AC-7: not met / unverifiable.** CI is open, the pin is a commit hash, and there is no output for the failing tests on base (#3, #5).
- **AC-8: not met yet.** There is no open blocker, but #1–#5 should be resolved before round 2.

## Umgang (Worker, nach Runde 1)

1. Major Remount: behoben. Browser-Pane übergibt Pane-Id (`renderBrowser({ paneId })`), View-Id daraus stabil; Unmount versteckt den View, Zerstören erst nach 1 s; Remount übernimmt ihn, main meldet Seite + History (`navState`). Test `test/browserViewNav.test.js` (rot → grün), Electron-e2e „split pane keeps its page and history“ grün. VS-Code-iframe und Filterzustand von PR/Modul-Views werden beim Split weiter neu geladen (Grenze, im PR genannt).
2. Major Back-Screenshot: e2e prüft jetzt Adressfeld `/a` und Forward aktiv; grün, Screenshot neu (`app/app-ac5-back.png`). Ursache des alten Bilds: Aufnahme vor dem Nav-Bericht.
3. Major Pin auf Commit: Absicht bis zum Tag; Release-Reihenfolge im PR (GD merged agents-ui → Tag → Pin).
4. Major 404 mesh/peers: Server antwortet 404 ohne UI (`console-404-mesh.md`), nicht von dieser Änderung.
5. Major AC-7: Basislauf `vitest-base-bcadf17.txt` (dieselben 4 Tests rot); CI-Status im PR.
   6.–14. Minor/Nit: #13 entfällt (Hook lebt mit der App, nächster Effektlauf ersetzt die Liste); übrige als bekannte Grenzen im PR, nicht in diesem Lauf geändert.

Zusätzlich gefunden (Recorder-Probe, AC-4): ⌘B, ⌥1, ⌃G im Recorder lösten Aktionen der Agents-Ansicht aus → agents-ui ignoriert Tasten aus `[aria-modal="true"]`; Probe 51/51.
