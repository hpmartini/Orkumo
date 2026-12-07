# Spec: Session-Host – Agent-Sessions überleben Beenden, Update, Absturz und Reboot

Stand 2026-12-07 · Branch `feat/session-host` · Phase 1 (Ist-Aufnahme + Optionen), Phase 2: Option A umgesetzt (§5).

## 1. Ist-Aufnahme (AC-1)

Messlauf: [`session-host-ac1-messlauf.md`](session-host-ac1-messlauf.md), Skript `scripts/review/session-host-ac1.mjs` (eigener Dev-Server, eigenes Datenverzeichnis, je Pane-Art eine Test-Session, Sockets bleiben beim Signal offen). Je Szenario: Prozessbaum (`ps -o pid,ppid,pgid,stat,rss`), `lsof /dev/ptmx` je Prozess, danach Neustart und Wiederöffnen der Panes mit derselben Pane-ID.

| Session-Art                                      | Wo läuft der PTY-Master                                                   | Server beendet (SIGTERM)                            | Absturz (SIGKILL)         | Update A→B                                                                        | Reboot                                                                     |
| ------------------------------------------------ | ------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Claude-Code-Pane (`agent-<pane>-…`, `claude`)    | Holder (`ptyHolder.js`), eigene Session (`Ss`), ppid → 1                  | **überlebt**, Reattach gleiche PID                  | **überlebt**, gleiche PID | überlebt (rc86-Lauf: 16/16 Panes gleiche paneId + PID; nur Agent-Panes, Electron) | stirbt; Fortsetzen nur, wenn die UI mit `--resume` neu startet (ungeprüft) |
| omp-Pane (`omp`, auch pi/opencode/codex)         | Holder                                                                    | **überlebt**, gleiche PID                           | **überlebt**              | wie oben                                                                          | stirbt; `omp -r <id>` möglich (ungeprüft)                                  |
| Terminal-Pane (Shell, `shell-<ts>-<rand>`)       | **Server** (`createPtySession`)                                           | **stirbt** (Server-Ende), neue Shell beim Öffnen    | **stirbt**                | **stirbt**                                                                        | stirbt, nichts fortsetzbar                                                 |
| Hintergrund-Job-Ansicht (`claude attach <id>`)   | **Server**                                                                | Ansicht stirbt, Job lebt (Claude-Daemon)            | wie links                 | wie links                                                                         | Job: nicht gemessen                                                        |
| Zustellung an Hintergrund-Job (`replyViaAttach`) | **Server**, kurzlebig (≤ 25 s je Nachricht)                               | laufende Zustellung bricht ab                       | wie links                 | wie links                                                                         | –                                                                          |
| Claude-Hintergrund-Jobs selbst                   | Claude-eigener Daemon (`claude daemon`, ppid 1, je Job ein `bg-pty-host`) | unberührt                                           | unberührt                 | unberührt                                                                         | nicht gemessen                                                             |
| Zustell-Queue                                    | `<data>/delivery-queue.json` (atomar)                                     | bleibt, `deliveryQueue.start()` nach Holder-Restore | bleibt                    | bleibt                                                                            | bleibt (Datei)                                                             |
| Rail / Threads / IDs                             | Renderer-localStorage + `<data>/orchestrator*` JSON                       | bleibt                                              | bleibt                    | bleibt                                                                            | bleibt (Dateien); Panes zeigen danach tote Sessions                        |

Rohzahlen (Messlauf): Server hält je offene Shell 1 ptmx; jeder Holder genau 1 ptmx; Holder-RSS ≈ 46 MB (Node), 20 Sessions ≈ 0,9 GB nur für Holder. Live-Zählung (nur lesend, rc.92, nach Reboot): 0 Holder, 2 ptmx im Server = 2 `claude attach`-Ansichten, 16 Claude-Hintergrund-Jobs im Claude-Daemon.

Annahmen aus dem Vertrag, geprüft:

- (a) „Holder überleben schon Updates“: **nur Agent-Panes**. Shells, Job-Ansichten und Zustellungen hängen am Server.
- (b) „launchd nötig“: **nein für Beenden/Update/Absturz**. Holder sind Session-Leader (`setsid` via `detached: true`), werden nach Server-Tod von launchd (pid 1) geerbt und überleben `kill -9`. launchd brächte nur Start nach Login/Reboot, und den kann der Server beim Start selbst leisten.
- (c) „Claude-Hintergrundjobs brauchen keinen Host“: **stimmt**. Der Claude-Daemon hostet sie mit eigenem PTY-Host; Orkumo braucht nur die Ansicht, die nach Neustart neu attached.
- Server-Ende mit offenen Panes dauert 10,7 s (gemessen: `cleanup()` wartet auf offene WebSockets bis zum 10-s-Zwangsende). Electron schickt beim Quit SIGTERM und nach 5 s SIGKILL (`electron/main.js` `stopBackendServer`): ein Quit mit offenen Panes endet heute praktisch immer als `kill -9` des Servers. Holder überstehen das (SIGKILL-Szenario); Shells sterben so oder so.
- Nicht in Dev gemessen: Electron-Quit selbst (Fork des Servers); belegt nur durch den rc86-Lauf.
- Ausgangsbrief (Leck #381, Server-ptmx): bestätigt; heute bleiben als Server-PTYs Shells, `claude attach`, `replyViaAttach`.

Lücken für das Ziel: (1) Shells sterben und haben keine stabile ID (`buildShellUrl` in `services/agentsTransport.ts` erzeugt je Verbindung eine neue; der Aufruf `transport.pty.shell({cwd, cols, rows})` in `@hpmartini/agents-ui` `AgentTerminal.tsx` übergibt keine Pane-ID, deshalb braucht eine stabile Shell-ID eine Änderung in beiden Repos); (2) Server hält PTY-Master (Shell, attach, Zustellung) → AC-7 rot; (3) Reboot: kein Verzeichnis, welche Session in welcher Pane mit welcher Resume-ID lief.

## 2. Optionen (AC-2)

Aufwand in Tokens (Hape-Regel). Messbasis = Phase 1 dieses Workers (eigenes Transkript, Opus): 87 Requests, 49 k Output-Tokens, 163 k neu geschriebener Kontext (Cache-Write), 9,9 M Cache-Read, Kontext am Ende 171 k. Phase 1 umfasste ≈ 12 gelesene Dateien, 1 Messskript mit 3 Läufen, 1 Spec. Die Optionen sind als Vielfaches davon geschätzt (Arbeitspakete in der Zeile); Cache-Read wächst mit der Kontextgröße, deshalb Resets eingerechnet. Schätzung, nicht gemessen.

Vorbilder (aus Architekturwissen, Quellen nicht neu gelesen; tmux-Control-Mode hier geprüft): dtach/abduco = ein kleiner Prozess je Session, Unix-Socket, Client attach/detach – genau das Modell von `ptyHolder.js`. tmux = ein Server je Socket für alle Sessions; Client/Server-Protokoll versioniert, neuer Client vs. alter Server = „protocol version mismatch“, Sessions sterben bei Reboot (Resurrect = Plugin, startet Befehle neu). VS Code PTY-Host = ein Kindprozess für alle Terminals, überlebt Fenster-Reload, nicht App-Quit; „Revive“ nach Neustart = neue Shell + gespeicherter Scrollback. Zellij = Server je Session, Resurrection nach Reboot aus serialisiertem Layout + Befehl.

### Option A – Holder für alle Session-Arten (Empfehlung)

Jede PTY läuft in einem eigenen Holder; der Server hält keine.

- Shell-Panes: stabile Pane-ID (`agent-<pane>-…`-Schema für Shells), `detachOnClose`, explizites Kill beim Schließen der Pane (sonst Leck gegen #381-Prune). Änderung in `@hpmartini/agents-ui` (Release + Bump) und `server/index.js`.
- `claude attach` und `replyViaAttach`: über `spawnHeldPty` statt `spawnPty` (Ansicht bleibt bei Server-Neustart sogar live); attach-Holder wie Shells beim Schließen der Pane explizit beenden.
- Reboot: Holder schreibt beim Start ein Manifest `<data>/pty/<name>.json` (paneId, Harness, Session-ID, cwd, Args, Scrollback-Snapshot periodisch). Server findet beim Start Manifeste ohne lebenden Socket → Pane startet mit Resume-Args (`claude --resume <id>`, `omp -r <id>`); Shell: neue Shell im selben cwd + alter Scrollback ausgegraut.
- Protokoll: `hello.v` einfrieren, nur additiv erweitern; Build B muss Holder aus Build A attachen (Testfall).

| Kriterium                         |                                                                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bleibt bei Beenden/Update/Absturz | alles live: IDs, Rail, Threads, Scrollback (512 KB Backlog), Queue                                                                                                                                                                                     |
| Absturz eines Holders             | trifft nur seine Session                                                                                                                                                                                                                               |
| Reboot                            | fortsetzbar über Manifest + Resume-ID; Shell = neue Shell + alter Scrollback                                                                                                                                                                           |
| Aufwand                           | ≈ 3,5× Phase 1: ≈ 300 Requests, ≈ 170 k Output, ≈ 0,6 M neu geschriebener Kontext, ≈ 35 M Cache-Read; 1–2 Kontext-Resets (Shell-Panes inkl. agents-ui-Release ≈ 1×, attach/Zustellung ≈ 0,5×, Reboot-Manifest ≈ 1×, Prüfskripte AC-4..7 + Review ≈ 1×) |
| Risiko                            | niedrig: Mechanik seit #381/rc86 im Betrieb. Speicher: ≈ 46 MB je Holder (20 Sessions ≈ 0,9 GB); später Holder ohne Node (C, wie dtach) möglich                                                                                                        |
| Migration                         | keine: laufende Holder bleiben kompatibel; Shells ab Update gehalten                                                                                                                                                                                   |
| Testplan                          | Prüfskript AC-4 (SIGTERM), AC-5 (Build A→B + SIGKILL), AC-6 (alle Prozesse beenden, Server neu, Resume gleicher ID), AC-7 (`lsof` Server-ptmx = 0, auch während Zustellung), 20 Sessions über 3 Arten                                                  |

### Option B – tmux

Jede Session ist ein Fenster auf einem eigenen tmux-Socket (`tmux -L orkumo`); der Server spricht Control-Mode (`tmux -C`, über Pipes, kein PTY im Server). Geprüft hier: tmux 3.8 ist per Homebrew installiert (nicht Teil von Orkumo); `tmux -L <eigener-socket> -C new-session` läuft ohne tty über Pipes (`%begin/%end/%sessions-changed/%exit`).

| Kriterium |                                                                                                                                                                                                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bleibt    | live bei Beenden/Update/Absturz von Orkumo; Scrollback in tmux; IDs, Rail, Threads, Queue wie §1 (Dateien)                                                                                                                                          |
| Absturz   | tmux-Server-Absturz beendet **alle** Sessions                                                                                                                                                                                                       |
| Update    | tmux-Update (brew) bei laufendem Server: alter Server/neuer Client können am Protokoll scheitern („protocol version mismatch“; aus Erfahrung, hier nicht reproduziert) → Sessions unerreichbar bis Neustart des tmux-Servers (= alles weg)          |
| Reboot    | stirbt; Fortsetzen wie A (Manifest + Resume) nötig                                                                                                                                                                                                  |
| Aufwand   | ≈ 6× Phase 1: ≈ 520 Requests, ≈ 290 k Output, ≈ 1 M neu, ≈ 60 M Cache-Read; 3 Kontext-Resets (Control-Mode-Parser, xterm.js-Abgleich Resize/Alternate-Screen, Präfix/Maus-Kollisionen mit claude/omp, tmux bündeln oder voraussetzen, Reboot wie A) |
| Risiko    | hoch: externe Abhängigkeit (nicht in Orkumo gebündelt), Rendering-Unterschiede bei TUIs, Single Point of Failure                                                                                                                                    |
| Migration | alle laufenden Holder-Sessions bis zum Ende weiter über Holder bedienen (zwei Pfade parallel)                                                                                                                                                       |
| Testplan  | wie A + tmux-Versionswechsel                                                                                                                                                                                                                        |

Kein Beleg, dass tmux besser ist als eigene Holder → nach Guardrail nicht wählbar ohne Hapes ausdrückliches Wort.

### Option C – eigener launchd-PTY-Daemon

Ein Daemon (LaunchAgent, `KeepAlive`) hält alle PTYs; der Server ist Client.

| Kriterium |                                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bleibt    | live bei Beenden/Update/Absturz des Servers; IDs, Rail, Threads, Scrollback, Queue wie A                                                                                                         |
| Absturz   | Daemon-Absturz beendet **alle** Sessions (launchd startet nur den Daemon neu, nicht die PTYs)                                                                                                    |
| Update    | Daemon-Update beendet alle Sessions, außer Master-FD-Übergabe an den neuen Daemon (SCM_RIGHTS, in Node nur per natives Modul)                                                                    |
| Reboot    | stirbt; Daemon startet bei Login und kann Sessions per Resume-ID fortsetzen (wie A, nicht live)                                                                                                  |
| Aufwand   | ≈ 8× Phase 1: ≈ 700 Requests, ≈ 390 k Output, ≈ 1,3 M neu, ≈ 80 M Cache-Read; 4 Kontext-Resets (Daemon, Plist-Installation im Updater, FD-Übergabe per nativem Modul, Signierung/TCC, Migration) |
| Risiko    | hoch: Single Point of Failure, launchd-Installation im Updater, TCC-Grants an neuem Binary                                                                                                       |
| Migration | laufende Holder parallel weiterbedienen                                                                                                                                                          |
| Speicher  | ein Prozess (Schätzung ≈ 50 MB für alle, nicht gemessen)                                                                                                                                         |
| Testplan  | wie A + Daemon-Update mit FD-Übergabe                                                                                                                                                            |

## 3. Empfehlung

**Option A.** Sie schließt die gemessenen Lücken (Shells, attach, Zustellung, Reboot-Verzeichnis) mit der Mechanik, die heute schon Agent-Panes über Beenden, `kill -9` und Update trägt. Jede Session hat ihren eigenen Prozess: ein Absturz oder Update trifft nie alle. launchd und tmux lösen kein gemessenes Problem, bringen aber einen Single Point of Failure. Kleinster Aufwand (≈ 3,5× Phase 1 statt 6× bzw. 8×). Preis: Speicher je Holder (≈ 46 MB); wenn das bei 20+ Sessions stört, ist ein nativer Holder (dtach-artig) ein späterer, abgegrenzter Schritt.

## 4. Offene Entscheidungen für Hape

1. Option A / B / C (Empfehlung A).
2. Reboot-Fortsetzen einer Shell = neue Shell im selben Ordner + alter Scrollback (Annahme; ein laufendes Programm in der Shell ist nach Reboot weg).
3. Speicher ≈ 46 MB je Holder akzeptiert, nativer Holder nur bei Bedarf.

## 5. Umsetzung (Phase 2, Option A, Hape 07.12.)

- **Jede PTY im Holder.** `ptyHolder.js` meldet eine Art (`kind`): `agent` (Agent-Pane: Socket zu = nur lösen), `terminal` (Shell, `claude attach`-Ansicht: `openTerminalPty`), `delivery` (`replyViaAttach`). Alte v1-Holder ohne `kind` gelten als `agent`. Der Server öffnet keinen PTY-Master mehr (`createPtySession` entfällt).
- **Shell schließen vs. App beenden.** Der Server sieht beides als geschlossenen Socket. Ein Terminal ohne erneuten Socket endet nach 30 s; nach einem Server-Neustart haben wiederhergestellte Terminals 2 min. Shell-Panes tragen eine nie wiederverwendete ID (`shell:<Zeitstempel base36>:<cwd>`, agents-ui) und verbinden sich nach Socket-Abbruch selbst neu (1/3/8/18/48 s), wie Agent-Panes.
- **Zustellungen.** `delivery`-Holder werden beim Wiederherstellen beendet; die Queue (`delivery-queue.json`) stellt neu zu.
- **Reboot.** `<data>/pane-sessions.json` hält je laufender Agent-Pane Harness, Session-ID (aktuelle, auch nach `/clear`), cwd, Zeilen-ID, geschrieben aus dem Listing. Eine erfasste Pane ohne PTY erscheint als Zeile mit `--resume <id>` (claude) bzw. `-r <id>` (omp); die Seite öffnet sie wie jede Stellvertreter-Pane. Austrag: Exit-Code 0, Stop/Entfernen, `killPanePtys`. SIGTERM beim Herunterfahren beendet claude und omp mit 143 (gemessen) und bleibt damit erfasst.
- **Grenzen.** Shells kommen nach einem Reboot neu im selben Ordner (Hape ok). Der erste Update vom alten Build verliert Shells einmal (der alte Server hält ihren Master). omp ohne Prompt hat keine Session, nach Reboot also nichts fortzusetzen.
- Nachweise: [NACHWEISE.md](../../NACHWEISE.md), Messläufe [session-host-phase2-messlauf.md](session-host-phase2-messlauf.md).
