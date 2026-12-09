# AC-4/AC-5: Thread-Steuerung ohne horizontale Thread-Tabs

- PASS setting off: no horizontal thread tab row
- PASS setting off, wide pane: controls in the thread list head (list-head)
- PASS mouse: "All threads" opens the full thread list
- PASS mouse: + opens the new-thread menu
- PASS mouse: toggle hides the list, controls move to the pane header (pane-header)
- PASS mouse: toggle in the pane header shows the list again
- PASS shortcut Meta+Alt+B hides and shows the thread list
- PASS shortcut Meta+Alt+N: composer targets a new thread ("To: Main" -> "To: New thread")
- PASS setting off, narrow pane: controls in the pane header, no tab row (pane-header)
- PASS setting on: the horizontal thread tab row shows
- PASS setting on survives a reload
- PASS setting off again: row gone, also after a reload
