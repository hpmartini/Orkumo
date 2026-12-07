# Nachweise: Thread-Panel wiederherstellen und verbessern (Worker THRD)

Vertrag: `~/MAGOS/briefings/2026-12-07-orkumo-thread-panel.md`

Branches: Orkumo `feat/thread-panel` (Basis `origin/main` 531800b), PR hpmartini/Orkumo#389. agents-ui `feat/thread-panel` (Basis v0.4.67), PR hpmartini/agents-ui#32. Orkumo pinnt den agents-ui-Head `48fdc13` (Panel auf agents-ui 0.4.68 inkl. Caret-Fix #31).

Stand: 2026-12-07.

Bericht: `~/MAGOS/system/runs/handoff/orkumo-thread-panel.md`

Prüfweg:

- Isolierte Instanz: `bash scripts/review/thread-panel-instance.sh start`. Läuft auf Server :3671 und Vite :5671 mit eigenem Datenverzeichnis `/Users/Shared/orkumo-demo/thrd-panel` und nur synthetischen Daten.
- E2E: `node scripts/review/thread-panel-e2e.cjs http://localhost:5671 docs/nachweise/thread-panel`. Ausgabe in `docs/nachweise/thread-panel/evidence/e2e.md`.

| ID   | Befehl / Artefakt                                                                                                                                                                                                                                                                                                                                                                                                  | Ergebnis                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | Bericht §AC-1 (Commits), `docs/nachweise/thread-panel/before-01-tabs.png`, `before-02-all-threads-dropdown.png`                                                                                                                                                                                                                                                                                                    | ✅ Panel in agents-ui `8bd5c40`/`d7e9099` entfernt (2026-12-03), gemergt als agents-ui#26, in Orkumo gepinnt mit #375 `cdfc56f`, erstmals in `v1.0.0-rc.88`. Die „Vorher“-Shots zeigen nur Tabs plus eine flache Liste ohne Suche und Status.                                                                                                                    |
| AC-2 | agents-ui `src/test/threadPanel.test.tsx` (AC-2-Block), E2E `AC-2 groups / last activity / live search`, `ac2-side-list.png`, `ac2-search.png`                                                                                                                                                                                                                                                                     | ✅ Seitenliste mit allen Threads: Gruppen Wartet 2 / Aktiv 3 / Fertig 16, letzte Aktivität je Zeile, Live-Suche („billing“ ergibt 4 Treffer).                                                                                                                                                                                                                    |
| AC-3 | `threadPanel.test.tsx` (AC-3-Block); rot auf main: `evidence/ac3-ac5-red-main.md`; E2E `AC-3 kinds in list/tabs`                                                                                                                                                                                                                                                                                                   | ✅ Bot-Symbol für Agent-Threads, Sprechblase für Themen. Die Kennung „Agent-Thread“/„Themen-Thread“ steht in Liste und Tabs. E2E zählt 5 Agent- und 16 Themen-Threads in der Liste, beide Arten in den Tabs.                                                                                                                                                     |
| AC-4 | agents-ui `src/test/noAutoSwitch.test.tsx`; rot auf main `evidence/ac4-red-main.md` (2 failed), grün auf dem Branch (3/3)                                                                                                                                                                                                                                                                                          | ✅ Eine Frage wechselt den Tab nicht. Tab, Entwurf, Caret und Fokus bleiben; nur der Hinweis „Waiting for you in thread … · Open“ erscheint. 10 alte Tests, die den Sprung festschrieben, sind bewusst umgestellt: Der Nutzer öffnet den Tab selbst.                                                                                                             |
| AC-5 | `threadPanel.test.tsx` (gleiche Namen, Layout-Schalter, Popup mit Suche), `noAutoSwitch.test.tsx` (AC-5-Block); rot auf main `evidence/ac3-ac5-red-main.md`; E2E `AC-5 *`; `ac5-layout-side.png`, `ac5-layout-tabs.png`                                                                                                                                                                                            | ✅ Öffnen aus der Liste fokussiert den vorhandenen Tab (Tab-Zahl vorher 5, nachher 5). Gleichnamige Tabs zeigen ihre Startzeit. Layout „Liste daneben“ oder „nur Tabs“ ist umschaltbar und übersteht einen Reload (`localStorage`).                                                                                                                              |
| AC-6 | Orkumo `test/orchestratorThreads.test.js` „AC-6: start tabs“; rot auf main `evidence/ac6-red-main.md`; E2E `AC-6 start tabs closed`; vorher `ac6-before-start-tabs-open.png`, nachher `ac6-after-start-tabs-closed.png`                                                                                                                                                                                            | ✅ Die Starttabs „Workspace · Main/App/Website orchestrator“ und der Thread eines fertigen Workers ohne Rückmeldung liegen unter „Geschlossen“ und lassen sich wieder öffnen. Threads gescheiterter Worker bleiben offen (Test „keeps the thread of a worker that failed“). Es wird nur das Flag `closed` gesetzt; Herkunft und Agents bleiben (Test prüft das). |
| AC-7 | `ac7-loading.png`, `ac7-error.png`, `ac7-empty.png`; E2E `AC-7 console clean (panel)` und `AC-7 states rendered`                                                                                                                                                                                                                                                                                                   | ✅ Lade-, Fehler- (mit „Erneut versuchen“) und Leerzustand sind zu sehen. Die Konsole ist sauber; einzige Meldung ist der absichtlich erzwungene 500er.                                                                                                                                                                                                          |
| AC-8 | agents-ui `NODE_ENV=test bunx vitest run` 1121/1121, `tsc` ok (agents-ui hat keine CI). Orkumo `bunx tsc --noEmit` ok, `bun run lint` 0 Fehler, `NODE_ENV=test bunx vitest run` 2240/2244: 4 Fehlschläge in `boardWriteRoutes`, `remoteSetting`, `ptyFds` hängen an der lokalen Shell-Umgebung bzw. FD-Timing, nicht an diesem Diff (3 davon grün mit leerer Umgebung). CI: `gh pr checks 389 -R hpmartini/Orkumo` | ✅ Woodpecker grün. PRs offen, Wort angefragt (Merge, danach agents-ui-Tag und Repin auf den Tag).                                                                                                                                                                                                                                                               |
| AC-9 | Frischer Opus-`mw:reviewer` (nur Vertrag + Diff), PR-Kommentare hpmartini/Orkumo#389 (Runde 1: issuecomment-7497482091, Runde 2: siehe PR)                                                                                                                                                                                                                                                                         | ✅ Runde 1/2: 0 blocker / 1 major (behoben in 41b392a + agents-ui 7f50131). Runde 2/2: 0 blocker / 0 major. Offene Minors siehe unten.                                                                                                                                                                                                                           |

## Annahmen (benannt)

- **(a) Zeitpunkt des Verlusts:** rc.88 ist bestätigt (AC-1).
- **(b) Ursache des Sprungs:** die Fokuslogik der Pane (ChatPane-Effekt), nicht die Queue-Zustellung.
- **(c) Starttab:** ein Thread mit nur der Startnachricht eines gestarteten Agents (`origin.from = agent`), danach nichts in seinem Verlauf. Weitere Bedingungen: nicht gebunden, nicht umbenannt, nicht wieder geöffnet, Karenz von 1 h vorbei, keiner seiner Agents läuft noch oder ist gescheitert (`failed` wartet auf Hape und bleibt offen). Das trifft auch beendete Worker-Threads, die nie zurückgeschrieben haben. Für sie gilt dasselbe: geschlossen, nicht gelöscht, mit einem Klick wieder offen. Bei unbekannten Sessions wird nichts geschlossen.
- **„Duplikate“ (AC-5):** Live-Stores (nur gelesen) haben 0 doppelte IDs, aber 12 offene Threads mit gleichem Namen, etwa neu gestartete Worker. Gelöst wird das so: Öffnen fokussiert den vorhandenen Tab, und gleichnamige Tabs zeigen ihre Startzeit.
- **„Horizontal als Option“:** Die Option ist das Layout „nur Tabs“ (Tab-Leiste plus durchsuchbares „Alle Threads“-Popup). Vertikal ist die Liste neben dem Chat; das ist der Standard ab 760 px Pane-Breite.
- **Statusabbildung:**
  - Wartet = Frage, oder ein Agent in needs-input/blocked/failed.
  - Aktiv = Antwort läuft, Warteschlange, keine Antwort, oder ein Agent in working/busy/loop/waiting (`waiting` = wartet auf Subtasks).
  - Fertig = alles andere.

## Bekannte Grenzen

- Lade- und Fehlerzustand zeigt die Pane erst, wenn der Host den Orchestrator kennt, also nach der ersten Liste. Das ist bestehendes Design, damit andere Panes nicht flackern. Der Nachweis nutzt deshalb einen späteren Abruf.
- Schreibt ein wieder gestarteter Agent in einen automatisch geschlossenen Starttab, wird der Tab nicht von selbst wieder geöffnet. Die Nachricht landet trotzdem im geschlossenen Thread.

## Regeln und Konflikte

- Angewandt:
  - Vertrag (Leitplanken, kein Neustart der Live-App, eigener Worktree, Port und Datenverzeichnis).
  - Globale Regeln: Test zuerst rot → grün, Conventional Commits, kein `--no-verify` / force / stash, keine Secrets, nur synthetische Daten.
  - `impeccable` (Operate-Modus, bestehende Konventionen).
  - Review höchstens 2 Runden mit frischem Opus-Reviewer.
- **Konflikt:** Die `/goal`-Bedingung sagt „Kein PR und kein `mw board`“, der Vertrag verlangt PRs (AC-8). Gelöst so: PRs sind offen, aber nicht gemergt („PR offen, Wort angefragt“); `mw board` wurde nicht benutzt.
- **Hook-Fehlzündung:** Ein Hook meldet „Orchestrator: keine Delegation“, obwohl diese Session der Worker ist.

## Offen nach Review (keine 3. Runde)

- REVIEW-2 offen: [minor] Fehlt ein Agent in einer bekannten Session-Liste (gelöscht oder auf einer Peer-Instanz), gilt er als beendet. Sein Starttab schließt dann nach 1 h; gelöscht wird nichts.
- REVIEW-2 offen: [minor] Die Vorprüfung ruft bei jedem Poll `routedEntries` für beendete Agent-Threads erneut auf. Kostet nur CPU.
- REVIEW-2 offen: [minor] In der Seitenliste und im Popup fehlt bei gleichnamigen Threads die Startzeit, die die Tabs zeigen.
- REVIEW-2 offen: [minor] a11y:
  - Der Layout-Schalter wird doppelt angesagt (`aria-pressed` plus wechselndes Label).
  - Das Popup ist `role=menu`, enthält aber eine Suche.
  - Die Art (Agent/Thema) steht nur in `aria-description`.
- REVIEW-2 offen: [minor] AC-6-Lesart: Ein Starttab bleibt offen, solange sein Orchestrator noch läuft. Bitte bestätigen.

## Vorgezogen: AC-4 als eigener PR (Wunsch Hape über Orchestrator-Proxy)

- PRs: agents-ui#33 (gestapelt auf #31 Caret-Fix) und Orkumo#390 (gestapelt auf #388, Pin `42a80e4`).
- Test: rot 2/3, grün 3/3; agents-ui-Suite 1111/1111.
- Stand: PR offen, Wort angefragt.

## Abschluss

- AC-1: Der Handoff `~/MAGOS/system/runs/handoff/orkumo-thread-panel.md` (Bericht) verlinkt die Vorher-Screenshots `docs/nachweise/thread-panel/before-01-tabs.png` und `before-02-all-threads-dropdown.png` und nennt die Commits `8bd5c40` und `d7e9099` (agents-ui) sowie `cdfc56f` (Orkumo, rc.88).
- AC-8 CI (2026-12-07):
  - Woodpecker ist grün auf Orkumo#389 Head `cf18591` (Pipeline 482) und auf Orkumo#390 (Pipeline 481).
  - agents-ui hat keine CI (#32, #33). Ersatz ist der lokale Lauf: 1121/1121 und 1111/1111.
- Merge: **PR offen, Wort angefragt** (agents-ui#31 → #33 → #32, Orkumo#388/#390 → #389; danach agents-ui-Tag und Repin).
- AC-6-Lesart (Starttab bleibt offen, solange sein Orchestrator läuft): Übergabepunkt, wartet auf Hape.
