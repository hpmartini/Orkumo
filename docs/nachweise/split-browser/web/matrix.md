| Check                                                        | Result | Focus before                       | Focus after        | Detail                                                                                    |
| ------------------------------------------------------------ | ------ | ---------------------------------- | ------------------ | ----------------------------------------------------------------------------------------- |
| AC-1 Agent-right                                             | ok     | Message @ 18191bfa                 | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 Agent-bottom                                            | ok     | Message @ 18191bfa                 | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 VSCode-right                                            | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 VSCode-right-route                                      | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true,"onAgents":true}                                               |
| AC-1 VSCode-bottom                                           | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 VSCode-bottom-route                                     | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true,"onAgents":true}                                            |
| AC-1 Workflow-right                                          | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 Workflow-right-route                                    | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true,"onAgents":true}                                               |
| AC-1 Workflow-bottom                                         | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 Workflow-bottom-route                                   | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true,"onAgents":true}                                            |
| AC-1 Board-right                                             | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 Board-right-route                                       | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true,"onAgents":true}                                               |
| AC-1 Board-bottom                                            | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 Board-bottom-route                                      | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true,"onAgents":true}                                            |
| AC-1 Issues-right                                            | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 Issues-right-route                                      | ok     | Issues @ outside panes             | combobox @ empty:1 | {"dir":"row","placed":true,"onAgents":true}                                               |
| AC-1 Issues-bottom                                           | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 Issues-bottom-route                                     | ok     | Issues @ outside panes             | combobox @ empty:1 | {"dir":"column","placed":true,"onAgents":true}                                            |
| AC-1 PRs-right                                               | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 PRs-right-route                                         | ok     | Open pull requests @ outside panes | combobox @ empty:1 | {"dir":"row","placed":true,"onAgents":true}                                               |
| AC-1 PRs-bottom                                              | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 PRs-bottom-route                                        | ok     | Open pull requests @ outside panes | combobox @ empty:1 | {"dir":"column","placed":true,"onAgents":true}                                            |
| AC-1 Browser-right                                           | ok     | URL @ browser:1:                   | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 Browser-bottom                                          | ok     | URL @ browser:1:                   | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 Dashboard-right                                         | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 Dashboard-right-route                                   | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true,"onAgents":true}                                               |
| AC-1 Dashboard-bottom                                        | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 Dashboard-bottom-route                                  | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true,"onAgents":true}                                            |
| AC-1 Cluster-right                                           | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true}                                                               |
| AC-1 Cluster-right-route                                     | ok     | body                               | combobox @ empty:1 | {"dir":"row","placed":true,"onAgents":true}                                               |
| AC-1 Cluster-bottom                                          | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true}                                                            |
| AC-1 Cluster-bottom-route                                    | ok     | body                               | combobox @ empty:1 | {"dir":"column","placed":true,"onAgents":true}                                            |
| AC-2 session-keyboard                                        | ok     |                                    |                    | {"panes":["18191bfa","553b5df9"],"stillEmpty":false}                                      |
| AC-2 view-keyboard                                           | ok     |                                    |                    | {"panes":["18191bfa","view:1:issues"],"stillEmpty":false}                                 |
| AC-2 browser-keyboard                                        | ok     |                                    |                    | {"panes":["18191bfa","browser:1:"],"stillEmpty":false,"urlFocused":true}                  |
| AC-2 agent-keyboard                                          | ok     |                                    |                    | {"composerOpen":true,"panes":["18191bfa","interactive-1796920856198"],"stillEmpty":false} |
| AC-2 session-mouse                                           | ok     |                                    |                    | {"panes":["18191bfa","553b5df9"],"stillEmpty":false}                                      |
| AC-2 view-mouse                                              | ok     |                                    |                    | {"panes":["18191bfa","view:1:issues"],"stillEmpty":false}                                 |
| AC-2 browser-mouse                                           | ok     |                                    |                    | {"panes":["18191bfa","browser:1:"],"stillEmpty":false,"urlFocused":true}                  |
| AC-2 agent-mouse                                             | ok     |                                    |                    | {"composerOpen":true,"panes":["18191bfa","interactive-1796920883835"],"stillEmpty":false} |
| AC-2 esc                                                     | ok     |                                    |                    | {"noMatch":1,"cleared":true,"closed":true}                                                |
| AC-5 web: "+" opens a focused address field, typed URL loads | ok     |                                    |                    | {"focus":"URL @ browser:1:","refused":1,"loaded":1,"tabTitle":1}                          |
| AC-5 web: address kept over a reload                         | ok     |                                    |                    | {"kept":1}                                                                                |

Console errors: 8

- Failed to load resource: the server responded with a status of 404 (Not Found)
- Failed to load resource: the server responded with a status of 404 (Not Found)
- Failed to load resource: the server responded with a status of 404 (Not Found)
- Failed to load resource: the server responded with a status of 404 (Not Found)
- Failed to load resource: the server responded with a status of 404 (Not Found)
- Failed to load resource: the server responded with a status of 404 (Not Found)
- Failed to load resource: the server responded with a status of 404 (Not Found)
- Failed to load resource: the server responded with a status of 404 (Not Found)
