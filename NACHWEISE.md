# NACHWEISE – Orkumo: eine Browser-Art, BTW-Reiter, globale Suche Cmd+K (OIQ, A-11 Punkt 5)

Vertrag: `~/MAGOS/briefings/2026-12-14-orkumo-browser-btw-suche-vertrag.md` · Bericht: `~/MAGOS/system/runs/handoff/orkumo-browser-btw-suche.md` · I-06: Branch `feat/eine-browser-art` (Orkumo + agents-ui), Belege `docs/nachweise/eine-browser-art/` (Bericht `bericht.md`).

| ID   | Befehl / Artefakt                                                                                                                                                                                                                                           | Ergebnis                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | `docs/nachweise/eine-browser-art/bericht.md` § AC-1 (Tabelle mit Code-Stellen), auch im Handoff                                                                                                                                                             | Zwei Einstiege (Seitenpanel `ShellBrowser` vs. Workspace-Browser-Tab), gleiche Technik `BrowserView` (Web-Modus iframe); kein `<webview>`/`WebContentsView`                                                                                                                                                                                                                                               |
| AC-2 | `OUT=… bash scripts/review/eine-browser-art-app.sh` → `docs/nachweise/eine-browser-art/app-results.json`, Bilder `ac2-*.png`                                                                                                                                | 7/7 PASS: Link aus Dashboard → Browser-Tab, kein Seitenpanel; Maus-Seitentasten vor/zurück; Cmd+[ / ] in der Seite + Back-Knopf; Cmd+W in der Seite schließt nur den Tab; Cmd+W bei offenem Dialog lässt den Tab stehen; Cmd+W im Adressfeld; geparkte Panel-Seite wird einmal Tab. Konsole der Vorschau mit gh-Stub: 0 Fehler (AC-6)                                                                     |
| AC-3 | `bericht.md` § AC-3, Quelle electronjs.org/docs/latest/api/extensions-api + /extensions                                                                                                                                                                     | Liste der unterstützten `chrome.*`-APIs, Manifest-Schlüssel, Grenzen; Einbau = Übergabepunkt an Hape                                                                                                                                                                                                                                                                                                      |
| AC-4 | I-07: `NODE_PATH=$PWD/node_modules node docs/nachweise/btw-reiter/btw-e2e.cjs http://100.107.167.100:5801 <out> all` → `docs/nachweise/btw-reiter/05–09a-*.png`, `btw-reiter.gif`                                                                           | `{"button":true,"shortcut":true,"palette":true,"slashBtw":true}`, errors [], failed []: Knopf „BTW“ neben „Artefakte“, Cmd+Shift+B, Cmd+P „Open BTW answers“, `/btw` im Chat (Cmd+Enter) öffnen den Reiter; Antwort mit Zeilenumbrüchen (agents-ui v0.4.83)                                                                                                                                               |
| AC-5 | I-08: `NODE_PATH=$PWD/node_modules node docs/nachweise/globale-suche/search-e2e.cjs` auf Datenkopie (nicht committet) → `docs/nachweise/globale-suche/e2e-result.txt`, `01–11-*.png`, `search-walkthrough.gif`; `bunx vitest run test/globalSearch.test.js` | 7 Quellen (Sessions, Agents, Transcripts, Cockpit, History, Memories, Agent files) + Commands; gruppiert mit Kontext, Filter-Chips, Pfeiltasten + Vorschau, zuletzt gesucht, unscharf (Tippfehler → Agents:2), Esc; Negativtest `package.json`, `globalSearch.js`, `node_modules`, `/etc/hosts`, `id_rsa`, `.env` → 0 Treffer; p95 3.8 ms (n=100, Ziel <200 ms); vitest 10/10                             |
| AC-6 | I-06 wie oben; I-07: `curl http://100.107.167.100:5801` + `/api` über Vorschau, Playwright-Konsole (e2e oben)                                                                                                                                               | I-06: 200/200, Konsole 0, CI Orkumo#412 Woodpecker 627, agents-ui#48 45. I-07: 200/200, Konsole 0 Fehler, 0 HTTP≥400; CI agents-ui#49 Woodpecker 51/52 grün; Orkumo#413 Woodpecker 632 grün. I-08: `curl http://100.107.167.100:5801` 200, `/api/search?q=quillfeather` 200 (3.6 ms); Konsole nur der absichtlich erzeugte 500 (Fehlerzustand-Test); CI Orkumo#414 Woodpecker 636 grün, agents-ui#50 grün |
| AC-7 | I-06: R1 `…-review-1.md`, R2 `…-review-2.md`; I-07: R1 (Chat), R2 `system/runs/handoff/orkumo-browser-btw-suche-review-3.md`; Urteil `briefings/2026-12-14-orkumo-browser-btw-suche-vertrag.urteil.json`                                                    | I-06: R1 0/2 → behoben, R2 0/0. I-07: R1 0 Blocker/0 Major; R2 0 Blocker/2 Major (Pin auf Commit statt Tag, Orkumo-PR fehlte) → behoben: Pin `#v0.4.83`, PR Orkumo#413. I-08: R1 6 (1 Major CI-Lint, 5 Minor) → Major + 2 Minor behoben (7bc2bffa); R2 3 (0 Blocker/0 Major), Urteil erfüllt                                                                                                              |

## Tests

- agents-ui `bun run test` 1225/1225, `typecheck` 0, `lint` 0 Fehler.
- Orkumo `bunx vitest run` 2219 grün, 4 rot wie auf main (`boardWriteRoutes` ×2, `ptyFds`, `remoteSetting`), `tsc --noEmit` 0. Neuer Test `test/shortcutConflicts.test.ts` „Cmd+W …“ rot vor der Änderung, grün danach.

REVIEW-2 offen: [minor] `App.tsx` Cmd+W-Schutz greift nur bei `aria-modal`-Dialogen; agents-ui-Popover ohne das Attribut (AgentSettingsPanel, ModelEffortPicker, PR-/Server-Panel) schließen den Tab dahinter

REVIEW-2 offen: [minor] `hooks/useLinkBrowserTabs.ts` jeder App-Link wechselt nach /agents und öffnet einen neuen Tab (früher: Seitenpanel ersetzt) – Bestätigung durch Hape

REVIEW-2 offen: [minor] `utils/shortcutConflicts.ts` umbelegtes „Tab schließen“: Cmd+W im Terminal schließt weiter (agents-ui `terminalKeys.ts` fest)

REVIEW-2 offen: [minor] Web-/iframe-Modus nicht per e2e (nur Vorschau-Prüfung AC-6)

REVIEW-2 offen: [nit] `bun.lock` hält die ID des annotierten Tags `v0.4.82` (a48ee97), funktional gleich

## I-07 BTW-Reiter

- Quelle der Antworten: Pane-Bildschirm (Claude Code 2.1.347 schreibt `/btw` nicht ins Transkript), serverseitig je Transkript-Sitzung gespeichert (Entscheidung Postfach #617). Grenzen: nur Antworten ab Einführung, nur der sichtbare Teil (Eintrag „partial“ + Hinweis).
- Vorschau-e2e nutzt ein Fake-`claude` (`FX/bin/claude`), das einen echten Overlay-Dump (`btw-overlay-claude-2.1.347.txt`) ausgibt; kein echter Modellaufruf.
- e2e: Senden im Chat ist standardmäßig Cmd+Enter (`chatSubmitKey`), Enter fügt Zeilenumbruch ein.
- Tests agents-ui: 1253/1253, tsc 0, eslint 0; neuer Test „line breaks kept“ rot → grün. Basistests `chatPaneBtw` ohne Rot-Phase geschrieben.
- Orkumo: vitest 2227 grün, 4 rot wie auf main; `test/chatStreamInsecure.test.ts` rot → grün.
- Gefunden, vor dieser Arbeit vorhanden: `crypto.randomUUID` fehlt auf unsicherem Ursprung (http://100.107.167.100) → in agents-ui (`utils/uuid`) und `services/agentsApi.ts` behoben; offen in agents-ui `BrowserPreviewPanel.tsx:219,235`.
- Gefunden: Server lehnt cwd außerhalb `config.directories` mit 403 ab (Home in Vorschau), PTY-WebSocket braucht `CORS_ORIGINS` mit Vorschau-Ursprung.
- Offene Frage I-06 an Hape: App-Links öffnen immer einen neuen Browser-Tab in /agents (Annahme beibehalten).

REVIEW-1 offen: [minor] `btwOverlay.ts` mergeBtwAnswer: Reihenfolge/Umbruch bei gescrollten Teilen nicht garantiert

REVIEW-1 offen: [minor] `btwOverlay.ts` FOOTER/HEADER-Regexe nicht verankert

REVIEW-1 offen: [minor] `BtwCapture.tsx` doppelter Eintrag nach Remount möglich

REVIEW-1 offen: [minor] `ChatBtw.tsx` Fokus in der Tab-Leiste

REVIEW-1 offen: [minor] `/btw` vor Existenz eines Transkripts öffnet keinen Reiter

REVIEW-2 offen: [minor] `server/services/btwStore.js:10` bis ~40 MB je Datei, synchron gelesen/geparst, kein Gesamt-Cap

REVIEW-2 offen: [minor] `BtwCapture.tsx:24` neuer Eintrag vor Retry überschreibt ungespeicherten

REVIEW-2 offen: [minor] `ChatPane.tsx:692` hängendes Overlay meldet irreführend `notConnected`

REVIEW-2 offen: [minor] `btwEvents.ts:25` `pendingOpen` bleibt stehen, wenn Chat-Ansicht nie mountet

## I-08 globale Suche Cmd+K

- Bericht mit Aufbau und Annahmen: `docs/nachweise/globale-suche/bericht.md`. Quellenregister in `server/services/globalSearch.js` (Quellcode/Dateisystem später als weitere Quelle), API `GET /api/search`, eigenes Limit 600/min.
- Cmd+K-Konflikt: agents-ui-Rail-Filter belegte Cmd+K → nach Mod+Shift+F verschoben (agents-ui#50, v0.4.84); im Terminal unter Windows/Linux Ctrl+Shift+K.
- Tests Orkumo: vitest 2248 grün, 4 rot wie auf main (`boardWriteRoutes` ×2, `ptyFds`, `remoteSetting`), tsc 0, eslint 0 Fehler. „forgets cached files that are gone“ rot → grün.
- Datenkopie für e2e/Vorschau unter `/Users/Shared/orkumo-demo/oiq-preview`, nicht committet; Bilder nur mit harmlosen Suchbegriffen.

REVIEW-2 offen: [minor] `server/services/globalSearch.js:590` Indexaufbau synchron, blockiert Event-Loop beim Kaltstart und beim 30-s-Refresh

REVIEW-2 offen: [minor] `server/services/globalSearch.js:9` in Prompt/Antwort eingefügte Secrets werden indiziert und in der Vorschau gezeigt (nur Loopback oder Remote mit Token)

REVIEW-2 offen: [minor] e2e: Sessions nur aus Fixture, Enter → Attach nicht gezeigt, Negativtest deckt Transcripts/History nicht ab

REVIEW-1 offen: [minor] agents-ui#50 Cmd-Pfad und Fokus-im-Eingabefeld für Mod+Shift+F nicht getestet
