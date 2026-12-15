# NACHWEISE – Orkumo: Modifier-Klick in den System-Browser, Login für jede Web-Ansicht (OLL, A-15)

Vertrag: `~/MAGOS/briefings/2026-12-15-orkumo-links-login-vertrag.md` · Bericht: `~/MAGOS/system/runs/handoff/orkumo-links-login.md` · Belege `docs/evidence/preview-login/`. AC-1 im eigenen PR (Branch `feat/modifier-klick-extern`), AC-2–4 hier (Branch `feat/preview-login`).

| ID   | Befehl / Artefakt                                                                                                                                                    | Ergebnis                                                                                                                                                                                                                                                                                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | PR #416 https://github.com/hpmartini/Orkumo/pull/416 · `node scripts/review/ac1-e2e.mjs` (Electron); `docs/evidence/ac1-rot.txt`, `docs/evidence/ac1-gruen.txt`      | main: 3/5 FAIL (Cmd-, Ctrl-, Mittelklick bleiben im Orkumo-Browser); Branch: 5/5 PASS, erneut gelaufen 5/5; normaler Klick unverändert (E-49)                                                                                                                                                                                                                    |
| AC-2 | vorher: `docs/evidence/preview-login/ac2-vorher-5801.txt` · nachher: `docs/evidence/preview-login/ac2-curl-vps.txt` (vom VPS über Tailnet, Head 456745d5, Port 5811) | vorher (:5801, main) `/` 200, `/api/modules` 200 ohne Login. Nachher ohne Login: `/` 401, `/api/modules` 401, `/@vite/client` 401, WS `/api/pty` 401, HMR-WS 401, falscher Schlüssel 401; mit Login: POST 303, `/` 200, `/api/modules` 200, WS `/api/pty` 101, HMR-WS 101. `bunx vitest run test/previewLogin.test.js` 18/18                                     |
| AC-3 | `vite.config.ts` `plugins: [react(), previewLogin()]`; `docs/evidence/preview-login/ac3-lsof.txt`, `docs/evidence/preview-login/ac3-ports.txt`                       | jeder per `vite` gestartete Server dieses Repos bindet das Plugin; 5811 vorher frei, nachher `100.107.167.100:5811 LISTEN`, ohne Login 401. Alle Vorschauen auf dem Mac (vom VPS geprüft): 6 alte Tailnet-Vorschauen ohne Plugin 200 ohne Login (5801, 5791, 5796, 5741, 5692, \*:5678) = Restrisiko bis Neustart nach Merge; :5801 erst nach Hapes Wort zu E-60 |
| AC-4 | Cockpit E-60 (Eltern A-15); PR-Abschnitt „Optionen“                                                                                                                  | a) Login-Seite je Vite-Vorschau (gewählt), b) Tailscale Serve + Identitäts-Header, c) Passkey; Ausrollen auf :5801 erst nach Hapes Wort                                                                                                                                                                                                                          |
| AC-5 | PR #416, PR #417 https://github.com/hpmartini/Orkumo/pull/417; CI Woodpecker; Review `~/MAGOS/briefings/2026-12-15-orkumo-links-login-vertrag.urteil-r2.json`        | #416 gemergt (94aa305b, APPOR zu #674); #417 offen bis Hapes Antwort auf E-60; CI grün (416: 639, 417: 643); Review R1 0/2, R2 0 Blocker / 1 Major (= Merge). Merge und :5801 mit Login: **AC-5 blockiert: wartet auf Hape** (Merge-Wort, E-60)                                                                                                                  |

## Tests

- `npm run test:run`: 4 rot wie auf origin/main (`boardWriteRoutes` ×2, `ptyFds`, `remoteSetting`; auf main gegengeprüft), Rest grün; `tsc --noEmit` 0.
- Login-Seite: Screenshots `login-desktop.png`, `login-fehler-mobil.png`, `login-fehler-320.png` (kein Abschneiden, Fehler mit `role="alert"`).

## Vorfall

- Beim ersten VPS-Lauf stand der Wegwerf-Testschlüssel (Port 5811, Datei im Job-Tmp) in der Befehlsausgabe; Datei gelöscht, Server neu gestartet, neuer Schlüssel. Hapes Schlüssel `~/.config/orkumo/preview-token` war nie beteiligt.

## Review-Fixes nach R1

- `X-DevOrbit-Token`-Header zählt ins Rate-Limit (Test rot → grün), `readForm` antwortet bei zu großem Formular, Fehlversuch-Map begrenzt (1000 Adressen).

## Review

- R1: 0 Blocker / 2 Major; R2: 0 Blocker / 1 Major. Urteil `~/MAGOS/briefings/2026-12-15-orkumo-links-login-vertrag.urteil-r2.json` (R1-Datei von R2 überschrieben).
- REVIEW-2 offen: [major] AC-5: PR #416/#417 nicht gemergt, E-60 unbeantwortet; :5801 gibt App, API und PTY-WS ohne Login ins Tailnet (bestand vorher, nicht aus dem Diff) – wartet auf Hape.
- REVIEW-2 offen: [minor] Cookie ohne `Secure`, ohne Logout/Rotation, gilt portübergreifend.
- REVIEW-2 offen: [minor] `foreignOrigin` prüft keine GETs; Anfragen vom eigenen Mac an die Tailnet-IP gelten als lokal (Vertragsannahme).
- REVIEW-2 offen: [minor] Header-Name `X-DevOrbit-Token` gleich dem API-Pairing-Token.
- REVIEW-2 offen: [minor] PR #416 `openExternal` ohne Allowlist (nur http(s)); kein iframe-e2e.
- REVIEW-2 behoben ohne Review (Runde-2-Grenze): [minor] PR-#417-Body nannte `ac3-ports.txt` und 18/18 nicht.
