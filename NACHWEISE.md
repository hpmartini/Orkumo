# Nachweise: Session-Host – Sessions überleben Beenden, Update, Absturz

Vertrag: `~/MAGOS/briefings/2026-12-05-orkumo-session-host.md` · Branch `feat/session-host` (Basis `origin/main` 0b55be6) · Stand 2026-12-07 · Phase 2 umgesetzt (Option A).

Bericht: `~/MAGOS/system/runs/handoff/orkumo-session-host.md` · Spec: [docs/specs/session-host.md](docs/specs/session-host.md)

| ID   | Befehl / Artefakt                                                                                                                                                                                                                                                                                                | Ergebnis                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | `node scripts/review/session-host-ac1.mjs <worktree> 3471 <tmp-data>` → [docs/specs/session-host-ac1-messlauf.md](docs/specs/session-host-ac1-messlauf.md); Live-Zählung nur lesend (ps/lsof) im MAGOS-Spec-Anhang                                                                                               | Claude- und omp-Panes (Holder) überleben SIGTERM und SIGKILL, Reattach mit gleicher PID; Shell-Pane (Server-PTY) stirbt, neue Session; Server hält 1 ptmx je Shell; `claude attach` und `replyViaAttach` laufen als Server-PTY (live: 2 ptmx = 2 attach-Ansichten); Holder ≈ 46 MB RSS; Server-Ende mit offenen Panes 10,7 s (Electron killt nach 5 s)                                                                                                  |
| AC-2 | [docs/specs/session-host.md](docs/specs/session-host.md) (3 Optionen, je Bleibt/Absturz/Update/Reboot/Aufwand/Risiko/Migration/Testplan; Empfehlung A); je 1 Zeile an Orchestrator-Proxy und App-Orchestrator per `orkumo send` (IDs im Bericht) — Hook erlaubt nur eine Zeile ≤ 300 Zeichen, Details im Bericht | erledigt; Aufwand in Tokens statt „Tagen“ (Hapes Regel geht vor, Abschnitt unten), Wortlaut-Änderung des Vertrags an APPOR gemeldet                                                                                                                                                                                                                                                                                                                     |
| AC-3 | Nachricht APPOR 4193990b via `orkumo send`, 07.12. (Hape-Wort über Proxy)                                                                                                                                                                                                                                        | erledigt: Option A (Holder für alle Session-Arten); Shell nach Reboot neu im selben Ordner ok; 46 MB je Holder ok; Merge bleibt Übergabe                                                                                                                                                                                                                                                                                                                |
| AC-4 | `node scripts/review/session-host-check.mjs restart <wt> <port> <tmp-data>` → [docs/specs/session-host-phase2-messlauf.md](docs/specs/session-host-phase2-messlauf.md)                                                                                                                                           | erledigt: Threads bleiben (Orchestrator-Pane, Thread vor/nach gleich), claude, omp, Shell überleben Server-SIGTERM mit gleicher PID (reattached), Scrollback da, Claude-Pane mit Pane + Session-ID gelistet; zweite Queue-Nachricht über den Neustart gehalten, danach zugestellt (im Transkript); Server-ptmx 0. `claude attach`-Ansichten: gleicher Code-Pfad wie Shell (`openTerminalPty`), nicht eigens gemessen (bräuchte eigenen Hintergrund-Job) |
| AC-5 | `restart` (kill -9) und `update` (`ENTRY_A=dist-server/index.js`, gebündelt → Quelle; dazu origin/main → Branch) → [docs/specs/session-host-phase2-messlauf.md](docs/specs/session-host-phase2-messlauf.md)                                                                                                      | erledigt: Threads bleiben bei kill -9 und Update; kill -9 (Queue zugestellt, 8ec385b) und Update A→B gebündelt → Quelle (ALL OK auf 38803d2): alle Arten bleiben, gleiche PIDs, Queue zugestellt. Einmaliger Übergang vom alten Build (Shell-PTY noch im Server): Agents + Queue bleiben, die Shell nicht (erwartet, alter Build hält ihren Master)                                                                                                     |
| AC-6 | `reboot` → [docs/specs/session-host-phase2-messlauf.md](docs/specs/session-host-phase2-messlauf.md); Unit `test/paneResume.test.js`                                                                                                                                                                              | erledigt: nach Ende von Agents, Holdern und Server listet der neue Server die Claude-Pane mit `--resume <gleiche ID>`; geöffnet läuft sie mit derselben Session-ID (aus dem Listing gelesen); Shell neu im selben Ordner (Hape ok). omp ohne Prompt hat keine Session → keine Zeile (nichts fortzusetzen); omp mit Prompt nur per Unit-Test (omp-Modell nicht auf Claude festgelegt, daher kein Live-Prompt)                                            |
| AC-7 | `count` (20 Sessions: 4 claude, 8 omp, 8 Shell) → [docs/specs/session-host-phase2-messlauf.md](docs/specs/session-host-phase2-messlauf.md)                                                                                                                                                                       | erledigt: Server-ptmx 0 bei 20 Sessions und nach Neustart; Kontrolle: gleiche Zählung sieht 1 ptmx im Holder; alle 20 mit gleicher PID zurück (Stretch-Ziel)                                                                                                                                                                                                                                                                                            |
| AC-8 | PR hpmartini/Orkumo#386 (+ hpmartini/agents-ui#29); Woodpecker-Pipeline 458 auf 513e7e4 (Doku-Commits danach); Review Phase 2 Runde 1/2 und 2/2 (unten)                                                                                                                                                          | erledigt: CI grün; Review R1 0/0 blocker/major, R2 0/2: major 1 behoben + nachgemessen, major 2 behoben (Queue nach kill -9, Threads gemessen); offen nur minor: REVIEW-5..8, REVIEW-10 (unten). Merge = Übergabe an Hape                                                                                                                                                                                                                               |

## Review

- Runde 1/2 (frischer Opus-Reviewer `mw:reviewer`, nur Vertrag + Diff): 0 blocker, 1 major, 6 minor.
  - major „Aufwand in Tokens statt Tagen (AC-2 fordert Tage)“: bewusst nicht zurückgedreht. Hapes Regel (Aufwand in Tokens, nie in Tagen) und die ausdrückliche Anweisung des Orchestrator-Proxys gehen dem Vertragswortlaut vor; Messbasis und Herleitung stehen in der Spec §2.
  - minor behoben: Ort von `buildShellUrl` und Begründung der agents-ui-Änderung, „bleibt“-Zeilen bei B/C, Reboot-Formulierung bei C, `try/finally`-Aufräumen im Messskript (erneut gelaufen, Ergebnis unverändert).
  - minor ohne Änderung: Update A→B in Dev nicht gemessen (Spec sagt das, Beleg rc86); 1 statt 3 Zeilen an den Proxy (Hook-Limit, später 3 Token-Zeilen auf Proxy-Anfrage nachgereicht).

## Stand

AC-1..AC-7 erledigt (Option A umgesetzt: jede PTY im Holder, Reboot-Fortsetzung über `pane-sessions.json`). AC-8 (CI + Review) in Arbeit.

## Review Runde 2/2

0 blocker, 0 major. Offene minor (laut Vertrag nach Runde 2 nicht nachgebessert):

- REVIEW-1 offen: [minor] `scripts/review/session-host-ac1.mjs` Aufräumen killt per SIGKILL auch früh gestorbene PIDs; bei PID-Wrap (Lauf verbraucht ~36 000 PIDs) könnte ein fremder Prozess getroffen werden. Abhilfe: PPID/Kommando vor dem Kill prüfen.
- REVIEW-2 offen: [minor] ESRCH zwischen `alive()` und `process.kill` im `finally` verhindert das SIGTERM an den eigenen Dev-Server.
- REVIEW-3 offen: [minor] Lebt der Server nach 20 s noch, geht seine PID verloren (`server = null`), `finally` räumt ihn nicht auf.
- REVIEW-4 offen: [minor] Kopf des Messprotokolls nennt 530ba93; das gemessene Skript kam erst mit c95f045.

## Abweichung AC-2 (Aufwand)

Vertrag: „Aufwand in Tagen“. Hapes Regel (Aufwand in Tokens) und die Anweisung des Orchestrator-Proxys („Aufwand nie in Tagen schätzen“) gehen vor; die Spec nennt Aufwand in Tokens mit Messbasis. Keine Tage-Angabe.

Blockade aufgehoben 07.12.: Hape wählt Option A (über APPOR 4193990b).

## Review Phase 2, Runde 1/2

Review-Runde 1/2: 0 blocker/major (7 minor).

Frischer Opus-Reviewer (`mw:reviewer`, nur Vertrag + Diff), Läufe AC-4/AC-6 auf 54f1693 selbst wiederholt: 0 blocker, 0 major, 7 minor.

- behoben: (2) Waisen-Timer je Shell-ID, ein erneutes Lösen ersetzt den alten; (3) gleichzeitiges Öffnen derselben Shell teilt einen Holder, eine Shell-URL mit Agent-ID wird abgelehnt (Test); (4) eine absichtlich beendete Pane wird bis zum Ende ihrer PTY nicht neu erfasst (Test); (1, Tests) `upgradeOrigin` beendet die Holder seiner Server; (6 teilweise) Skript setzt `ORKUMO_GITHUB_POLL=0`.
- REVIEW-5 offen: [minor] eine Shell, die < 30 s vor dem Beenden gelöst wurde, endet erst beim nächsten Start auf demselben Datenordner. Ein Leerlauf-Timeout im Holder würde Shells über ein längeres Beenden töten (gegen AC-4); bewusst so.
- REVIEW-6 offen: [minor] Der Update-Lauf A→B misst gebündelt→Quelle desselben Commits; der echte Übergang vom alten Build verliert Shells und offene `claude attach`-Ansichten einmal. Hinweis an Hape: Shell-Arbeit vor dem ersten Update mit diesem Stand sichern.
- REVIEW-7 offen: [minor] Lücken in der Messung (Queue nach kill -9 und Threads inzwischen gemessen): omp nach dem Neustart nur PID/reattached, omp-Reboot-Resume und `claude attach`-Ansicht nur über Code-Pfad und Unit-Test.
- REVIEW-8 offen: [minor] `package.json` pinnt agents-ui auf den Head von agents-ui#29; vor dem Merge von #386 muss #29 gemergt und getaggt sein, dann den Pin auf den Tag umstellen.

## Review Phase 2, Runde 2/2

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
