# Tastenkürzel: Konfliktliste (AC-4)

Neue Aktionen und ihre Defaults (`types.ts`):

| Aktion                            | macOS | Windows/Linux                       |
| --------------------------------- | ----- | ----------------------------------- |
| `splitRight` Split nebeneinander  | ⌘D    | Ctrl+D                              |
| `splitDown` Split untereinander   | ⌘⇧D   | Ctrl+Shift+D                        |
| `newBrowserTab` Neuer Browser-Tab | ⌘T    | Ctrl+Shift+T (Ctrl+T ist Rail: pin) |

Geprüft gegen `RESERVED_CHORDS` (`utils/shortcutConflicts.ts`: Electron-Menü, Palette, Suche, Agent-Tabs ⌘1–9, Modi Ctrl+1–9, Rail, Terminal, Composer, Browser-Navigation) und gegen alle anderen Orkumo-Kürzel. Test: `test/shortcutConflicts.test.ts` (keine Kollision der Defaults auf beiden Plattformen).

Bewusst geteilte Tasten (nur bei Fokus im jeweiligen Ziel, Orkumo lässt sie dort durch):

| Taste                | Anderer Besitzer                      | Verhalten                             |
| -------------------- | ------------------------------------- | ------------------------------------- |
| ⌘D / Ctrl+D          | VS Code (Web-IDE): nächstes Vorkommen | Fokus im Editor: VS Code; sonst Split |
| ⌘⇧D / Ctrl+Shift+D   | VS Code: Run and Debug                | dito                                  |
| ⌘T                   | VS Code: Symbol im Workspace          | dito                                  |
| Ctrl+D (nicht macOS) | Terminal: Ende der Eingabe (EOF)      | Fokus im Terminal: Terminal           |

Kein stilles Überschreiben:

- Settings → Shortcuts: belegte Taste wird abgelehnt (`role=alert`, „Already used by …“), Aufnahme läuft weiter; nur fokus-geteilte Tasten werden mit Hinweis (`role=status`) angenommen.
- Palette (⌘P) und Modi (Ctrl+1–9) lassen Tasten im Recorder durch, damit er sie als belegt melden kann (`test/commandPaletteShortcut.test.tsx`, `test/ModeSwitcher.test.tsx`).
- Web-Build im Browser: ⌘T / Ctrl+T gehört dem Browser selbst und kommt nicht bei der Seite an; dort gilt das „+“ in der Tab-Leiste oder ein eigenes Kürzel.
- Nativer Browser-View (Electron) schluckt Tasten: die konfigurierten ⌘/Ctrl-Kürzel werden aus `before-input-event` an die App weitergereicht (`electron/browserViewNav.js`, `test/browserViewNav.test.js`).
