# NACHWEISE – Orkumo hängt sich nicht mehr auf (HANG, A-18)

Vertrag: `2026-12-15-orkumo-haenger-vertrag.md` · Bericht: `orkumo-haenger.md` (beide lokal) · Branch `fix/haenger-watchdog` · Artefakte: `docs/nachweise/haenger/`

| ID   | Befehl / Artefakt                                                                                                                                                              | Ergebnis                                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | `node scripts/review/server-lag.mjs .` → `server-lag-vorher.txt`; `scripts/review/haenger-last.sh` → `last-prod-vorher-{run.jsonl,watchdog.log}`, `renderer-profil-vorher.txt` | erfüllt: sieben Auslöser einzeln gemessen (Server 2, Renderer 5). Vorher 20 Lags > 1 s in 8 min: Server 3 (max. 2523 ms), Renderer 17 (max. 1258 ms), Main 0 (max. 303 ms). PTY-Leck ausgeschlossen (105 von 511) |
| AC-2 | `tests-`, `palette-`, `chat-rerender-`, `activity-pills-`, `refetch-throttle-`, `watchdog-native-` je `{rot,gruen}.txt`                                                        | erfüllt: jeder Auslöser rot → grün                                                                                                                                                                                |
| AC-3 | `MINUTES=30 scripts/review/haenger-last.sh` → `last-prod-nachher-{run.jsonl,watchdog.log}`                                                                                     | erfüllt: 1906 s, 12 Panes (8 Chats mit 98–317 MB Transkript, 4 Terminals), 0 Lags > 1 s; max. Main 303, Server 304, Renderer 336 ms                                                                               |
| AC-4 | `bunx vitest run test/lagWatchdog.test.js`; `HANG_PROBE=main\|renderer` → `watchdog-probe.jsonl`; gepackte App → `watchdog-packaged.jsonl`                                     | erfüllt: Lag- und Hänger-Zeile mit Stack, Test-BLOCKER Postfach #706; Tests 8/8 grün (`watchdog-reload-`, `watchdog-alarm-path-{rot,gruen}.txt`); Einrichtung des Alarms: README „Watchdog for hangs“             |
| AC-5 | Cockpit E-69 (voraussichtlich v1.0.0-rc.128, Changelog, Alarm-Einrichtung); #416, #418, #419 auf main, #417 offen                                                              | blockiert: wartet auf Hape (Merge auf main veröffentlicht den Release, die App installiert ihn beim Beenden)                                                                                                      |
| AC-6 | https://github.com/hpmartini/Orkumo/pull/421, https://github.com/hpmartini/agents-ui/pull/52                                                                                   | agents-ui #52 gemergt (v0.4.85). Orkumo #421: PR offen, Merge-Wort bei Hape                                                                                                                                       |

## Review (frischer Opus-Reviewer, 2 von 2 Runden)

- Runde 1: 0 Blocker, 2 Major. Runde 2 auf c3dbb44a: 0 Blocker, 2 Major (1 neu, 1 weiter offen). Urteil: `2026-12-15-orkumo-haenger-vertrag.urteil.json` (lokal).
- REVIEW-1 behoben ohne Review (Runde-2-Grenze): [Major] Alarmbefehl fand nach einem Finder-Start seinen Interpreter nicht (`PATH`). Fix in `config/lagWatchdog.js`, Beleg `watchdog-alarm-path-{rot,gruen}.txt`; echter Befehl mit `PATH=/usr/bin:/bin:/usr/sbin:/sbin` und `--help`: vorher Code 2, nachher Code 0.
- REVIEW-2 offen: [Major] Guardrail „kein Schreibzugriff auf Live-Dateien“ im ersten Baseline-Lauf verletzt; Rücksetzen wartet auf Hape (Cockpit E-67).

## Einschränkungen

- Guardrail „kein Schreibzugriff auf Live-Dateien“ in einem Lauf verletzt: Der erste Baseline-Lauf hängte über Symlinks im Klon doppelte Zeilen an drei echte Transkripte an (Originalbytes unverändert). Skript behoben (b664b896), Rücksetzen wartet auf Hape (Postfach #704).
- Agent-Prozesse im Lastlauf sind Stubs mit echten Transkriptdaten; die Seite ist ein Produktions-Build ohne Minifizierung; der Rechner trug Fremdlast.
- Frühere Läufe mit Vite-Dev-Build (`last-vorher-1`, `-2`): 9 und 22 Lags > 1 s.
- Der Renderer wird während des Ladens seiner Hauptseite nicht überwacht.
- Oberfläche vorher/nachher per Screenshot verglichen: gleich. Nicht geprüft: Oberfläche externer Module.
- Ursachen 4, 6 und 7 sind über Zähler belegt (Renderings, Pills, Anfragen), nicht über einen eigenen Lag-Wert je Ursache.
- Ohne `watchdog.json` im Datenordner schreibt der Watchdog nur ins Log; der Alarm ist ein Schritt der Installation.

## Messwerte Produktions-Build (Main / Server / Renderer)

| Größe                | Vorher, 8 min     | Nachher, 30 min   |
| -------------------- | ----------------- | ----------------- |
| CPU-Mittel in %      | 6 / 26 / 106      | 13 / 35 / 58      |
| RSS Anfang in MB     | 211 / 696 / 672   | 219 / 721 / 620   |
| RSS Ende in MB       | 222 / 878 / 1531  | 248 / 1128 / 1548 |
| RSS Maximum in MB    | 222 / 1180 / 1994 | 249 / 1274 / 1711 |
| HTTP / Sockets in MB | 296 / 206         | 3050 / 703        |

Größen der Live-Instanz (nur gelesen): Nutzerdaten 3,7 GB, Transkripte 11 GB, größter JSON-Store 120 KB.
