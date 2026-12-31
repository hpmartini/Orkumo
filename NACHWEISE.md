# NACHWEISE – Orkumo: Links öffnen sich im System, die Ansicht springt nicht mehr

Vertrag: `~/MAGOS/system/runs/handoff/auftraege-3112/orkumo-ansicht.vertrag.md`
Orkumo: `/Users/hape/REPOS/wt/orkumo-ansicht`, Branch `fix/links-ins-system`, [PR 429](https://github.com/hpmartini/Orkumo/pull/429)
agents-ui: `/Users/hape/REPOS/wt/agents-ui-ansicht`, Branch `fix/links-und-scrollruhe`, [PR 58](https://github.com/hpmartini/agents-ui/pull/58)

| ID   | Befehl oder Artefakt                                                                                                                                                                                                                                                                                                                   | Ergebnis                                                                                                                                                                                                                                                                            |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | `bash scripts/review/links-app.sh` (Aufruf unten), Protokoll [links-app.txt](docs/nachweise/links-und-scrollruhe/links-app.txt), Bilder `app-*.png`; Tests je Fundort: agents-ui `src/test/linkGestures.test.tsx`                                                                                                                      | erfüllt: 56 von 56 in der gepackten App mit echten Klicks und aufgezeichneten Aufrufen. Chat, Codeblock, Werkzeugausgabe, Terminal und Cockpit, je Cmd-Klick und Mittelklick. Tests auf altem Code 33 rot, 7 grün                                                                   |
| AC-2 | `npx vitest run test/fileOpenRoutes.test.js test/electronLinks.test.js`, Zeilen „meldet sich“ und „wird nur gezeigt“ in `links-app.txt`                                                                                                                                                                                                | erfüllt: Skripte, Apps, Binärdateien, HTML und alles außerhalb von Benutzer- und Temp-Ordner werden nur im Finder gezeigt. Fehlende Datei und gesperrtes Schema öffnen nichts und zeigen eine Meldung                                                                               |
| AC-3 | Tabelle „Auslöser“ unten, Protokolle [vorher](docs/nachweise/links-und-scrollruhe/messung-vorher.md) und [nachher](docs/nachweise/links-und-scrollruhe/messung-nachher.md)                                                                                                                                                             | erfüllt: Auslöser sind Verbindungsabriss, Serverneustart, Split und zeitweise der Wechsel des Arbeitsordners. Neu gebaute Zeilen vorher 20 bis 44, nachher 0 (Split: 44, siehe Grenzen)                                                                                             |
| AC-4 | `bash scripts/review/ansicht.sh`; Lage je Bild [vorher](docs/nachweise/links-und-scrollruhe/messung-vorher.csv) und [nachher](docs/nachweise/links-und-scrollruhe/messung-nachher.csv); GIF [vorher](docs/nachweise/links-und-scrollruhe/verbindung-vorher.gif), [nachher](docs/nachweise/links-und-scrollruhe/verbindung-nachher.gif) | erfüllt: 1.100 Einträge in der Ansicht, jeder einzeln auf Neuaufbau geprüft, 33 Fälle. Vorher 26 bestanden, 7 gefallen; nachher 33 bestanden, 0 gefallen. Mit sechsfach gebremster CPU vorher 10 und 6, nachher 16 und 0. In jedem gewerteten Bild ist die Lage gezeichnet gemessen |
| AC-5 | dieselben Messungen, Fälle „oben“, „Bild lädt spät“, „Ältere Seite geladen“; agents-ui `src/test/followLogRestore.test.tsx`                                                                                                                                                                                                            | erfüllt: am Ende bleibt das Ende, oben bleibt die Lesezeile. Ältere Seite 44 auf 80 Zeilen, Lesezeile um höchstens 1 px verschoben                                                                                                                                                  |
| AC-6 | PR 429, PR 58; `npx vitest run`, `npx tsc --noEmit`, `npx eslint .`, `vite build`; `curl http://100.107.167.100:5921/agents`; CI: `gh pr checks 429 --repo hpmartini/Orkumo`, `gh pr checks 58 --repo hpmartini/agents-ui`                                                                                                             | erfüllt: beide PRs offen, Typen, Lint und Build sauber, agents-ui 1408 von 1408 Tests grün, Orkumo im Gesamtlauf der bekannte `ptyFds`-Test und einmal `workflowRoutes` rot (siehe Tests), Vorschau 200                                                                             |

## Auslöser

Jeweils „am Ende“ / „hochgescrollt“. Eine Zeile ist eine Frage oder eine ganze Antwort, ein Eintrag ein Absatz darin.

| Auslöser                             | Neue Zeilen vorher | nachher | Neue Einträge vorher | nachher       | Scrollweg vorher (px) | nachher         |
| ------------------------------------ | ------------------ | ------- | -------------------- | ------------- | --------------------- | --------------- |
| Verbindung abgerissen                | 20 / 20            | 0 / 0   | 440 / 440            | 0 / 0         | 54.250 / 19.925       | 0 / 0           |
| dasselbe, Leitung mit 900 KB/s (GIF) | 38 / 38            | 0 / 0   | –                    | 0 / 0         | 125.094 / 65.850      | 0 / 0           |
| dasselbe, CPU sechsfach gebremst     | 20 / 20            | 0 / 0   | 440 / 440            | 0 / 0         | 29 / 42.250           | 29 / 0          |
| Server neu gestartet                 | 28 / 20            | 0 / 0   | 708 / 440            | 0 / 0         | 21.608 / 19.925       | 0 / 0           |
| Arbeitsordner gewechselt             | 0 / 20             | 0 / 0   | 0 / 440              | 0 / 0         | 0 / 0                 | 0 / 0           |
| Split auf und zu                     | 44 / 40            | 44 / 44 | 1.100 / 990          | 1.100 / 1.100 | 279.393 / 266.952     | 40.486 / 36.694 |

Kein Neuaufbau, vorher wie nachher: neue Runde, neue Nachricht, Status, Fokus, Fensterwechsel, Tab, Terminal, Modus Issues, Fenstergröße, Entwurf, Einstellung.

Ursache: Jede neue Verbindung des Chatstroms leerte den Verlauf und spielte die letzten 20 Runden Ereignis für Ereignis neu ein. Die Ansicht folgte dabei dem Ende. Jetzt wird die Einspielung beiseite gefaltet und mit den vorhandenen Zeilen abgeglichen.

## Tests

- agents-ui: 1408 von 1408 grün.
- Orkumo: 2329 grün, 1 rot, 6 übersprungen. `test/workflowRoutes.test.js` startete im Gesamtlauf seinen Testserver nicht rechtzeitig („did not come up“), allein laufen 9 von 9 grün. Rot ist `test/ptyFds.test.js` „prune leaves a master open that changed …“. Der Test ist laut Vertrag auf main bekannt rot und betrifft das Aufräumen von Terminal-Handles. Diese Änderung fasst den Code dort nicht an.

## Grenzen

- Beim Split hängt der Bereich an anderer Stelle im Baum, seine Zeilen entstehen weiterhin neu. Sichtbar bleibt die Stelle stehen: falsche Bilder hochgescrollt vorher 80 von 88, nachher 0 von 104. Der Scrollweg in der Tabelle ist der Wechsel der Gesamthöhe bei halber Breite.
- Die Probe läuft mit einer Kopie der gepackten App. `open`, `code`, `osascript` und `shell.openExternal` sind durch Aufzeichner ersetzt, damit am Schreibtisch nichts aufgeht. Der letzte Schritt im echten macOS ist damit nicht ausgeführt. In der Kopie ist der Schalter für den Inspektor an, sonst kommt die Prüfung nicht an den Hauptprozess.
- Die Frage nach dem Standardprogramm lief einmal echt gegen macOS (nur lesend). Dabei fiel auf, dass `.ts` auf diesem Mac zu VLC gehört. TypeScript geht deshalb an VS Code, wenn das Standardprogramm ein Videoprogramm ist. Ein selbst gewählter Editor wie Xcode gilt.
- Die Messung las anfangs teils einen Stand, den der Browser noch nicht gezeichnet hatte. Sie nimmt die Lage jetzt aus dem gezeichneten Bild (IntersectionObserver). Das Kriterium ist unverändert, und an der alten Fassung schlägt sie weiter an. Ein Bild ohne gezeichneten Messwert lässt den Fall durchfallen (Spalte `ohneMessung`, nachher überall 0). Die Spalte `verdeckt` zählt Bilder, in denen die Liste noch ausgeblendet war: je 1 bei der Rückkehr aus dem Modus Issues.
- Vorschau über Tailscale: Dateien öffnen und Terminals sind dort vom Server gesperrt (Zugriffsschutz), und der Entwicklungsserver lädt die Seite nach einem Abriss selbst neu. Beurteilen am Mac unter `http://127.0.0.1:5922/agents`.

## Review

Runde 1 (Codex, `mw delegate codex`): 1 blocker, 10 major, 2 minor. [Bericht](docs/nachweise/links-und-scrollruhe/review-1.md). Behoben und mit Tests belegt, bis auf:

- REVIEW-1 offen: [major] Cmd+Umschalt auf ein Skript öffnet es in VS Code. So gewollt und auf main getestet: VS Code zeigt den Text, startet aber nichts.
- REVIEW-2 offen: [major] In der Web-IDE folgt der Mittelklick der Einstellung für Cmd-Klick. Chromium meldet beide Gesten gleich. Ab Werk führen beide ins System, der Unterschied zeigt sich nur bei getrennter Einstellung.
- REVIEW-3 offen: [major] Split baut die Zeilen neu, siehe Grenzen. Der Split gehört nicht zu den Fällen in AC-4.

Runde 2 (Codex): 0 blocker, 6 major, 1 minor. [Bericht](docs/nachweise/links-und-scrollruhe/review-2.md). Das Urteil des Reviewers (`mw urteil`) gilt dem Stand vor den Korrekturen: AC-3 erfüllt, AC-1 und AC-2 nicht erfüllt, AC-4 bis AC-6 nicht prüfbar. Die Korrekturen danach hat niemand Unabhängiges geprüft:

- REVIEW-4 behoben ohne Review (Runde-2-Grenze): [major] relative Ordner mit Leerzeichen. `linkGestures.test.tsx` „a relative folder with spaces“, vorher rot. Dabei auch die Reihenfolge der Lesarten berichtigt.
- REVIEW-5 behoben ohne Review (Runde-2-Grenze): [major] gesperrte Schemata ohne `//` (`data:`, `javascript:` und weitere) melden sich. `linkGestures.test.tsx` „a blocked scheme without slashes“, vorher rot.
- REVIEW-6 behoben ohne Review (Runde-2-Grenze): [major] ein gewählter Editor für `.ts` gilt. `fileOpenRoutes.test.js` „TypeScript goes to the editor“, vorher rot.
- REVIEW-7 behoben ohne Review (Runde-2-Grenze): [major] Nachladen nach Sitzungswechsel. `chatReplay.test.tsx` „a pending page of the old session“, vorher rot. Dabei auch verhindert, dass der Seitenzeiger der alten Sitzung in der neuen benutzt wird.
- REVIEW-8 behoben ohne Review (Runde-2-Grenze): [major] Messung ohne gezeichneten Wert. Neu gemessen, `ohneMessung` 0 in allen 49 Fällen.
- REVIEW-9 behoben ohne Review (Runde-2-Grenze): [minor] falsche Zahl 12 und 4, richtig 10 und 6.
- REVIEW-10 offen: [major] Fehlen nach einem Abriss mehr als 20 Runden und scheitert der Abruf der Zwischenseiten viermal in 6 Sekunden, wird der Verlauf ersetzt. Die Alternativen sind schlechter: ein Chat, der stehen bleibt, oder eine stille Lücke darin.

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
