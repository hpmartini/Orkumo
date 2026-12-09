# Kopfbereich: Funktionsinventar vorher/nachher (AC-2) und Hierarchie (AC-4)

Nichts entfällt. „schmal“ = Pane < 640 px (agents-ui `NARROW_PANE`, wie bisher für den Umbruch);
„2xl“ = Fenster ≥ 1536 px. Belege: `nachher/<breite>-*.png`, Menüs `nachher/states-menu-*.png`,
Tests in Klammern.

## Inventar

| Zeile          | Funktion                                             | Vorher                             | Nachher                                                                                                    |
| -------------- | ---------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| TitleBar       | Kontext wählen (Tab)                                 | Tab, Rest per Scroll-Pfeil         | Tab; was nicht passt → „+N ▾“-Menü, aktiver Kontext bleibt am Button benannt (`contextTabs.test.tsx`)      |
| TitleBar       | Kontexte sortieren (Drag) / bearbeiten (Doppelklick) | Tab (versteckte per Scroll)        | sichtbare Tabs unverändert; im „+N“-Menü je Kontext ✎ Bearbeiten und « nach vorn (`contextTabs.test.tsx`)  |
| TitleBar       | Nach Projektordner gruppieren                        | Button (bei 1024/1280 außer Sicht) | Button, immer sichtbar                                                                                     |
| TitleBar       | Neuer Kontext                                        | Button (bei 1024/1280 außer Sicht) | Button, immer sichtbar                                                                                     |
| TitleBar       | Main, Suche ⌘P                                       | Button                             | unverändert                                                                                                |
| Agents-Leiste  | New task (+ Menü)                                    | Button                             | unverändert                                                                                                |
| Agents-Leiste  | Zähler (wartend, arbeitend, …, PRs, Server)          | sichtbar                           | unverändert sichtbar                                                                                       |
| Agents-Leiste  | Fokus-Hinweis „Keys: … F6“                           | sichtbar                           | ab 2xl sichtbar, darunter nur für Screenreader (`sr-only`); F6 wirkt immer; Tasten im Menü „Shortcuts (?)“ |
| Agents-Leiste  | Modell/Effort/Permission/cwd                         | sichtbar                           | ab 2xl sichtbar; sonst erste Zeile im ⋯-Menü (öffnet Einstellungen)                                        |
| Agents-Leiste  | `{}` JSON kopieren                                   | Icon                               | ⋯ „Copy `claude agents --json --all`“ (`agentsViewMinimal.test.tsx`)                                       |
| Agents-Leiste  | Refresh                                              | Icon                               | ⋯ „Refresh“; Laden zeigt Spinner in der Leiste                                                             |
| Agents-Leiste  | Einstellungen                                        | Icon                               | ⋯ „Dispatch defaults & settings“                                                                           |
| Agents-Leiste  | Hilfe/Tastenkürzel                                   | Icon                               | ⋯ „Shortcuts (?)“; `?` wirkt weiter                                                                        |
| Agents-Leiste  | skipPermissions-, Reconnecting-Warnung               | sichtbar                           | unverändert sichtbar                                                                                       |
| Workspace-Tabs | Name, Session-Id, Schließen, Split                   | Id verdrängt Namen                 | Name zuerst, Id kürzt zuerst (voll im Tooltip)                                                             |
| Pane-Kopf      | Name, Rolle, Zustand                                 | Text                               | Text; schmal: Zustand als Icon mit Label/Tooltip                                                           |
| Pane-Kopf      | Show in Status (Host)                                | Icon + Text                        | breit unverändert; schmal Icon, Text in aria-label/Tooltip (`paneModeActions.test.tsx`)                    |
| Pane-Kopf      | Inbox n/m (Host)                                     | Icon + „Inbox“ + Zahl              | breit unverändert; schmal Icon + Zahl, „Inbox …“ in aria-label (`paneMailbox.test.tsx`)                    |
| Pane-Kopf      | Schritte, nur Prompts, Terminal, eigener Tab         | Buttons                            | breit Buttons; schmal im ⋯-Menü der Pane (`paneActions.test.tsx`), wie die Terminal-Pane                   |
| Pane-Kopf      | ⋯ (cwd, Modell, Handoff+Reset), Stop, Schließen      | Buttons                            | unverändert                                                                                                |
| Thread-Leiste  | Main, Thread-Tabs                                    | Tabs, Scrollleiste                 | Tabs kürzen statt zu scrollen; Rest in „All threads“ (`threadTabsFit.test.tsx`)                            |
| Thread-Leiste  | All threads (n)                                      | Text                               | breit Text; schmal nur Zahl, Text in Label/Tooltip                                                         |
| Thread-Leiste  | Neuer Thread, Layout-Schalter                        | Buttons                            | unverändert                                                                                                |
| Thread-Leiste  | Laden/Fehler + Try again                             | Zeile                              | unverändert (`nachher/states-laden.png`, `states-fehler.png`)                                              |

## Hierarchie: immer sichtbar vs. Menü

Regel: sichtbar bleibt, was **Zustand meldet** oder **pro Minute gebraucht** wird; ins Menü geht, was
**selten** oder **nur Info** ist. Gleiches Muster wie die bestehende Konvention (`PaneMenu`: „actions that
are rarely needed, or that a narrow pane has no room for as buttons“; Terminal-Pane faltet schon).

- Immer sichtbar: aktiver Kontext (notfalls am „+N“-Button), Neuer Kontext, Suche, New task, Zähler
  (Hauptsignal „wartet auf dich“), Warnungen, Pane-Name + Zustand, Host-Buttons (Status, Inbox mit Zahl),
  Stop, Schließen, Main-Tab, offener Thread.
- Icon statt Text bei Platzmangel: Host-Buttons, Zustand, „All threads“ – Zahl bleibt, Wort im Label.
- Menü: JSON kopieren, Refresh, Einstellungen, Shortcuts (selten); Ansichtsschalter der Pane bei schmaler
  Pane (Modus, nicht Aktion pro Minute); überzählige Kontexte/Threads (Priority+).
- Nur breit (2xl): Fokus-Hinweis und Modell – Info ohne Handlung, sonst im Menü.
- Inbox-Eintrag (#394): Ort, Datenquelle, Zähler, Klick unverändert; nur in schmaler Pane entfällt das
  Wort „Inbox“ sichtbar (bleibt Label). Annahme: zählt als „unverändert“, da sonst der Kopf bei 1024–1600
  Split nicht einzeilig bleibt.
