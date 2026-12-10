# Round 2 review: Orkumo PR #406 and agents-ui PR #45

I found no blocker. There is one new major (the browser pane ids get reused), plus three minors and a few nits. I checked these new areas and found nothing wrong:

- **Hiding at zero size:** when a pane unmounts, its view is set to 0×0. If it mounts again, `create` shows it at its pane size. Right after that, the bounds effect sends `resize(0)` if a modal covers it, and the IPC order holds, so the view never sits on top of a modal.
- **Shortcut recorder notes:** `AdminPanel.tsx:210-213, 899-903` is fine. A refusal is cleared on Esc, on blur and when a new recording starts, and a shared-key note stays.
- **Code hygiene:** no `as any` was added, and the only `eslint-disable` (`ElectronBrowserView.tsx:162`) was already there. Neither diff contains a private path.

## Findings

**A. major: a reused pane id hands one native view to the wrong pane, or to two panes at once**
(`ElectronBrowserView.tsx:44-46, 102-103, 123-127, 147-160`; `main.js:684-697`; `agentWorkspace.ts:535-541, 589, 357-371`; `AgentWorkspace.tsx:796-811`)

- **Evidence:** the native view id is `browser-pane-${paneId}`. `freshPaneId` and `newBrowserPaneId` always hand out the lowest free `browser:<n>:`. When `main` already has a view under that id, it gives that view to whoever asks, without checking.
- **Case 1 (close, then reopen quickly):**
  1. Close a browser tab, which frees `browser:1:`.
  2. Press ⌘T within 1 s. The new tab gets `browser:1:` again.
  3. Its mount cancels the pending destroy and takes over the closed tab's page and history. The "empty" tab shows the old page.
- **Case 2 (two panes, one view):**
  1. `openBrowser` changes a leaf's pane id in place (`mapLeaf`). The leaf id stays, and `renderPane` sets no key, so `ElectronBrowserView` stays mounted. Its `viewIdRef` still points at the old `browser-pane-browser:1:`, which is now free.
  2. The next ⌘T creates `browser:1:`, and `create` hands it the live view of the other pane.
  3. Now two panes position the same view. When either one unmounts, it hides the view and destroys it 1 s later, under the pane that is still open.
- **Fix:**
  - Close: `onHide` and `onClose` destroy the view immediately, with no grace period.
  - Adoption: only take over a view when this renderer had it in `pendingDestroy` at mount (it is orphaned, not owned). Keep a mount count per view id and never hide or destroy while another instance is mounted.
  - `main`: `create` takes an `adopt` flag. Without it, an existing view is destroyed and created fresh.
  - Re-mount on id change: give `BrowserPane` `key={session.id}` (or add `viewKey` to the effect deps).
  - Tests:
    - close, then ⌘T within 1 s: the new tab has a new `webContents` id and an empty address field;
    - `openBrowser`, then ⌘T: two different `webContents` ids.

**B. minor: ⌘1–⌘9 has no modal guard, and the 51/51 recorder probe doesn't cover it** (`AgentWorkspace.tsx:539-551`)

- **Evidence:** this keydown handler listens on `window` in the capture phase and calls `stopPropagation`, but it has no `inModalDialog` check. If agent tabs are open, pressing ⌘1 in the recorder switches tabs behind the settings, and the recorder never sees the key, so no refusal is shown.
- The probe passed only because the fixture had 0 agent tabs (`app-ac5-back.png` shows "Agents 0"), so `order[n-1]` was undefined. Nine of the 51 rows are therefore empty passes.
- **Fix:** add `if (inModalDialog(e.target)) return;`. Add `Meta+Digit1` to `agentsViewMinimal.test.tsx`, and rerun the probe with at least 2 agent tabs.

**C. minor: the modal guard only looks at where focus is** (`AgentsView.tsx:306-308`)

- **Evidence:** suppose the settings dialog is open but focus is on `body`, for example after a click on a non-focusable part of the dialog. Keys such as Ctrl+S or ⌘B then still reach the Agents view behind the dialog.
- **Fix:** also return when `document.querySelector('[aria-modal="true"]')` matches a modal that is outside `viewRef`.

**D. minor: a takeover can report an empty page, and the e2e only checks the main process** (`main.js:693-696`; `ElectronBrowserView.tsx:221-230`; `split-browser-app-e2e.cjs:317-328`)

- **Evidence:** if the split happens before the first load has committed, `navState` reports `url: ''`. The renderer then calls `setCurrentUrl('')` and `onNavigated('')`.
- After the split, the e2e compares only the `webContents` state in the main process. It never checks the address field or the Back/Forward buttons of the newly mounted instance.
- **Fix:** don't send the report (or ignore it in the renderer) when the URL is empty. After the split, call `toolbarAt(main, '/a')` and assert that Forward is enabled.

**E. minor: the new `create` branch has no error handling or input check** (`main.js:687-692`; `ElectronBrowserView.tsx:144`)

- **Evidence:** the new `setBounds` call sits outside the `try`. Bad `bounds` make the invoke reject, and `initBrowserView()` has no `.catch`, so the rejection goes unhandled. `create` also doesn't check who sent it; that was already true for every `browser-view-*` handler, unlike `browser-view-app-chords`.
- **Fix:**
  - move the call into the `try` and check that the bounds are finite numbers;
  - add `initBrowserView().catch(...)`;
  - add the `isOwnWindow(mainWindow, event.sender.id)` check to every `browser-view-*` handler.

**F. nit: views with a pane id survive a renderer reload** (`ElectronBrowserView.tsx:154-159`)

- **Evidence:** the destroy timers are lost on reload. After that, the first pane with the same id takes over a page from the previous session.
- **Fix:** have `main` destroy all views on the main window's `did-start-navigation` (or on reload).

**G. nit: the pin is still a commit hash** (`package.json:50` → `#b182777…`). It needs to be a tag (round-1 #3).

## Round-1 majors

- **#1 (remount): partly resolved.** The browser pane now keeps its native view: in the e2e the `webContents` id, URL and history are the same after the split (`app-results.json:60-75`). But the fix brings in finding A. The xterm/PTY check and the VS Code check that round 1 asked for are still not done; they are only called "Grenze" (known limits).
- **#2 (Back evidence): resolved.** The address field ends in `/a` and Forward is `true` (`app-results.json:13-20`), and the screenshot matches.
- **#4 (404 in the console): not resolved.** `console-404-mesh.md` only shows that the server answers 404. There is no baseline run on `main` and no stub in the fixture, so the console still shows 8 errors, and AC-6 requires none.
- **#5 (AC-7): not resolved.** The base output (`vitest-base-bcadf17.txt`) is believable. But there is still no green CI status for either repo, and the pin is still a commit hash.

## Verdict per AC

- **AC-1: met.** The browser pane keeps its page through a split. Focus inside the view is still untested (round-1 #7).
- **AC-2: met.** Unchanged from round 1.
- **AC-3: met.** Unchanged from round 1.
- **AC-4: met with a gap.** The recorder is clean, but ⌘1–9 aren't guarded and the probe's 51/51 includes those 9 empty passes (B).
- **AC-5: met.** Back is now proven. In edge cases a "new empty" browser tab can show an old page (A).
- **AC-6: not met.** The 8× 404 remain (#4), and the cut-off address field (round-1 #6) is unchanged.
- **AC-7: not met.** CI is not green or attached, and the pin is not a tag.
- **AC-8: not met yet.** There is no blocker, but major A and round-1 #4 and #5 are open.
