# View-Wechsel × Zustand (nachher-2)

2026-12-11T13:14:21.570Z · http://localhost:5714 · Split-Tab Changelog draft | Release 4.2 orchestrator (Fixture)

| Wechsel                  | Quelle                                                                                  | Entwurf    | Split | Scroll     | Threads    | Pane-Auswahl | Remount | Fehler |
| ------------------------ | --------------------------------------------------------------------------------------- | ---------- | ----- | ---------- | ---------- | ------------ | ------- | ------ |
| mode:Cluster             | App.tsx:68 HOST_TABS / module modes (activity bar)                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| mode:Status              | App.tsx:68 HOST_TABS / module modes (activity bar)                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| mode:Workflows           | App.tsx:68 HOST_TABS / module modes (activity bar)                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| mode:Board               | App.tsx:68 HOST_TABS / module modes (activity bar)                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| mode:Issues              | App.tsx:68 HOST_TABS / module modes (activity bar)                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| mode:Pull Requests       | App.tsx:68 HOST_TABS / module modes (activity bar)                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| mode:Code                | App.tsx:68 HOST_TABS / module modes (activity bar)                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| mode:Agent map           | App.tsx:68 HOST_TABS / module modes (activity bar)                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| title:dashboard          | App.tsx:130 TitleBar rocket → /dashboard                                                | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| route:usage              | App.tsx:368 UsageCard → /usage                                                          | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| dialog:settings          | App.tsx:469 AdminPanel (Settings)                                                       | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| dialog:palette           | App.tsx:262 command palette (⌘P)                                                        | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| palette:board→agents     | App.tsx:231 palette "Open board", then "Open agents view"                               | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| dialog:new-task          | AgentsView.tsx:3464 TaskComposerModal                                                   | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| dialog:main-agent        | AgentsView.tsx:3392 MainAgentDialog                                                     | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| tab:click                | AgentWorkspace.tsx:966 agent tab t2 → t1                                                | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| tab:cmd-digit            | AgentWorkspace.tsx:357 ⌘2 → ⌘1                                                          | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| tab:from-route           | AgentsView.tsx:3315 tab picked on another route (board → t1)                            | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| pane:inbox               | PaneMailbox.tsx:805 Inbox in the orchestrator pane                                      | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| pane:status              | PaneModeActions.tsx:110 "Show in Status" (module pane view)                             | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| pane:terminal↔ui         | AgentWorkspace.tsx:587 Terminal view ↔ UI view                                          | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| pane:terminal↔ui (links) | AgentWorkspace.tsx:587 Terminal view ↔ UI view, in the scrolled-up pane                 | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| panel:peek               | AgentsView.tsx:3366 PeekPanel beside the workspace (rail Peek, toggled)                 | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| palette:reload-modules   | App.tsx:249 palette "Reload modules" (modes refetched)                                  | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| rail:toggle              | AgentsView.tsx toggleRail (⌘B)                                                          | ✅         | ✅    | ✅         | ✅         | ✅           | nein    |        |
| window:narrow            | AgentWorkspace.tsx:640 window narrower than two panes                                   | ✅         | ✅    | – (gleich) | ✅         | ✅           | nein    |        |
| tree:split+close         | AgentWorkspace.tsx onSplit / onClosePane: a third pane into the split tab, closed again | ✅         | ✅    | – (anders) | ✅         | – (anders)   | ja      |        |
| reload                   | useAgentWorkspace.ts (localStorage) + ui-state store                                    | – (anders) | ✅    | – (anders) | – (anders) | ✅           | –       |        |

– = nicht geprüft (Klammer: gemessen): reload prüft nur, was persistiert ist; window:narrow und tree:split+close sind keine View-Wechsel (Scroll: Reflow bzw. Remount, useFollowLog).

Konsolenfehler (pageerror): 0
