# Nachweise: Composer – Codeblöcke im Eingabefeld

Vertrag: `~/MAGOS/briefings/2026-12-10-orkumo-composer-codebloecke.md` · Bericht: `~/MAGOS/system/runs/handoff/orkumo-composer-codebloecke.md` · Stand 2026-12-10 (Lauf 2)
agents-ui Branch `feat/composer-codebloecke` (Kopf 884fd35, PR hpmartini/agents-ui#39), Orkumo Branch `feat/composer-codebloecke` (Pin auf 884fd35, PR hpmartini/Orkumo#401).
e2e: `PW=<playwright> E2E=scripts/review/composer-codebloecke-e2e.cjs OUT=docs/nachweise/composer-codebloecke bash scripts/review/scroll-stick.sh` (isolierte Instanz, echte Zwischenablage, Pane-Socket).

## Ansatzentscheidung (Vertrag Depth a)

Monospace im Overlay über dem Textarea gemessen: max. **64,3 px** Caret-Versatz (`scripts/review/composer-codebloecke-probe.cjs`). Ein Textarea hat eine Schrift; Monospace ohne Versatz geht nur mit eigenem Editor (CM6), der 13 agents-ui-Testdateien und ~12 e2e-Skripte (Textarea-API) umbaut. Umgesetzt: Codeblock als Fläche über volle Breite (aus dem Layout gemessen, breitenneutral), Fences gedimmt, Sprache getönt; Schrift bleibt die Feldschrift. ENTSCHEIDUNG an Auftraggeber (#122): CM6-Folgeauftrag empfohlen.

| ID   | Befehl / Artefakt                                                                                                                                                                                                                                                                              | Ergebnis                                                                                                                                                                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | e2e `docs/nachweise/composer-codebloecke/e2e-nachher.txt`; `codeblock-vorher-paste.png` → `ac1-pasted.png`, `ac1-typed.png`                                                                                                                                                                    | Fläche (1 je Block, 99 % Breite, 4 Zeilen), Fences Deckkraft 0,5, Sprache getönt (≠ Textfarbe geprüft), eingefügt + getippt: PASS. **AC-1 blockiert: wartet auf Hape** (Monospace-Teil: 64,3 px Versatz gemessen; Entscheidung #122)         |
| AC-2 | e2e, 5 Texte per Strg/Cmd+V eingefügt, Frames am Pane-Socket                                                                                                                                                                                                                                   | bytegleich 5/5 (``` und ~~~, Sprache, Tabs, 3 Leerzeilen, offene Fence). Bekannt, unverändert seit #35: Senderoute trimmt Nachrichtenenden (`agents-ui src/utils/composer.ts`)                                                               |
| AC-3 | e2e (Pixelvergleich Layer vs. Feld, Klick, Pfeile, Shift+Pfeil)                                                                                                                                                                                                                                | 0 px Differenz bei umbrochener Zeile + Tab, gescrollt, zwei Blöcken; Glyphen max. 0,02 px verschoben; Klick 4/4 exakt; Auswahl und Pfeil-runter korrekt                                                                                      |
| AC-4 | `bun run test` (agents-ui) 1182/1182, `bun run typecheck` grün; e2e `ac4-composer-wysiwyg-e2e.txt` 34 PASS, `ac4-composer-wysiwyg-states-e2e.txt` 4, `ac4-caret-scroll-e2e.txt` 7, `ac4-home-history-e2e.txt` 10, `ac4-composer-e2e.txt` 7 (gegen `scripts/review/composer-harness/` per Vite) | grün. Check „code block rendered“ liest jetzt die Fläche statt Span-Hintergrund                                                                                                                                                              |
| AC-5 | e2e; `ac5-open-fence.png`, `ac5-two-blocks.png`; Unit-Test `composerMarkdown.test.tsx` (offene Fence bis Ende, mehrere Blöcke, Sprache)                                                                                                                                                        | PASS                                                                                                                                                                                                                                         |
| AC-6 | `e2e-vorher-ac6.txt` (v0.4.74) vs. `e2e-nachher.txt`                                                                                                                                                                                                                                           | 2.002 Zeilen/98.679 Zeichen einfügen bis gestylt: kalt (1. Einfügen) vorher 341 ms, nachher 412 ms; warm Median vorher 124 ms, nachher 128 ms; Taste→Frame Median 59 → 68 ms; Fläche bleibt beim Tippen stehen. Einzelläufe, Rauschen ±30 ms |
| AC-7 | PRs agents-ui#39, Orkumo#401 (`## Screenshots`, `## Nachweise`, „Was Hape sieht“); `npx eslint scripts/review/` grün; `gh pr checks 401 --repo hpmartini/Orkumo`                                                                                                                               | siehe Abschnitt CI unten                                                                                                                                                                                                                     |
| AC-8 | Review-Runde 1/2: https://github.com/hpmartini/Orkumo/pull/401#issuecomment-7583822900 (0 blocker, 4 major)                                                                                                                                                                                    | Majors behoben bzw. blockiert, siehe unten; Runde 2 siehe unten                                                                                                                                                                              |

## Review-Runde 1: Umgang mit den Funden

- major CI-Lint rot: behoben (`getComputedStyle` als global, `performance` entfernt), `npx eslint scripts/review/` grün.
- major AC-1 Monospace: AC-1 blockiert: wartet auf Hape (#122).
- major `composer-e2e.cjs` nicht gegen Harness: gelaufen, 7/7 PASS (`ac4-composer-e2e.txt`).
- major `impeccable` nicht gelaufen: Skill `impeccable:impeccable` (polish) gelaufen; Detector `impeccable detect` auf `MarkdownMirror.tsx`: 0 Funde; Ergebnis: Fläche 2 px über Fence-Zeilen hinaus (Fences kleben nicht mehr am Rand), Stil wie Verlauf-CodeBlock.
- minor behoben: ein Layout-Durchlauf für alle Blöcke statt je Block; vertikales Polster; Sprach-Tönung gegen Textfarbe geprüft; wirkungsloses Warten entfernt; kalter AC-6-Wert ausgewiesen.
- minor offen (Übergabepunkt): Pin auf Commit statt Tag – Tag entsteht beim Merge auf Hapes Wort (Reihenfolge agents-ui → Tag → Pin → CI → Merge). Trim der Senderoute: Vorbestand, Entscheidung bei Hape.

## CI

Orkumo#401: Woodpecker #562 `ci` pass (Kopf 4d87efe; Lint, Typecheck, Tests). agents-ui#39: keine CI konfiguriert; lokal `bun run typecheck` grün, `bun run test` 1182/1182.

Übergabepunkt Merge: PR offen, Wort angefragt.

## Review-Runde 2/2

https://github.com/hpmartini/Orkumo/pull/401#issuecomment-7584126006: 0 blocker, 0 neue major; Runde-1-Majors Lint, Harness-e2e behoben bestätigt (Pipeline 563 grün).

- REVIEW-1 offen: [major] AC-1 Monospace fehlt (Feldschrift im Layer) – AC-1 blockiert: wartet auf Hape (#122).
- REVIEW-2 behoben ohne Review (Runde-2-Grenze): [minor] impeccable-Lauf ohne Artefakt → `docs/nachweise/composer-codebloecke/impeccable-detect.txt` (Detector-Ausgabe `[]` auf agents-ui 884fd35).
- REVIEW-3 offen: [minor] Pin auf Commit statt Tag – Übergabepunkt Merge (agents-ui → Tag → Pin → CI → Merge auf Hapes Wort).
- REVIEW-4 offen: [minor] Senderoute trimmt Nachrichtenenden (Vorbestand seit #35) – Entscheidung bei Hape.
- AC-8: erfüllt (kein offener Blocker; PR-Kommentare R1 + R2).

## Stand Lauf-Ende (Lauf 2)

- Erledigt: AC-3, AC-4, AC-5, AC-6, AC-7 (CI #562 grün, PRs mit Pflichtabschnitten), AC-8 (R2 ohne Blocker); AC-1 Fläche/Fences/Sprache; AC-2 bytegleich für Text ohne Leer-/Umbruchzeichen an den Enden (5/5).
- AC-1 blockiert: wartet auf Hape (Monospace; ENTSCHEIDUNG #122 vom 10.12., vor Ende von Lauf 1 gestellt)
- AC-2 blockiert: wartet auf Hape (führende/abschließende Leerzeichen und Umbrüche: Senderoute `agents-ui src/utils/composer.ts` trimmt seit #35; behalten oder bytegleich senden, ENTSCHEIDUNG angefragt)
- Übergabepunkt Merge: PR offen, Wort angefragt.
