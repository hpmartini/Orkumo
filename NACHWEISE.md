# NACHWEISE – Orkumo hängt sich nicht mehr auf (HANG, A-18)

Vertrag: `~/MAGOS/briefings/2026-12-15-orkumo-haenger-vertrag.md` · Bericht: `~/MAGOS/system/runs/handoff/orkumo-haenger.md` · Branch `fix/haenger-watchdog` · Artefakte: `docs/nachweise/haenger/`

| ID   | Befehl / Artefakt                                                                                                                                | Ergebnis                                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | `node scripts/review/server-lag.mjs .` → `server-lag-vorher.txt`; `scripts/review/haenger-last.sh` → `last-prod-vorher-{run.jsonl,watchdog.log}` | erfüllt: sieben Auslöser einzeln gemessen (Server 2, Renderer 5). Vorher 20 Lags > 1 s in 8 min: Server 3 (max. 2523 ms), Renderer 17 (max. 1258 ms), Main 0 (max. 303 ms). PTY-Leck ausgeschlossen (105 von 511) |
| AC-2 | `tests-`, `palette-`, `chat-rerender-`, `activity-pills-`, `refetch-throttle-`, `watchdog-native-` je `{rot,gruen}.txt`                          | erfüllt: jeder Auslöser rot → grün                                                                                                                                                                                |
| AC-3 | `MINUTES=30 scripts/review/haenger-last.sh` → `last-prod-nachher-{run.jsonl,watchdog.log}`                                                       | erfüllt: 1906 s, 12 Panes (8 Chats mit 98–317 MB Transkript, 4 Terminals), 0 Lags > 1 s; max. Main 303, Server 304, Renderer 336 ms                                                                               |
| AC-4 | `bunx vitest run test/lagWatchdog.test.js`; `HANG_PROBE=main\|renderer` → `watchdog-probe.jsonl`; gepackte App → `watchdog-packaged.jsonl`       | erfüllt: Lag- und Hänger-Zeile mit Stack, Test-BLOCKER Postfach #706; Tests 6/6 grün                                                                                                                              |
| AC-5 | –                                                                                                                                                | blockiert: wartet auf Hape (Merge auf main veröffentlicht den Release, die App installiert ihn beim Beenden)                                                                                                      |
| AC-6 | https://github.com/hpmartini/agents-ui/pull/52                                                                                                   | offen: Orkumo-PR, CI, Review                                                                                                                                                                                      |

## Einschränkungen

- Guardrail „kein Schreibzugriff auf Live-Dateien“ in einem Lauf verletzt: Der erste Baseline-Lauf hängte über Symlinks im Klon doppelte Zeilen an drei echte Transkripte an (Originalbytes unverändert). Skript behoben (b664b896), Rücksetzen wartet auf Hape (Postfach #704).
- Agent-Prozesse im Lastlauf sind Stubs mit echten Transkriptdaten; die Seite ist ein Produktions-Build ohne Minifizierung; der Rechner trug Fremdlast.
- Frühere Läufe mit Vite-Dev-Build (`last-vorher-1`, `-2`): 9 und 22 Lags > 1 s.
- Der Renderer wird während des Ladens seiner Hauptseite nicht überwacht.
- Oberfläche vorher/nachher per Screenshot verglichen: gleich. Nicht geprüft: Oberfläche externer Module.
