# Ohne Kontexte: Funktionsinventar vorher/nachher (AC-6)

Vorher = main e75c0bd + agents-ui v0.4.72 (Belege `vorher/`). Nachher = Branch `feat/ohne-kontexte`
(Belege `nachher/`, `threads/`). „Liste“ = senkrechte Thread-Liste neben dem Chat (Pane ≥ 760 px,
agents-ui `SIDE_LIST_PANE`). Tests in Klammern.

## Entfällt (Kontext-Funktion, Vertrag)

| Funktion                                                                            | Vorher                                      | Nachher                                                                                                               |
| ----------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Kontext-Tabs (All / Websites / …), wählen, sortieren, „+N“-Menü, Gruppieren, Neu, ✎ | Titelleiste                                 | entfällt; an ihrer Stelle die Agent-Tabs                                                                              |
| Kontext-Dialog (Projekte, Board-Filter)                                             | Doppelklick/✎/+                             | entfällt                                                                                                              |
| Cmd+1…9 „Go to context n“                                                           | Tastenkürzel                                | entfällt mit den Kontexten (Kürzel war nur Kontextwechsel); Annahme A2                                                |
| Palette „Switch to context: …“, „New context“                                       | Befehlspalette                              | entfällt                                                                                                              |
| Kontext-Dashboard (Roboter, `/dashboard?scope=context`)                             | Roboter-Button im Agents-Kopf               | entfällt; Rakete = Dashboard                                                                                          |
| Pro Kontext geparkte Favoriten, Board-Slices, Agent-Tabs, Route, Browser-URL        | settings `contextState` + localStorage      | eine Ansicht; der zuletzt aktive Stand bleibt, die geparkten liegen im Backup `settings.json.bak-<zeit>` (Annahme A1) |
| Board/Issues/Code/Palette-Projekte auf Kontext gefiltert                            | `contextFilter`, `?context=`, `contextApps` | alle Projekte (wie bisher im Kontext „All“)                                                                           |

## Bleibt, neuer Ort

| Funktion                                         | Vorher                                       | Nachher                                                                                                                                                                                                                                   |
| ------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent-Tabs: wählen, Name/Id, Split, Schließen    | Tab-Leiste über dem Workspace                | Titelleiste neben der Rakete (Portal `tabsOutlet`, `paneActions.test.tsx`); Klick aus Board/Issues/… öffnet `/agents`                                                                                                                     |
| Agent-Tabs „+N ▾“ (alle Tabs, versteckte)        | rechts in der Tab-Leiste (Streifen scrollte) | rechts der Tabs in der Titelleiste; Priority+: nur ganze Tabs, aktiver immer ganz, Rest im Menü, kein Scrollen (`useAgentWorkspace.test.ts`, `nachher/check.md`); Menü klappt unter der Leiste auf (`nachher/states-menu-agent-tabs.png`) |
| Pane-Layout (Spalten/Zeilen/Raster) bei Split    | Tab-Leiste                                   | Titelleiste hinter den Tabs                                                                                                                                                                                                               |
| Neuer Thread `+`                                 | Thread-Tab-Leiste                            | Kopf der Thread-Liste; ohne Liste (schmal/ausgeblendet) im Pane-Kopf; neu Cmd/Ctrl+Alt+N (`chatPane.test.tsx`, `threads/1-…`, `3-…`, `5-…`)                                                                                               |
| Listen-Schalter (Liste zeigen/ausblenden)        | Thread-Tab-Leiste                            | Kopf der Liste bzw. Pane-Kopf; neu Cmd/Ctrl+Alt+B (`threads/4-…`)                                                                                                                                                                         |
| „All threads (n)“ (Suche, geschlossene, Status)  | Thread-Tab-Leiste                            | Kopf der Liste bzw. Pane-Kopf (`threads/2-…`)                                                                                                                                                                                             |
| Thread umbenennen / schließen / Show in Status   | Tab: Doppelklick, Kontextmenü, ⋯             | Zeile der Liste: Kontextmenü und ⋯; ohne Liste in „All threads“ je Zeile ⋯ (`chatPane.test.tsx`)                                                                                                                                          |
| Thread-Zustand (Frage, keine Antwort, ungelesen) | Tab-Marke                                    | Marke in der Listenzeile (unverändert)                                                                                                                                                                                                    |
| Laden / Fehler + Try again der Threads           | Thread-Tab-Leiste                            | in den Thread-Steuerelementen (Listenkopf bzw. Pane-Kopf) (`nachher/states-laden.png`, `states-fehler.png`)                                                                                                                               |
| Horizontale Thread-Tabs                          | immer                                        | nur mit Einstellung „Chat: horizontal thread tabs“ (Standard aus), dann wie vorher (`threads/7-…`–`11-…`)                                                                                                                                 |
| Rakete → Dashboard                               | „Dashboard (all contexts)“                   | „Dashboard“                                                                                                                                                                                                                               |
| Node-Version je Projekt (Dashboard-Karte)        | nur im Kontext-Dashboard                     | im Dashboard für alle Projekte                                                                                                                                                                                                            |
| Main, Suche ⌘P, Befehlspalette, übrige Kürzel    | Titelleiste / global                         | unverändert                                                                                                                                                                                                                               |

Annahme A1 (benannt): Beim ersten Start entfernt der Server `contexts`, `activeContextId`,
`contextState` aus `settings.json` nach einer Byte-Kopie (`settings.json.bak-<zeit>`). Favoriten,
Board-Slices und Agent-Tabs des zuletzt aktiven Kontexts bleiben (sie lagen schon oben bzw. im
localStorage); die anderer Kontexte werden nicht übernommen, nur gesichert. Agents, PTYs, Panes und
Threads liegen nicht in diesen Feldern und bleiben (Beleg AC-2).

Annahme A2 (benannt, Entscheidung Hape): Cmd+1…9 entfällt, statt auf „Agent-Tab n“ umgelegt zu
werden. Grund: der Vertrag verlangt nur das Entfernen der Kontexte; eine neue Belegung wäre ein neues
Kürzel. Option: Cmd+1…9 → Agent-Tab n (klein, in agents-ui).
