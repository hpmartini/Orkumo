# Nachweise: Composer – Codeblöcke im Eingabefeld

Vertrag: `~/MAGOS/briefings/2026-12-10-orkumo-composer-codebloecke.md` · Bericht: `~/MAGOS/system/runs/handoff/orkumo-composer-codebloecke.md` · Stand 2026-12-10
agents-ui Branch `feat/composer-codebloecke` (Kopf a1a5d7a), Orkumo Branch `feat/composer-codebloecke` (Pin auf a1a5d7a).
e2e: `PW=<playwright> E2E=scripts/review/composer-codebloecke-e2e.cjs OUT=docs/nachweise/composer-codebloecke bash scripts/review/scroll-stick.sh` (isolierte Instanz, echte Zwischenablage, Pane-Socket).

## Ansatzentscheidung (Vertrag Depth a)

Monospace im Overlay über dem Textarea gemessen: max. **64,3 px** Caret-Versatz (`scripts/review/composer-codebloecke-probe.cjs`). Ein Textarea hat eine Schrift; Monospace ohne Versatz geht nur mit eigenem Editor (CM6), der 13 agents-ui-Testdateien und ~12 e2e-Skripte (Textarea-API) umbaut. Umgesetzt: Codeblock als Fläche über volle Breite (gemessen aus dem Layout, breitenneutral), Fences gedimmt, Sprache getönt; Schrift bleibt die Feldschrift. ENTSCHEIDUNG an Auftraggeber (#122): CM6-Folgeauftrag.

| ID   | Befehl / Artefakt                                                                                                                                                                      | Ergebnis                                                                                                                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | e2e `docs/nachweise/composer-codebloecke/e2e-nachher.txt`; `codeblock-vorher-paste.png` → `ac1-pasted.png`, `ac1-typed.png`                                                            | Fläche (1 je Block, 99 % Breite, 4 Zeilen), Fences Deckkraft 0,5, Sprache getönt, eingefügt + getippt: PASS. **AC-1 blockiert: wartet auf Hape** (Monospace-Teil: 64,3 px Versatz gemessen; Entscheidung CM6 angefragt, #122) |
| AC-2 | e2e, 5 Texte per Strg/Cmd+V eingefügt, Frames am Pane-Socket                                                                                                                           | bytegleich 5/5 (Fences ``` und ~~~, Sprache, Tabs, 3 Leerzeilen, offene Fence). Bekannt, unverändert: Senderoute trimmt Nachrichtenenden (composer.ts, vor dieser Änderung)                                                   |
| AC-3 | e2e (Pixelvergleich Layer vs. Feld, Klick, Pfeile, Shift+Pfeil)                                                                                                                        | 0 px Differenz bei umbrochener Zeile + Tab, gescrollt, zwei Blöcken; Glyphen max. 0,02 px verschoben; Klick 4/4 exakt; Auswahl/Pfeil-runter korrekt                                                                           |
| AC-4 | `bun run test` (agents-ui) 1182/1182; e2e `ac4-composer-wysiwyg-e2e.txt` 34 PASS, `ac4-composer-wysiwyg-states-e2e.txt` 4, `ac4-caret-scroll-e2e.txt` 7, `ac4-home-history-e2e.txt` 10 | grün. `composer-e2e.cjs` falsch gestartet (gegen Orkumo statt `scripts/review/composer-harness/`): offen, nicht gelaufen. Check „code block rendered“ liest jetzt die Fläche statt Span-Hintergrund                           |
| AC-5 | e2e; `ac5-open-fence.png`, `ac5-two-blocks.png`; Unit-Test `composerMarkdown.test.tsx` (offene Fence bis Ende, mehrere Blöcke, Sprache)                                                | PASS                                                                                                                                                                                                                          |
| AC-6 | `e2e-vorher-ac6.txt` (v0.4.74) vs. `e2e-nachher.txt`                                                                                                                                   | 2.002 Zeilen/98.679 Zeichen einfügen bis gestylt, Median: vorher 124 ms, nachher 114 ms; längster Task 76 → 74 ms; Taste→Frame Median 58 → 58 ms; Fläche bleibt beim Tippen stehen                                            |
| AC-7 | PRs + CI                                                                                                                                                                               | offen, siehe unten                                                                                                                                                                                                            |
| AC-8 | Review                                                                                                                                                                                 | offen, siehe unten                                                                                                                                                                                                            |

Impeccable: Skill in dieser Sitzung nicht verfügbar (nur `~/.claude/.impeccable` Konfig); Stil aus `ChatMarkdown.tsx` CodeBlock übernommen (`rounded-md border-gray-800 bg-gray-950`).

## Stand bei Lauf-Ende (40 Turns)

- Erledigt: AC-2, AC-3, AC-4, AC-5, AC-6 (Belege oben); AC-1 Fläche/Fences/Sprache.
- Blockiert: AC-1 Monospace-Teil (wartet auf Hape, ENTSCHEIDUNG #122).
- Offen: AC-7 CI-Status lesen; AC-8 Review-Runde 1 auswerten, blocker/major beheben, ggf. Runde 2.
- Übergabepunkt: Merge (agents-ui #39 → Tag → Pin Orkumo auf Tag → CI → Merge #401): PR offen, Wort angefragt.
- Review R1 offen (major): CI-Lint rot; AC-1 Monospace; `composer-e2e.cjs` gegen Harness nicht gelaufen; `impeccable` nicht gelaufen. Minor siehe PR-Kommentar.

## Blockiert (Lauf-Ende)

- AC-1 blockiert: wartet auf Hape (Monospace: Entscheidung #122, CM6-Folgeauftrag vs. Fläche annehmen)
- AC-4 blockiert: Regel verbietet es (40-Turn-Limit erreicht; `composer-e2e.cjs` gegen `scripts/review/composer-harness/` noch nicht gelaufen)
- AC-7 blockiert: Regel verbietet es (40-Turn-Limit erreicht; CI rot, Woodpecker #556 `lint`, 4 Fehler in den neuen Skripten)
- AC-8 blockiert: Regel verbietet es (40-Turn-Limit erreicht; R1 0 blocker / 4 major unbehoben, Runde 2 nicht gelaufen)
- Übergabepunkt Merge: PR offen, Wort angefragt
