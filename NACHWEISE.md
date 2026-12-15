# NACHWEISE – Orkumo hängt sich nicht mehr auf (HANG, A-18)

Vertrag: `~/MAGOS/briefings/2026-12-15-orkumo-haenger-vertrag.md` · Bericht: `~/MAGOS/system/runs/handoff/orkumo-haenger.md` · Branch `fix/haenger-watchdog`

| ID   | Befehl / Artefakt                                                                       | Ergebnis                                                          |
| ---- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| AC-1 | `node scripts/review/server-lag.mjs .` → `docs/nachweise/haenger/server-lag-vorher.txt` | teilweise: drei Server-Auslöser gemessen; Main und Renderer offen |
| AC-2 | –                                                                                       | offen                                                             |
| AC-3 | –                                                                                       | offen                                                             |
| AC-4 | `bunx vitest run test/lagWatchdog.test.js`                                              | teilweise: 5/5 grün; Probe in der Dev-Instanz offen               |
| AC-5 | –                                                                                       | offen                                                             |
| AC-6 | –                                                                                       | offen                                                             |
