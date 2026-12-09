# kopf-states.cjs auf agents-ui 3859407 (vor dem Fix), 2026-12-09T22:32:22Z

# Kopfbereich: Zustände und Menüs

- PASS error: a failed poll shows the failure with "Try again", the last list stays (forced 500)
- FAIL error: pane header at 1280 without split, list hidden: off-screen: "Pane actions"; off-screen: "Close Release 4.2 orchestrator"
- PASS error: the thread list shows the failure card
- PASS loading: "Try again" shows the loading row while the route is late (8 s delay)
- FAIL loading: pane header off-screen: "Pane actions"; off-screen: "Close Release 4.2 orchestrator"
- PASS empty: no pane open, 0 pane headers
- PASS title bar "All tabs" lists 7 agent tabs below the bar (y=43): Checkout refactorhidden, Changelog drafthidden, Dependency audithidden, Docs migrationhidden, Webhook test on CIvisible, Index tuningvisible, Release 4.2 orchestrator + Pricing page copyactive
- PASS bar menu: model default | Dispatch defaults & settings | Shortcuts (?) | Refresh | Copy `claude agents --json --all`
- PASS narrow pane menu: Show thinking and tool calls | Show only my prompts | Terminal view | Move to its own tab | /Users/Shared/orkumo-demo/ohne/data/orchestrator | claude-opus-5-5 | Handoff + Reset
