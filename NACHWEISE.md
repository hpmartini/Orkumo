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
