# I-06: eine Browser-Art – Unterschied, Zusammenführung, Chrome-Erweiterungen

Stand vor der Änderung: Orkumo `origin/main` eba5512f, agents-ui v0.4.81.

## AC-1: Unterschied der beiden Browser-Arten

Was als „zwei Arten“ auffällt, sind zwei Einstiege mit verschiedener Bedienung; technisch rendern beide dieselbe Ansicht.
Die Vertragsannahme „`<webview>` vs. `WebContentsView`“ trifft nicht zu: keines von beiden kommt im Code vor.

|                                   | A: Seitenpanel „Built-in browser“ (`ShellBrowser`)                                                                                                                      | B: Browser-Tab/-Pane im Agents-Workspace                                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code                              | `components/ShellBrowser.tsx:32`, eingehängt `App.tsx:467`                                                                                                              | Pane-Art `browser:<n>:<url>` (agents-ui `src/utils/agentWorkspace.ts:343-364, 592`), gerendert über `renderOrkumoBrowser` `components/AgentsHost.tsx:133` |
| Technik (Electron)                | `BrowserPreviewPanel` → `ElectronBrowserView` → `BrowserView` (`electron/main.js:707`, Partition `persist:browser-preview`)                                             | gleich                                                                                                                                                    |
| Technik (Web-Modus)               | iframe über Proxy (`BrowserPreviewPanel.tsx:331`)                                                                                                                       | gleich                                                                                                                                                    |
| Ort                               | rechts neben jedem Modus (45 %, `aside`), eine Seite                                                                                                                    | Tab oder Split neben Agent-Panes in /agents; Ansichten (Board, Dashboard …) lassen sich als Pane daneben legen                                            |
| Einstieg                          | Link-Ziel „Side view“ (`'side'`, Shift+Klick, `AdminPanel.tsx:43`); Links ohne eigene Pane (App-UI, `window.open` aus Electron `App.tsx:120`); agents-ui `links.ts:155` | Alt+Klick bzw. Ziel „builtin“ in einer Agent-Pane (Split daneben), Cmd+T/„+“ (`newBrowserTab`, `App.tsx:217`), Cmd+D-Auswahl                              |
| Tabs                              | keine; ein neuer Link ersetzt die Seite                                                                                                                                 | Workspace-Tabs, Split, „eigener Tab“                                                                                                                      |
| Adresse über Neustart             | nur die Start-URL (`localStorage devOrbitShellBrowser`), Navigation geht verloren (kein `onNavigated`)                                                                  | aktuelle Adresse in der Pane-Id (`onNavigated`)                                                                                                           |
| Ansicht über Remount              | nein (kein `viewKey`)                                                                                                                                                   | ja (`viewKey = paneId`)                                                                                                                                   |
| Vor/Zurück                        | Knöpfe, Cmd+[ / ] in der Seite (`electron/browserViewNav.js`), Maus-Seitentasten (Chromium)                                                                             | gleich                                                                                                                                                    |
| Cmd+W                             | wirkungslos (kein Menü-Close, nicht weitergeleitet)                                                                                                                     | nur im Terminal (agents-ui `terminalKeys.ts:22`); in der Seite und im Adressfeld wirkungslos                                                              |
| Cmd+D/Cmd+T in der Seite          | weitergeleitet (`setAppChords`)                                                                                                                                         | weitergeleitet                                                                                                                                            |
| DevTools, Viewport, extern öffnen | ja                                                                                                                                                                      | ja                                                                                                                                                        |

Keine eigene Art: Popups einer Seite (`window.open` mit Größe, OAuth) als `BrowserWindow` (`browserViewNav.js` `wireViewPopups`); PR-Modal/-Seite betten B ein (agents-ui `PullRequestModal.tsx:34`).
`BrowserView` ist seit Electron 30 deprecated (Nachfolger `WebContentsView`); Migration ist nicht Teil dieses Auftrags.

## AC-2: Zusammenführung ohne Funktionsverlust

A geht in B auf. Links, die im Seitenpanel landeten, öffnen einen Browser-Tab im Workspace (`hooks/useLinkBrowserTabs.ts`);
eine im Panel geparkte Seite wird einmal zu so einem Tab. Was A konnte (Seite neben einem Modus), bleibt über Split mit
einer Ansicht möglich; was nur B konnte (Tabs, Adresse über Neustart, Ansicht über Remount), gilt jetzt für jeden Link.
Neu: Cmd+W schließt den aktuellen Tab auch aus der nativen Seite und dem Adressfeld (konfigurierbares Kürzel `closeTab`,
in der Seite über `setAppChords` weitergeleitet). Einstellung „Side view“ heißt jetzt „New browser tab“.
Verhaltensänderung: ein Link aus einem anderen Modus wechselt nach /agents.

Nachweis: `scripts/review/eine-browser-art-app.sh` (Electron unverpackt, eigenes HOME/userData, eigene Ports), 6/6 PASS
(`app-results.json`, Bilder in diesem Ordner; die Fenster-Aufnahme zeigt native Seiten weiß, `*-view0.png` zeigt die Seite).

## AC-3: Chrome-Erweiterungen in Electron (Bericht, kein Einbau)

Quelle: Electron-Doku https://www.electronjs.org/docs/latest/api/extensions-api und
https://www.electronjs.org/docs/latest/api/extensions (abgerufen 2026-12-14; Orkumo nutzt Electron 39.2.7).

- Unterstützte Schnittstellen: `chrome.devtools.inspectedWindow`, `chrome.devtools.network`, `chrome.devtools.panels`
  (vollständig); `chrome.extension` (`lastError`, `getURL`, `getBackgroundPage`); `chrome.management` (`getAll`, `get`,
  `getSelf`, `getPermissionWarningsById`, `getPermissionWarningsByManifest`, `onEnabled`, `onDisabled`); `chrome.runtime`
  (`lastError`, `id`, `getBackgroundPage`, `getManifest`, `getPlatformInfo`, `getURL`, `connect`, `sendMessage`, `reload`,
  `onStartup`, `onInstalled`, `onSuspend`, `onSuspendCanceled`, `onConnect`, `onMessage`); `chrome.scripting` (vollständig);
  `chrome.storage` (`local`; `sync` und `managed` teilweise); `chrome.system.storage` (vollständig); `chrome.tabs`
  (`sendMessage`, `reload`, `executeScript`; `query` und `update` teilweise); `chrome.webRequest` (vollständig, Electrons
  eigenes webRequest hat Vorrang). Andere APIs „provisorisch“.
- Manifest-Schlüssel: `name`, `version`, `author`, `permissions`, `content_scripts`, `default_locale`, `devtools_page`,
  `short_name`, `host_permissions` (MV3), `manifest_version`, `background`, `minimum_chrome_version`.
- Grenzen laut Doku: keine beliebigen Erweiterungen aus dem Chrome Web Store („non-goal“), nur entpackte Erweiterungen
  (keine `.crx`), Installation je Session, nicht in In-Memory-Sessions, `loadExtension` bei jedem Start erneut, erst nach
  `app.ready`; Laden über `session.extensions.loadExtension(path, { allowFileAccess })` (`session.loadExtension` deprecated).
  Popups/Browser-Action-Knöpfe in der Toolbar erwähnt die Doku nicht – die müsste Orkumo selbst bauen.
- Bedeutung für Orkumo: die Seiten laufen in der persistenten Session `persist:browser-preview`; dort ließe sich eine
  entpackte Erweiterung laden. Content-Script-/DevTools-Erweiterungen (z. B. React DevTools) sind realistisch;
  Erweiterungen, die auf Toolbar-Popup, `chrome.tabs`-Vollumfang, `chrome.identity`, `chrome.cookies` o. Ä. bauen
  (Passwortmanager, Adblocker mit UI), nicht ohne Eigenbau. Einbau entscheidet Hape.
