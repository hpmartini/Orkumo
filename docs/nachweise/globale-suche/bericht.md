# I-08: globale Suche (Cmd+K)

Stand vor der Änderung: Orkumo `origin/main` 29426ed3, agents-ui v0.4.83 (jetzt v0.4.84).

## Aufbau

- Server-Index `server/services/globalSearch.js` (nur lesen, nichts schreiben), Route `GET /api/search?q=&sources=` (same-origin, eigenes Limit 600/min).
- Quellen in `SOURCES`, Reihenfolge = Gruppen im Dialog: Sitzungen, Agents, Verläufe, Cockpit, History, Memories, Agent-Dateien; Befehle (Cmd+P) kommen clientseitig aus der Befehlspalette dazu.
- Quellcode und Dateisystem lassen sich später als weitere Einträge in `SOURCES` anhängen; heute gibt es sie nicht (Negativtest in `test/globalSearch.test.js` und e2e).
- Inkrementell: eine Datei wird nur bei geänderter Größe oder mtime neu gelesen; Cockpit-Cache hängt an DB und WAL.
- Dialog `components/GlobalSearch/`: Filter-Chips, zuletzt gesucht (8, `localStorage`), Vorschau, Tastatur (↑↓, Enter, Esc), Lade-, Leer- und Fehlerzustand mit Retry.

## Annahmen

- „History“ = Prompt-Verläufe (`~/.claude/history.jsonl`, `~/.codex/history.jsonl`, omp `history.db`, neueste 5000); „Verläufe“ = Transkripte (Claude, Codex, omp, pi; nur Prompts und Antwortprosa, keine Tool-Aufrufe; neueste 300 Dateien je Harness, 90 Tage).
- Agent-Dateien: nur `.md`, `.markdown`, `.txt`; Dotfiles und Schlüsseldateien (pem, key, p12, pfx, crt, cer, der, kdbx) werden nie indiziert.
- Unscharfe Treffer nur im Titel (Teilfolge, Spanne ≤ 2× Querylänge); sonst Teilstring je Token.
- Enter auf einer Sitzung hängt sich an (`/agents?attach=`), auf einem Befehl führt ihn aus, auf allen anderen Treffern kopiert die Vorschau.
- Cmd+K war in agents-ui vom Rail-Filter belegt → dieser liegt jetzt auf Mod+Shift+F (agents-ui #50, v0.4.84). Im Terminal ist Ctrl+K unter Windows/Linux readline kill-line, dort öffnet Ctrl+Shift+K.
- Kein Vorwärmen beim Start; der erste Aufruf baut den Index.

## Nachweis

- e2e `search-e2e.cjs` gegen die isolierte Vorschau mit einer Datenkopie; Ergebnis `e2e-result.txt`, Bilder 01–11, `search-walkthrough.gif` (nur harmlose Fixture-Daten, jedes Bild geprüft).
- Latenz n=100: Server p50 3,2 ms / p95 3,8 ms; Wanduhr p50 4,1 ms / p95 5,0 ms.
- Die Datenkopie liegt außerhalb des Repos und ist nicht committet.
