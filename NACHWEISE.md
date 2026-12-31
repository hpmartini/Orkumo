# NACHWEISE – Orkumo: Links öffnen sich im System, die Ansicht springt nicht mehr

Vertrag: `~/MAGOS/system/runs/handoff/auftraege-3112/orkumo-ansicht.vertrag.md`
Orkumo: `/Users/hape/REPOS/wt/orkumo-ansicht`, Branch `fix/links-ins-system`, [PR 429](https://github.com/hpmartini/Orkumo/pull/429)
agents-ui: `/Users/hape/REPOS/wt/agents-ui-ansicht`, Branch `fix/links-und-scrollruhe`, [PR 58](https://github.com/hpmartini/agents-ui/pull/58)

| ID   | Befehl oder Artefakt                                                                                                                                                                                                                                  | Ergebnis                                                                                                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | `bash scripts/review/links-app.sh` (Aufruf unten), Protokoll [docs/nachweise/links-und-scrollruhe/links-app.log](docs/nachweise/links-und-scrollruhe/links-app.log), Bilder `app-*.png`; Tests je Fundort: agents-ui `src/test/linkGestures.test.tsx` | erfüllt: 51 von 51 in der gepackten App mit echten Klicks. Chat, Codeblock, Werkzeugausgabe, Terminal und Cockpit, je Cmd-Klick und Mittelklick. Tests auf altem Code 33 rot, 7 grün            |
| AC-2 | `npx vitest run test/fileOpenRoutes.test.js test/electronLinks.test.js`, Zeilen „meldet sich“ und „wird nur gezeigt“ in `links-app.log`                                                                                                               | erfüllt: Skripte, Apps, Binärdateien und alles außerhalb von Benutzer- und Temp-Ordner werden nur im Finder gezeigt. Fehlende Datei und gesperrtes Schema öffnen nichts und zeigen eine Meldung |
| AC-3 | Tabelle „Auslöser“ unten, volle Protokolle [vorher](docs/nachweise/links-und-scrollruhe/messung-vorher.md) und [nachher](docs/nachweise/links-und-scrollruhe/messung-nachher.md)                                                                      | erfüllt: Auslöser sind Verbindungsabriss, Serverneustart und Split. Neu gebaute Zeilen vorher 20 bis 40, nachher 0 (Split: 40, siehe Grenzen)                                                   |
| AC-4 | `bash scripts/review/ansicht.sh`; GIF [vorher](docs/nachweise/links-und-scrollruhe/verbindung-vorher.gif), [nachher](docs/nachweise/links-und-scrollruhe/verbindung-nachher.gif)                                                                      | erfüllt: 1.100 Einträge, 31 Fälle, Lage je gezeichnetem Bild. Vorher 25 bestanden, 6 gefallen; nachher 31 bestanden, 0 gefallen. Mit sechsfach gebremster CPU vorher 8 und 6, nachher 14 und 0  |
| AC-5 | dieselben Messungen, Fälle „oben“, „Bild lädt spät“, „Ältere Seite geladen“                                                                                                                                                                           | erfüllt: am Ende bleibt das Ende, oben bleibt die Lesezeile. Ältere Seite 40 auf 80 Zeilen, Lesezeile um höchstens 1 px verschoben                                                              |
| AC-6 | PR 429, PR 58; `npx vitest run`, `npx tsc --noEmit`, `npx eslint .`, `vite build`; `curl http://100.107.167.100:5921/agents`                                                                                                                          | erfüllt: beide PRs offen, Typen, Lint und Build sauber, Vorschau 200. Tests siehe unten                                                                                                         |

## Auslöser

Neu gebaute Zeilen und Weg der Scrollposition, jeweils „am Ende“ / „hochgescrollt“.

| Auslöser                             | Zeilen vorher | Zeilen nachher | Weg vorher (px)   | Weg nachher (px)                                                               |
| ------------------------------------ | ------------- | -------------- | ----------------- | ------------------------------------------------------------------------------ |
| Verbindung abgerissen                | 26 / 20       | 0 / 0          | 0 / 0             | 0 / 0                                                                          |
| dasselbe, Leitung mit 900 KB/s (GIF) | 38 / 38       | 0 / 0          | 125.094 / 65.850  | 0 / 0                                                                          |
| dasselbe, CPU sechsfach gebremst     | 20 / 20       | 0 / 0          | 66.262 / 54.262   | siehe [Protokoll](docs/nachweise/links-und-scrollruhe/messung-nachher-last.md) |
| Server neu gestartet                 | 20 / 20       | 0 / 0          | 86 / 0            | 0 / 0                                                                          |
| Split auf und zu                     | 40 / 40       | 40 / 40        | 301.080 / 295.080 | 40.576 / 36.486                                                                |

Kein Neuaufbau, vorher wie nachher: neue Nachricht, Status, Fokus, Fensterwechsel, Tab, Terminal, Modus Issues, Fenstergröße, Entwurf, Einstellung, Arbeitsordner.

Ursache: Jede neue Verbindung des Chatstroms leerte den Verlauf und spielte die letzten 20 Runden Ereignis für Ereignis neu ein. Die Ansicht folgte dabei dem Ende. Jetzt wird die Einspielung beiseite gefaltet und mit den vorhandenen Zeilen abgeglichen.

## Tests

- Orkumo: 2332 grün, 1 rot. Rot ist `test/ptyFds.test.js` „prune leaves a master open that changed …“. Der Test ist laut Vertrag auf main bekannt rot und betrifft das Aufräumen von Terminal-Handles, das hier niemand angefasst hat.
- agents-ui: 1387 grün, 1 rot im Gesamtlauf bei hoher Rechnerlast („says so when polls keep failing“), einzeln wiederholt grün (38 von 38).

## Grenzen

- Beim Split hängt der Bereich an anderer Stelle im Baum, seine Zeilen entstehen weiterhin neu. Der Weg in der Tabelle ist der Wechsel der Gesamthöhe bei halber Breite. Falsche Bilder: hochgescrollt vorher 70 von 80, nachher 0.
- Die Probe läuft mit einer Kopie der gepackten App. `open`, `code`, `osascript` und `shell.openExternal` sind durch Aufzeichner ersetzt, damit am Schreibtisch nichts aufgeht. Der letzte Schritt im echten macOS ist damit nicht ausgeführt. In der Kopie ist der Schalter für den Inspektor an, sonst kommt die Prüfung nicht an den Hauptprozess.
- Die Messung las anfangs einen Stand, den der Browser noch nicht gezeichnet hatte. Sie nimmt jetzt die Lage aus dem gezeichneten Bild (IntersectionObserver). Das Kriterium ist unverändert.
- Vorschau über Tailscale: Dateien öffnen und Terminals sind dort vom Server gesperrt (Zugriffsschutz). Am Mac selbst geht beides unter `http://127.0.0.1:5922/agents`.

## Aufrufe

```sh
cd /Users/hape/REPOS/wt/orkumo-ansicht
PW=<playwright-core> COCKPIT=/Users/hape/REPOS/apps/DevHub-pro/dist/cockpit OUT=/tmp/links bash scripts/review/links-app.sh
NODE_ENV=production bun run build && PW=<playwright-core> OUT=/tmp/ansicht LABEL=nachher bash scripts/review/ansicht.sh
CPU=6 …   # gebremst      SLOW=900 GIF="Verbindung abgerissen" ONLY=Verbindung …   # Filmbilder
```

---

# NACHWEISE – Orkumo: Layout auf kleinen Screens (ORK-LAYOUT)

Vertrag: `~/MAGOS/system/runs/handoff/orkumo-kleine-screens.vertrag.md` · Bericht: `~/MAGOS/system/runs/handoff/orkumo-kleine-screens.md`. Bilder und Skripte liegen lokal unter `/private/tmp/ork-layout/`, nicht im Repo: Cockpit-Bilder zeigen echte Daten, das Repo ist öffentlich. Server, Client und Chrome sind echt, die Agenten Stubs.

| ID   | Befehl / Artefakt                                                                                                                                    | Ergebnis                                                                                                                                                                                                                                |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | Bericht, Tabelle „AC-1 Ursachen“                                                                                                                     | erfüllt: je Punkt Datei:Zeile. Widerlegt: Statuszeile liegt in agents-ui, TOC-Breakpoint hängt an der Panelbreite                                                                                                                       |
| AC-2 | `node mess.cjs final2 1512:520,1512:1100`; `final2/1512-520.png`, `1512-1100.png`                                                                    | erfüllt: Statuszeile 1 Zeile, Chat-Eingabe 501 px (vorher 401), Cockpit auf Maximum 487 px (vorher 22)                                                                                                                                  |
| AC-3 | `node cockpit.cjs nachher`; `nachher/cockpit-360-auf.png`, `cockpit-520-auf.png`, `cockpit-720-zu.png`                                               | erfüllt: 66 Einträge auf 66 Zeilen bei 360, 520, 720, 860, 1080 px (vorher 66 auf 51 bei 520); Sidebar ab 700 px                                                                                                                        |
| AC-4 | `node cockpit.cjs nachher`; `nachher/cockpit-*-filter.png`, Konsolen-Ausgabe der Läufe                                                               | erfüllt: Überlauf 0 bei allen Breiten, Filterblock zu 79 px (vorher 231 bis 253), Konsole leer                                                                                                                                          |
| AC-5 | Bericht, Tabelle „AC-5 Funktionen“; `node menu.cjs`, `node fokus.cjs`; agents-ui-Tests                                                               | erfüllt: alle Zähler, Filter, Panels und Pane-Aktionen erreichbar; „just done“ steht schmal als eigene Zeile im Menü                                                                                                                    |
| AC-6 | `gh pr view --json statusCheckRollup` für hpmartini/agents-ui#56, hpmartini/DevHub-pro#43, hpmartini/Orkumo#425; `curl http://100.107.167.100:5897/` | erfüllt: alle drei PRs offen, CI grün auf `67b1cbb`, `b7daf15`, `31ae4aa2` (danach nur diese Datei geändert), Vorschau 200. agents-ui: PR-Lauf 88 war rot (1 wackelnder Test, siehe Grenzen), Wiederholung 89 auf demselben Commit grün |

## Tests

- agents-ui: 1305 grün. DevHub-pro: 291 grün, 10 übersprungen.
- Orkumo: 2306 grün, 4 rot (`boardWriteRoutes` ×2, `ptyFds`, `remoteSetting`). Dieselben 4 sind auf der Basis `bb181854` rot. Lint 0 Fehler, `tsc --noEmit` 0.

## Grenzen

- Fenster 1280: Chat-Eingabe 429 px (vorher 169), Cockpit ist dort am Minimum 360 px. Fenster 1728 mit Cockpit 520: 477 px, weil die Threads-Leiste aufklappt.
- Gemessen in Chrome, nicht in der gepackten App.
- Wackelnder Test in agents-ui, nicht aus diesem Branch, nicht behoben: `src/test/chatPaneQuestionTabs.test.tsx:276` liest „No answer · 4m“ ohne zu warten; `useMinutesSince` (`ChatThreads.tsx`) zeigt bis zum ersten Effekt 0. Aus dem Code abgeleitet, lokal nicht reproduziert (6/6 grün).
