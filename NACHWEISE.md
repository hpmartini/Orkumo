# Nachweise: Thread-Panel wiederherstellen und verbessern (Worker THRD)

Vertrag: `~/MAGOS/briefings/2026-12-07-orkumo-thread-panel.md`

Branches: Orkumo `feat/thread-panel` (Basis `origin/main` 531800b), PR hpmartini/Orkumo#389. agents-ui `feat/thread-panel` (Basis v0.4.67), PR hpmartini/agents-ui#32. Orkumo pinnt agents-ui `v0.4.70` (Panel #32 plus Hotfix #34).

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
- AC-6-Lesart (Starttab bleibt offen, solange sein Orchestrator läuft): von APPOR am 2026-12-08 bestätigt (Hape kann widersprechen).

---

## Frühere Nachweise: Nachweise: Nachrichten-Overhead zwischen Agents senken (Teil 2 zu #384)

Vertrag: `~/MAGOS/briefings/2026-12-07-nachrichten-overhead-senken.md` · Branch `feat/nachrichten-overhead` (Basis `origin/main` 531800b) · Handoff `~/MAGOS/system/runs/handoff/nachrichten-overhead.md`

| ID   | Befehl / Artefakt                                                                                                                                                                                                                                                                                                                                                                                                                | Ergebnis                                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | `python3 -I scripts/review/nachrichten-overhead-measure.py --day 2026-12-07 --projects ~/.claude/projects --agents <orkumo agents --all --json>`; Tabelle im Handoff                                                                                                                                                                                                                                                             | 93 Meldungen an Orchestratoren, 92 Turns, 0 per `--info`; 60 (65 %) reiner Status: 166 Requests, 80,5k Output, 130,7k Cache-Creation, 142k bleibende Last |
| AC-2 | Diffs: mw `187130d` (`mw goal` MELDUNG, `quota watch --info`), hape-skills `f547ba5` (Sende-Sperre, Orchestrator-Skill), Orkumo `server/orchestrator/agents.md`/`skill.md`, Live-Rollendateien (Diff im Handoff-Ordner, privat); Tests `test_goal.test_status_lines_do_not_wake_the_orchestrator`, `test_usage.WatchTest`, `sendeSperre: Status an Orchestratoren nur mit --info`, `messageOverhead.test.js` „AC-2 seeded files“ | grün; Board-Worker melden per `mw board ask` (kein `orkumo send`), `mw agents send` ist Auftrag (bleibt weckend)                                          |
| AC-3 | `NODE_ENV=test bunx vitest run test/messageOverhead.test.js`; `docs/nachweise/nachrichten-overhead/ac3-ac4-red.txt` → `-green.txt`                                                                                                                                                                                                                                                                                               | rot (8) → grün                                                                                                                                            |
| AC-4 | `test/messageOverhead.test.js` (Digest einmal, nicht in Dialog-Antwort/Slash, nicht bei Verwurf, Reply-Route)                                                                                                                                                                                                                                                                                                                    | Unit grün; AC-4 blockiert: wartet auf Hape (Dev-Server-Transkriptauszug kommt aus dem AC-5-Lauf)                                                          |
| AC-5 | `scripts/review/nachrichten-overhead-ac5.sh` gegen Dev-Server :3197                                                                                                                                                                                                                                                                                                                                                              | AC-5 blockiert: Regel verbietet es (Ambition-Sperre lehnt `orkumo start` des Testempfängers ab, 2×); wartet auf Hape: Lauf per `!`                        |
| AC-6 | Woodpecker Orkumo#387, mw#295; hape-skills#49 ohne CI: `claude plugin test plugins/hape-leitplanken` 66/66, omp 73/73; Orkumo lokal 2249/2253 (4 rot auch auf Basis 531800b), tsc 0, eslint 0; mw lokal 1 rot auch auf main                                                                                                                                                                                                      | siehe PR-Checks                                                                                                                                           |
| AC-7 | Review R1 https://github.com/hpmartini/Orkumo/pull/387#issuecomment-7487594329, R2 https://github.com/hpmartini/Orkumo/pull/387#issuecomment-7487658164                                                                                                                                                                                                                                                                          | 0 Blocker, 0 Major nach R2; Funde behoben                                                                                                                 |

Nachtrag (APPOR-Befund 07.12.): `--info` an einen Worker wird normal zugestellt, nur Orchestratoren behalten Infos. Test `messageOverhead.test.js` „an --info note to a worker…“, rot `docs/nachweise/nachrichten-overhead/info-an-worker-red.txt` → grün (698bd49).

# Nachweise: Session-Host – Sessions überleben Beenden, Update, Absturz

Vertrag: `~/MAGOS/briefings/2026-12-05-orkumo-session-host.md` · Branch `feat/session-host` (Basis `origin/main` 0b55be6) · Stand 2026-12-07 · Phase 2 umgesetzt (Option A).

Bericht: `~/MAGOS/system/runs/handoff/orkumo-session-host.md` · Spec: [docs/specs/session-host.md](docs/specs/session-host.md)

| ID   | Befehl / Artefakt                                                                                                                                                                                                                                                                                                | Ergebnis                                                                                                                                                                                                                                                                                                                                               |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC-1 | `node scripts/review/session-host-ac1.mjs <worktree> 3471 <tmp-data>` → [docs/specs/session-host-ac1-messlauf.md](docs/specs/session-host-ac1-messlauf.md); Live-Zählung nur lesend (ps/lsof) im MAGOS-Spec-Anhang                                                                                               | Claude- und omp-Panes (Holder) überleben SIGTERM und SIGKILL, Reattach mit gleicher PID; Shell-Pane (Server-PTY) stirbt, neue Session; Server hält 1 ptmx je Shell; `claude attach` und `replyViaAttach` laufen als Server-PTY (live: 2 ptmx = 2 attach-Ansichten); Holder ≈ 46 MB RSS; Server-Ende mit offenen Panes 10,7 s (Electron killt nach 5 s) |
| AC-2 | [docs/specs/session-host.md](docs/specs/session-host.md) (3 Optionen, je Bleibt/Absturz/Update/Reboot/Aufwand/Risiko/Migration/Testplan; Empfehlung A); je 1 Zeile an Orchestrator-Proxy und App-Orchestrator per `orkumo send` (IDs im Bericht) — Hook erlaubt nur eine Zeile ≤ 300 Zeichen, Details im Bericht | erledigt; Aufwand in Tokens statt „Tagen“ (Hapes Regel geht vor, Abschnitt unten), Wortlaut-Änderung des Vertrags an APPOR gemeldet                                                                                                                                                                                                                    |
| AC-3 | Nachricht APPOR 4193990b via `orkumo send`, 07.12. (Hape-Wort über Proxy)                                                                                                                                                                                                                                        | erledigt: Option A (Holder für alle Session-Arten); Shell nach Reboot neu im selben Ordner ok; 46 MB je Holder ok; Merge bleibt Übergabe                                                                                                                                                                                                               |
| AC-4 | `test/messageOverhead.test.js` (Digest einmal, nicht in Dialog-Antwort/Slash, nicht bei Verwurf, Reply-Route)                                                                                                                                                                                                    | Unit grün; AC-4 blockiert: wartet auf Hape (Dev-Server-Transkriptauszug kommt aus dem AC-5-Lauf)                                                                                                                                                                                                                                                       |
| AC-5 | `scripts/review/nachrichten-overhead-ac5.sh` gegen Dev-Server :3197                                                                                                                                                                                                                                              | AC-5 blockiert: Regel verbietet es (Ambition-Sperre lehnt `orkumo start` des Testempfängers ab, 2×); wartet auf Hape: Lauf per `!`                                                                                                                                                                                                                     |
| AC-6 | Woodpecker Orkumo#387, mw#295; hape-skills#49 ohne CI: `claude plugin test plugins/hape-leitplanken` 66/66, omp 73/73; Orkumo lokal 2249/2253 (4 rot auch auf Basis 531800b), tsc 0, eslint 0; mw lokal 1 rot auch auf main                                                                                      | siehe PR-Checks                                                                                                                                                                                                                                                                                                                                        |
| AC-7 | Review R1 https://github.com/hpmartini/Orkumo/pull/387#issuecomment-7487594329, R2 https://github.com/hpmartini/Orkumo/pull/387#issuecomment-7487658164                                                                                                                                                          | 0 Blocker, 0 Major nach R2; Funde behoben                                                                                                                                                                                                                                                                                                              |
| AC-8 | PR hpmartini/Orkumo#386 (+ hpmartini/agents-ui#29); Woodpecker-Pipeline 458 auf 513e7e4 (Doku-Commits danach); Review Phase 2 Runde 1/2 und 2/2 (unten)                                                                                                                                                          | erledigt: CI grün; Review R1 0/0 blocker/major, R2 0/2: major 1 behoben + nachgemessen, major 2 behoben (Queue nach kill -9, Threads gemessen); offen nur minor: REVIEW-5..8, REVIEW-10 (unten). Merge = Übergabe an Hape                                                                                                                              |

### Review

- Runde 1/2 (frischer Opus-Reviewer `mw:reviewer`, nur Vertrag + Diff): 0 blocker, 1 major, 6 minor.
  - major „Aufwand in Tokens statt Tagen (AC-2 fordert Tage)“: bewusst nicht zurückgedreht. Hapes Regel (Aufwand in Tokens, nie in Tagen) und die ausdrückliche Anweisung des Orchestrator-Proxys gehen dem Vertragswortlaut vor; Messbasis und Herleitung stehen in der Spec §2.
  - minor behoben: Ort von `buildShellUrl` und Begründung der agents-ui-Änderung, „bleibt“-Zeilen bei B/C, Reboot-Formulierung bei C, `try/finally`-Aufräumen im Messskript (erneut gelaufen, Ergebnis unverändert).
  - minor ohne Änderung: Update A→B in Dev nicht gemessen (Spec sagt das, Beleg rc86); 1 statt 3 Zeilen an den Proxy (Hook-Limit, später 3 Token-Zeilen auf Proxy-Anfrage nachgereicht).

### Stand

AC-1..AC-7 erledigt (Option A umgesetzt: jede PTY im Holder, Reboot-Fortsetzung über `pane-sessions.json`). AC-8 (CI + Review) in Arbeit.

### Review Runde 2/2

0 blocker, 0 major. Offene minor (laut Vertrag nach Runde 2 nicht nachgebessert):

- REVIEW-1 offen: [minor] `scripts/review/session-host-ac1.mjs` Aufräumen killt per SIGKILL auch früh gestorbene PIDs; bei PID-Wrap (Lauf verbraucht ~36 000 PIDs) könnte ein fremder Prozess getroffen werden. Abhilfe: PPID/Kommando vor dem Kill prüfen.
- REVIEW-2 offen: [minor] ESRCH zwischen `alive()` und `process.kill` im `finally` verhindert das SIGTERM an den eigenen Dev-Server.
- REVIEW-3 offen: [minor] Lebt der Server nach 20 s noch, geht seine PID verloren (`server = null`), `finally` räumt ihn nicht auf.
- REVIEW-4 offen: [minor] Kopf des Messprotokolls nennt 530ba93; das gemessene Skript kam erst mit c95f045.

### Abweichung AC-2 (Aufwand)

Vertrag: „Aufwand in Tagen“. Hapes Regel (Aufwand in Tokens) und die Anweisung des Orchestrator-Proxys („Aufwand nie in Tagen schätzen“) gehen vor; die Spec nennt Aufwand in Tokens mit Messbasis. Keine Tage-Angabe.

Blockade aufgehoben 07.12.: Hape wählt Option A (über APPOR 4193990b).

### Review Phase 2, Runde 1/2

Review-Runde 1/2: 0 blocker/major (7 minor).

Frischer Opus-Reviewer (`mw:reviewer`, nur Vertrag + Diff), Läufe AC-4/AC-6 auf 54f1693 selbst wiederholt: 0 blocker, 0 major, 7 minor.

- behoben: (2) Waisen-Timer je Shell-ID, ein erneutes Lösen ersetzt den alten; (3) gleichzeitiges Öffnen derselben Shell teilt einen Holder, eine Shell-URL mit Agent-ID wird abgelehnt (Test); (4) eine absichtlich beendete Pane wird bis zum Ende ihrer PTY nicht neu erfasst (Test); (1, Tests) `upgradeOrigin` beendet die Holder seiner Server; (6 teilweise) Skript setzt `ORKUMO_GITHUB_POLL=0`.
- REVIEW-5 offen: [minor] eine Shell, die < 30 s vor dem Beenden gelöst wurde, endet erst beim nächsten Start auf demselben Datenordner. Ein Leerlauf-Timeout im Holder würde Shells über ein längeres Beenden töten (gegen AC-4); bewusst so.
- REVIEW-6 offen: [minor] Der Update-Lauf A→B misst gebündelt→Quelle desselben Commits; der echte Übergang vom alten Build verliert Shells und offene `claude attach`-Ansichten einmal. Hinweis an Hape: Shell-Arbeit vor dem ersten Update mit diesem Stand sichern.
- REVIEW-7 offen: [minor] Lücken in der Messung (Queue nach kill -9 und Threads inzwischen gemessen): omp nach dem Neustart nur PID/reattached, omp-Reboot-Resume und `claude attach`-Ansicht nur über Code-Pfad und Unit-Test.
- REVIEW-8 offen: [minor] `package.json` pinnt agents-ui auf den Head von agents-ui#29; vor dem Merge von #386 muss #29 gemergt und getaggt sein, dann den Pin auf den Tag umstellen.

### Review Phase 2, Runde 2/2

Review-Runde 2/2: 2 blocker/major (0 blocker, 2 major; beide behoben und nachgemessen, siehe unten). Vertrag: höchstens 2 Runden, daher keine dritte; Reste als REVIEW-k offen.

Frischer Opus-Reviewer, Head b2d395a: 0 blocker, 2 major, 5 minor. Korrekturen aus Runde 1 tragen (Waisen-Timer live geprüft).

- behoben, major (1): Reboot-Fortsetzung kam bei offener Seite nicht an. Die Seite liest aus dem veröffentlichten Listing (SSE), nur `listSessions` lief durch `withResumablePanes`. Jetzt läuft auch `publishSessions` hindurch. Nachweis: `reboot` mit abonnierter Seite ALL OK auf 8ec385b (Messlauf, letzter Abschnitt). minor (1) dürfte sich damit erledigen (Grabstein wird bei jeder Veröffentlichung geprüft; nicht eigens getestet).
- behoben, major (2) teilweise: Die Queue wird jetzt auch nach kill -9 geprüft, zugestellt (Messlauf).
- behoben, minor (3): Eine Agent-ID, die als Terminal läuft, bekommt keinen zweiten Holder. minor (4): Nur ein Agent-PTY mit Exit 0 trägt die Pane aus, eine `claude attach`-Ansicht nicht (Test).
- behoben, major (2) Rest: „Threads da“ jetzt gemessen. `restart` und `update` öffnen einen Thread an der Orchestrator-Pane, nach SIGTERM, kill -9 und Update ist er gelistet, Zahl gleich (Messlauf, letzter Abschnitt).
- REVIEW-10 offen: [minor] Eine Ersatz-Zeile trägt die alte Zeilen-ID. Stop oder Entfernen per `claude stop/rm` kann nach dem Reboot fehlschlagen, bevor `forgetSession` läuft. Die Zeile lässt sich dann nur über den Pane-Stop (`killPanePtys`) austragen.
- REVIEW-8 (Pin auf Commit statt Tag) gilt weiter, siehe oben; agents-ui#29 hat kein CI.
- Hinweis des Reviewers: `boardWriteRoutes` (2) und `remoteSetting` (1) sind lokal nur rot, weil `DEVORBIT_REMOTE`/`ORKUMO_PANE_ID` der Shell durchschlagen (mit `env -u …` 9/9 grün). `ptyFds` „prune …“ ist auf `main` rot und läuft im CI nicht (nur darwin).

- nicht geprüft (Hinweis): `keepMainAgentAlive` sieht die Zeilen vor `withResumablePanes`; nach einem Reboot könnte der Hauptagent neu starten, während seine Ersatz-Zeile noch steht.
- ohne eigenen Test: Gegen-Sperre in `openAgentPty` (Agent-ID, die als Terminal läuft).

AC-8 offen: frisches Review des Endstands nach Runde 2 durch den Vertrag ausgeschlossen (höchstens 2 Runden, Korrekturen per Messlauf belegt); Merge-Übergabe wartet auf Hapes Wort (agents-ui#29 mergen + taggen, Pin in #386 auf den Tag = REVIEW-8, dann #386). Vertrag: höchstens 2 Review-Runden, beide durch; die Korrekturen nach Runde 2 sind durch Messläufe belegt, keine dritte Runde. APPOR 4193990b: bis zum Merge-Wort keine weitere Arbeit.

---

# Nachweise: Eingabefeld folgt dem Caret (Enter/Tab in Aufzählung)

Auftrag: APPOR-Folgeauftrag 07.12. (Hape-Wort), Thema `orkumo-scroll-bug` · Bericht: `~/MAGOS/system/runs/handoff/orkumo-scroll-bug.md` · Branch `fix/composer-caret-scroll` (Basis `origin/main` 531800b) · Fix agents-ui `fix/composer-caret-scroll` 772b5b1 ([PR #31](https://github.com/hpmartini/agents-ui/pull/31), Basis v0.4.67)

| ID                       | Befehl / Artefakt                                                                                                                                                                                                                            | Ergebnis                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CARET-1 Repro rot        | `PW=<playwright> E2E=scripts/review/caret-scroll-e2e.cjs bash scripts/review/scroll-stick.sh` auf v0.4.67, Commit 000d487 → [Ausgabe](docs/review/caret-scroll-red.txt), [Screenshot](docs/screenshots/caret-scroll-vorher-enter-at-top.png) | rot, 5 FAILED: Enter Zeile 3 `scrollTop 32 → 689`, Tab Zeile 3 `32 → 665`, Enter Zeile 20 `440 → 689`, Tab Zeile 20 `440 → 665`, Enter letzte sichtbare Zeile `9 → 689`; Caret jeweils außer Sicht                                                                                                                                                              |
| CARET-2 RC               | Setter-Falle auf `textarea.scrollTop` im selben Lauf → [Ausgabe](docs/review/caret-scroll-rc.txt)                                                                                                                                            | genau ein Aufruf `scrollTop=1000` mit `selectionEnd 393 = Länge 393` aus `commitHookEffectListMount`: `fit()` (Layout-Effekt in `useAutoGrowTextarea`) läuft vor dem Caret-Restore in `ChatComposer`, sieht das Caret nach dem kontrollierten Wertwechsel am Ende und scrollt ans Ende; danach setzt `setSelectionRange` das Caret zurück, das Feld folgt nicht |
| CARET-3 Fix grün         | gleicher Lauf mit Pin 772b5b1 → [Ausgabe](docs/review/caret-scroll-green.txt), [Screenshot](docs/screenshots/caret-scroll-nachher-enter-at-top.png); Unit `src/test/composerCaretScroll.test.tsx` (rot vor Fix: `expected 72 ≥ 864`)         | ALL PASS: Enter/Tab Zeile 3 `32 → 32`, Zeile 20 `440 → 440`, letzte sichtbare Zeile `9 → 41` (Zeile + Innenabstand sichtbar; Browser-eigenes Enter auf v0.4.67 als Referenz `9 → 30`, Zeile angeschnitten); Tab-Fälle prüfen, dass die Einrückung lief; agents-ui 1108/1108, tsc grün                                                                           |
| CARET-4 kein Rückschritt | `scripts/review/scroll-stick.sh` (Log-Ende/Position) mit Pin 772b5b1 → [Ausgabe](docs/review/scroll-stick-green.txt); Orkumo `tsc --noEmit -p .`                                                                                             | ALL PASS, Lücke/Drift 0; tsc grün                                                                                                                                                                                                                                                                                                                               |

Offen: Pin auf Commit 772b5b1 statt Tag (APPOR: kein Tag auf PR-Head; nach agents-ui-Merge `v0.4.68` setzen, Pin umstellen, im Merge-Schritt). Review R1: Lint-Fehler behoben (Pipeline 473 grün); Minor behoben: Caret-Folgen nur nach Wertwechsel (Wheel-Position bleibt bei Resize), Präfix bis Wortende, ohne Placeholder, Rückwärts-Auswahl. DispatchInput Ctrl+J setzt das Caret per rAF (gleiche Fehlerklasse, nicht Teil dieses Auftrags).

Review: Runde 1/2 2 major (Lint behoben, Pin per APPOR-Entscheid), Runde 2/2 0 blocker/major. Der Lauf mit Pin 772b5b1 lieferte textgleiche grüne Ausgaben (Dateien daher zuletzt in 3e8a86d geändert; s. REVIEW-3). Orkumo-CI grün: Pipeline 475 @1c65db0. agents-ui PR #31 ohne CI (Repo hat keine).

- REVIEW-1 offen: [minor] `fit(true)` läuft auch bei Änderung von `pinned`/`min`/`max` (Griff ziehen bei fokussiertem Feld scrollt zum Caret); Caret-Folgen also nach Wertwechsel und Höhen-Pin.
- REVIEW-2 offen: [minor] Wort ohne Leerzeichen länger als die Feldhöhe (URL, base64): Caret im vorderen Teil bleibt ggf. außer Sicht.
- REVIEW-3 offen: [minor] e2e-Ausgabe druckt weder agents-ui-SHA noch `edited`; Pin nur über Commit-Historie belegt.
- REVIEW-4 offen: [minor] agents-ui `chatPane.test.tsx` „an unchanged poll keeps the same list“ flaky (2/4 rot beim Reviewer), ohne Bezug zum Diff.
- REVIEW-5 offen: [minor] Kopie-Breite = border-box; bei klassischen Scrollbalken (Windows/Linux) anderer Umbruch.

### AC-4 kein automatischer Tab-Wechsel (Vertrag `2026-12-07-orkumo-thread-panel`)

| ID   | Befehl / Artefakt                                                                                                                                                                                                | Ergebnis                                                                                                                                                                       |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC-4 | agents-ui#33 `NODE_ENV=test bunx vitest run src/test/noAutoSwitch.test.tsx`: rot mit altem ChatPane (`docs/review/no-auto-switch-red.txt`), grün mit Fix (`docs/review/no-auto-switch-green.txt`); Pin `35c045a` | ✅ rot 2/3 → grün 3/3, agents-ui-Suite 1111/1111. Eine Frage in einem anderen Thread wechselt den Tab nicht; Tab, Entwurf, Caret und Fokus bleiben, nur der Hinweis erscheint. |

---

# Nachweise: Hotfix Eingabefeld – Pfeil hoch nur an Zeile 1/Spalte 1, Feld folgt dem Caret bei Pos1/Ende

Auftrag: APPOR-Folgeauftrag 08.12. (Hape) · Bericht: `~/MAGOS/system/runs/handoff/orkumo-scroll-bug.md` · Branch `fix/composer-home-history` (Basis `origin/main`) · Fix agents-ui `fix/composer-home-history` 2599aed (Basis agents-ui main 2933aa5)

| ID                    | Befehl / Artefakt                                                                                                                                                                                                                                                                                        | Ergebnis                                                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HH-1 Repro rot        | `PW=<playwright> E2E=scripts/review/home-history-e2e.cjs bash scripts/review/scroll-stick.sh` auf main-Pin 35c045a, Commit 600a8d1 → [Ausgabe](docs/review/home-history-red.txt), [Screenshot](docs/screenshots/home-history-vorher-home-30.png)                                                         | rot, 4 FAILED: Pfeil hoch holt „Question 39“ bei Caret am Ende der umgebrochenen ersten Zeile (807), mitten in Zeile 2 (403) und in Zeile 1 Spalte 5; Pos1 ×13 bis ×40: Caret-Zeile außer Sicht (`scrollTop` bleibt 665) |
| HH-2 RC               | Code: `historyStep` (`src/utils/chatComposer.ts`) prüfte nur „kein `\n` vor dem Caret“; Pos1/Ende in `ChatComposer` setzen das Caret per `setSelectionRange`, der Browser scrollt dabei nicht                                                                                                            | Ursache je Fehler eine Stelle                                                                                                                                                                                            |
| HH-3 Fix grün         | gleicher Lauf mit Pin 2599aed → [Ausgabe](docs/review/home-history-green.txt), [Screenshot](docs/screenshots/home-history-nachher-home-30.png); Unit `chatComposer.test.ts`, `composerCaretScroll.test.tsx` (rot auf agents-ui main 2933aa5: [Ausgabe](docs/review/home-history-unit-red.txt), 3 failed) | ALL PASS: Pfeil hoch behält den Text außer bei Caret 0, leeres Feld holt weiter den Verlauf; Pos1 ×40: Caret-Zeile immer sichtbar, erreicht Position 0; neu Ende ×40 von oben; agents-ui 1113/1113, tsc grün             |
| HH-4 kein Rückschritt | `caret-scroll-e2e.cjs`, `scroll-stick-e2e.cjs` mit Pin 2599aed → [Caret](docs/review/caret-scroll-home-history.txt), [Log](docs/review/scroll-stick-home-history.txt)                                                                                                                                    | beide ALL PASS                                                                                                                                                                                                           |

Pin auf PR-Head 2599aed (Release zusammen mit Thread-Panel #32/#389; Merge und Tag macht GD).

Review R1 (mw:reviewer, opus): 1 major (HH-4 ohne frisches Artefakt) behoben: Läufe auf Pin 2599aed als `*-home-history.txt`; Minor behoben: Ende-Test, Unit-Rot-Artefakt.

Review R2 (mw:reviewer, opus): 0 blocker/major.

- REVIEW-1 offen: [minor] Ende ×N nur per Unit-Test belegt, nicht in `home-history-e2e.cjs` (Auftrag nennt nur Pos1).
- REVIEW-2 offen: [nit] e2e-Ausgaben nennen den Pin nicht selbst; Pin 2599aed steht nur hier.
- REVIEW-3 offen: [minor, so gewollt] nach dem Herunterblättern im Verlauf setzt Pfeil hoch zuerst das Caret auf 0, erst der nächste Druck holt die ältere Nachricht (wörtlich nach Auftrag).

Nach Merge agents-ui #34 (v0.4.70) und Orkumo #389: Branch auf main rebased, Pin kommt aus main (`#v0.4.70`, enthält 2599aed); dieser PR trägt nur Test und Nachweise. `home-history-e2e.cjs` auf v0.4.70: ALL PASS → [Ausgabe](docs/review/home-history-v0.4.70.txt).
