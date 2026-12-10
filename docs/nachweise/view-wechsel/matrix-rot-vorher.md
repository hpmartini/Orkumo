# View-Wechsel × Zustand (rot-vorher)

2026-12-10T11:52:09.843Z · http://localhost:5681 · Split-Tab Changelog draft | Release 4.2 orchestrator (Fixture)

| Wechsel                | Quelle                                                                  | Entwurf | Split | Scroll | Threads | Pane-Auswahl | Remount | Fehler |
| ---------------------- | ----------------------------------------------------------------------- | ------- | ----- | ------ | ------- | ------------ | ------- | ------ |
| mode:Status            | App.tsx:68 HOST_TABS / module modes (activity bar)                      | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| mode:Board             | App.tsx:68 HOST_TABS / module modes (activity bar)                      | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| mode:Issues            | App.tsx:68 HOST_TABS / module modes (activity bar)                      | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| mode:Pull Requests     | App.tsx:68 HOST_TABS / module modes (activity bar)                      | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| mode:Code              | App.tsx:68 HOST_TABS / module modes (activity bar)                      | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| mode:Agent map         | App.tsx:68 HOST_TABS / module modes (activity bar)                      | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| title:dashboard        | App.tsx:130 TitleBar rocket → /dashboard                                | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| route:usage            | App.tsx:368 UsageCard → /usage                                          | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| dialog:settings        | App.tsx:469 AdminPanel (Settings)                                       | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| dialog:palette         | App.tsx:262 command palette (⌘P)                                        | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| palette:board→agents   | App.tsx:231 palette "Open board", then "Open agents view"               | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| dialog:new-task        | AgentsView.tsx:3464 TaskComposerModal                                   | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| dialog:main-agent      | AgentsView.tsx:3392 MainAgentDialog                                     | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| tab:click              | AgentWorkspace.tsx:966 agent tab t2 → t1                                | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| tab:cmd-digit          | AgentWorkspace.tsx:357 ⌘2 → ⌘1                                          | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| tab:from-route         | AgentsView.tsx:3315 tab picked on another route (board → t1)            | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| pane:inbox             | PaneMailbox.tsx:805 Inbox in the orchestrator pane                      | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| pane:status            | PaneModeActions.tsx:110 "Show in Status" (module pane view)             | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| pane:terminal↔ui       | AgentWorkspace.tsx:587 Terminal view ↔ UI view                          | ❌      | ✅    | ✅     | ❌      | ✅           | ja      |        |
| panel:peek             | AgentsView.tsx:3366 PeekPanel beside the workspace (rail Peek, toggled) | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| palette:reload-modules | App.tsx:249 palette "Reload modules" (modes refetched)                  | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| rail:toggle            | AgentsView.tsx toggleRail (⌘B)                                          | ✅      | ✅    | ✅     | ✅      | ✅           | nein    |        |
| window:narrow          | AgentWorkspace.tsx:640 window narrower than two panes                   | ❌      | ❌    | ❌     | ❌      | ✅           | ja      |        |
| reload                 | useAgentWorkspace.ts (localStorage) + ui-state store                    | ❌      | ❌    | ❌     | ❌      | ✅           | –       |        |

Konsolenfehler (pageerror): 0
