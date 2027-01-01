# Funktionsliste Orkumo (A-164)

Geprüft in der gebauten App (gepackt für macOS arm64) mit eigenem Datenordner, echtem Claude Code 2.1.358 und
Oh My Pi gegen einen lokalen Modell-Ersatz und einer lokalen GitHub-Attrappe. „Vorher“ ist der Stand `f74c26b4`
(Orkumo) mit `d611988` (agents-ui), „jetzt“ der Branch `feat/alle-funktionen` beider Repos.

Nummern `K…` stehen im [Klickprotokoll](klickprotokoll.txt) und gehören zum Bild `bilder/klick-….jpg`, `A-…` sind
Abläufe im [Ablaufprotokoll](ablaeufe.txt), `V` ist die [Verlustmessung](verlust-nachher.txt) ([vorher](verlust-vorher.txt)).
Übersichtsbilder jeder Ansicht bei 1440 px und im schmalen Fenster (900 px) liegen unter `bilder/1440-….jpg` und
`bilder/schmal-….jpg`. Die Cluster-Ansicht fehlt dort, weil sie den Namen des echten Rechners zeigt.

Stände: **läuft**, **halb** (tut nicht, was es zeigt, oder verliert etwas), **fehlt**, **überflüssig**.

## Agenten

| Funktion                                    | vorher                                                                                         | jetzt                                                                                                               | Beleg                                |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Auftrag mit Claude Code starten             | halb: Der Chat blieb nach dem Start minutenlang leer oder zeigte „nicht gefunden“ (#354, #355) | läuft                                                                                                               | K01, `354-…jpg`, `355-…jpg`, A-issue |
| Chat mit Oh My Pi starten                   | halb: konnte einen Ordner vorschlagen, den der Server dann ablehnte                            | läuft                                                                                                               | K02, A-chat                          |
| Gescheiterter Start                         | halb: Grund stand nur kurz in einer Meldung                                                    | läuft: Grund bleibt im Dialog lesbar                                                                                | `omp-start-gescheitert-…jpg`         |
| Schritte der Unteragenten im Chat           | halb: fehlten (#356)                                                                           | läuft                                                                                                               | `356-…jpg`                           |
| Vorschau und Antwort ohne Öffnen (Peek)     | halb: Entwurf beim Schließen weg                                                               | läuft                                                                                                               | K03, V                               |
| Umbenennen                                  | fehlt: Der Menüpunkt tat in der gebauten App nichts                                            | läuft                                                                                                               | K04, V                               |
| Favorit, Anheften, Session-ID kopieren      | läuft                                                                                          | läuft                                                                                                               | K05, K06, K07                        |
| Suchen in Sitzungen und Verläufen           | läuft                                                                                          | läuft                                                                                                               | K08                                  |
| Gruppieren, Sortieren                       | läuft                                                                                          | läuft                                                                                                               | K09                                  |
| Übersicht der Tastenkürzel                  | läuft                                                                                          | läuft                                                                                                               | K10                                  |
| Einstellungen der Ansicht                   | halb: Escape schloss den Dialog nicht                                                          | läuft                                                                                                               | K11                                  |
| Cloud-Sitzung per Adresse öffnen            | halb: Der Fehlertext blieb stehen, auch wenn das Feld leer war                                 | läuft; die Verbindung selbst braucht ein angemeldetes claude.ai und ist hier nur bis zur Prüfung der Adresse belegt | K12                                  |
| Terminal und Chat umschalten, Eingabe       | läuft                                                                                          | läuft                                                                                                               | K13, A-chat                          |
| Modell und Aufwand wählen, Nebenfrage (BTW) | läuft                                                                                          | läuft                                                                                                               | K14, K15                             |
| Meldung und Zähler im Fenstertitel          | läuft                                                                                          | läuft                                                                                                               | K17                                  |
| Neu starten (Respawn)                       | läuft                                                                                          | läuft                                                                                                               | K18                                  |
| Beenden                                     | halb: Ein Auftrag mit offenem Tab lief weiter                                                  | läuft                                                                                                               | V, A-issue, K38                      |
| Löschen                                     | läuft                                                                                          | läuft                                                                                                               | K38                                  |
| `orkumo clear` und `orkumo stop`            | halb: Claude und Oh My Pi verhielten sich verschieden (#365)                                   | läuft                                                                                                               | `365-neu.txt`                        |
| Statusbericht je Sitzung                    | halb: Jede Sitzung konnte für jede andere berichten (#336)                                     | läuft                                                                                                               | `336-neu.txt`                        |
| Geteilte Ansicht                            | halb: brach unter Last mit „Too many agent operations“ ab                                      | läuft                                                                                                               | A-split                              |
| Neuer Tab nach dem Start                    | halb: konnte durch eine verspätete Listenantwort verschwinden                                  | läuft                                                                                                               | V, Test `sessionListOrder`           |
| Entwurf im Chat                             | halb: nach einem Neuladen direkt nach dem Start weg                                            | läuft                                                                                                               | V, Test `chatPaneMemory`             |
| General Director                            | läuft                                                                                          | läuft                                                                                                               | K19                                  |

## Board, Issues, Pull Requests

| Funktion                                 | vorher                                     | jetzt                         | Beleg                  |
| ---------------------------------------- | ------------------------------------------ | ----------------------------- | ---------------------- |
| Board ansehen, filtern                   | läuft                                      | läuft                         | K22                    |
| Status ändern, Karte ziehen              | läuft                                      | läuft                         | K23, K26               |
| Kommentar, Issue anlegen                 | läuft                                      | läuft                         | K24, K25               |
| Agent aus einem Issue starten            | läuft                                      | läuft                         | A-issue                |
| Issues suchen und öffnen                 | läuft                                      | läuft                         | K27                    |
| Pull Requests sehen                      | halb: Ein neuer erschien erst nach Minuten | läuft: innerhalb von Sekunden | A-issue                |
| Fehlertext bei nicht erreichbarem Server | halb: „Failed to fetch“                    | läuft: nennt den Server       | Test `boardApiOffline` |

## Code, Terminal, Browser

| Funktion                         | vorher                                                                                                     | jetzt | Beleg                               |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------- |
| VS Code für ein Projekt          | halb: startete je nach Umgebung nicht, nannte den Grund nicht, Stop beendete fremde Programme auf dem Port | läuft | K28, A-code, Test `codeServerProxy` |
| VS Code im Hintergrund           | halb: nahm beim Laden die Tastatur an sich, Getipptes ging verloren                                        | läuft | K29, Test `hiddenFrameFocus`        |
| Terminal im Ordner eines Agenten | läuft                                                                                                      | läuft | A-code                              |
| Browser-Tab mit Breitenwahl      | läuft                                                                                                      | läuft | K16                                 |

## Kontext, Gerätenetz, Cockpit, Übersicht, Einstellungen

| Funktion                                          | vorher                                                                                      | jetzt                                                              | Beleg                          |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------ |
| Issue ↔ Agent ↔ Worktree ↔ PR ↔ Code              | läuft                                                                                       | läuft                                                              | A-issue, A-code                |
| Agenten eines zweiten Rechners                    | halb: Markierung und Rolle landeten beim gleichnamigen Agenten des anderen Rechners (#364)  | läuft                                                              | `364-neu.txt`                  |
| Oh My Pi außerhalb von Orkumo, Marken nach `/new` | halb (#366, #370)                                                                           | läuft                                                              | `370-366.txt`                  |
| Status anderer Rechner lesen                      | fehlt (#363)                                                                                | wartet auf Hape (E-492)                                            | –                              |
| Cockpit: lesen, antworten, Leiste                 | läuft                                                                                       | läuft                                                              | A-leitung, K32                 |
| Workflows, Agentenkarte                           | läuft                                                                                       | läuft                                                              | K30, K31                       |
| Übersicht, Verbrauch                              | läuft                                                                                       | läuft                                                              | K20, K21                       |
| Systemanzeige (CPU, Speicher, Prozesse)           | überflüssig: seit #202 bewusst entfernt, in README und auf der Landingpage noch versprochen | Versprechen entfernt                                               | Commits `694174cd`, `6d3547f6` |
| „Pull Requests aller Projekte“                    | halb: Die Liste umfasst die Repos der Agenten, die Landingpage versprach alle               | Text an die App angeglichen, Ausbau als Vorschlag 1                | Commit `6d3547f6`              |
| Befehlspalette, Ansichten per Tastatur            | läuft                                                                                       | läuft                                                              | K33, K34                       |
| Projektordner verwalten                           | läuft                                                                                       | läuft                                                              | K35, K36                       |
| Einstellungen per Tastatur                        | halb: Das Panel bekam keinen Fokus und schloss nicht mit Escape                             | läuft                                                              | K37, Test `adminPanelKeys`     |
| Absturz einer Ansicht oder eines Moduls           | halb: Das ganze Fenster war weg                                                             | läuft: nur der betroffene Teil hält an, mit Grund und „Open again“ | `absturz.txt`, `absturz-…jpg`  |

## Nicht geprüft

- Cloud-Sitzungen über die Adressprüfung hinaus: brauchen eine Anmeldung bei claude.ai.
- Linux-Pakete: gebaut wird in der CI, geklickt wurde nur auf macOS.
- Das echte GitHub: Alle Schreibwege liefen gegen die Attrappe, damit keine echten Issues entstehen.
