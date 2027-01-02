# Funktionsliste Orkumo (A-164)

Geprüft in der gebauten App (gepackt für macOS arm64) mit eigenem Datenordner, echtem Claude Code 2.1.358 und
Oh My Pi gegen einen lokalen Modell-Ersatz und einer lokalen GitHub-Attrappe. „Vorher“ ist der Stand `f74c26b4`
(Orkumo) mit `d611988` (agents-ui), „jetzt“ der Branch `feat/alle-funktionen` beider Repos.

Nummern `K…` stehen im [Klickprotokoll](klickprotokoll.txt) und gehören zum Bild `bilder/klick-….jpg`, `A-…` sind
Abläufe im [Ablaufprotokoll](ablaeufe.txt), `V` ist die [Verlustmessung](verlust-nachher.txt) ([vorher](verlust-vorher.txt)).
Übersichtsbilder jeder Ansicht bei 1440 px und im schmalen Fenster (900 px) liegen unter `bilder/1440-….jpg` und
`bilder/schmal-….jpg`. In der Cluster-Ansicht ist der Name des Rechners überdeckt.

Stände: **läuft**, **halb** (tut nicht, was es zeigt, oder verliert etwas), **fehlt**, **überflüssig**.

## Agenten

| Funktion                                      | vorher                                                                                         | jetzt                                                                                                               | Beleg                                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Auftrag mit Claude Code starten               | halb: Der Chat blieb nach dem Start minutenlang leer oder zeigte „nicht gefunden“ (#354, #355) | läuft                                                                                                               | K01, `354-…jpg`, `355-…jpg`, A-issue |
| Chat mit Oh My Pi starten                     | halb: konnte einen Ordner vorschlagen, den der Server dann ablehnte                            | läuft                                                                                                               | K02, A-chat                          |
| Gescheiterter Start                           | halb: Grund stand nur kurz in einer Meldung                                                    | läuft: Grund bleibt im Dialog lesbar                                                                                | `omp-start-gescheitert-…jpg`         |
| Schritte der Unteragenten im Chat             | halb: fehlten (#356)                                                                           | läuft                                                                                                               | `356-…jpg`                           |
| Vorschau und Antwort ohne Öffnen (Peek)       | halb: Entwurf beim Schließen weg                                                               | läuft                                                                                                               | K03, V                               |
| Umbenennen                                    | fehlt: Der Menüpunkt tat in der gebauten App nichts                                            | läuft                                                                                                               | K04, V                               |
| Favorit, Anheften, Session-ID kopieren        | läuft                                                                                          | läuft                                                                                                               | K05, K06, K07                        |
| Suchen in Sitzungen und Verläufen             | läuft                                                                                          | läuft                                                                                                               | K08                                  |
| Gruppieren, Sortieren                         | läuft                                                                                          | läuft                                                                                                               | K09                                  |
| Filter, alle Gruppen falten                   | halb: „Collapse all groups“ öffnete die Gruppe des gewählten Agenten sofort wieder             | läuft                                                                                                               | K50, Test `railRevealFold`           |
| Leiste: laufende Server, offene Pull Requests | läuft                                                                                          | läuft                                                                                                               | K51                                  |
| Übersicht der Tastenkürzel                    | läuft                                                                                          | läuft                                                                                                               | K10                                  |
| Einstellungen der Ansicht                     | halb: Escape schloss den Dialog nicht                                                          | läuft                                                                                                               | K11                                  |
| Cloud-Sitzung per Adresse öffnen              | halb: Der Fehlertext blieb stehen, auch wenn das Feld leer war                                 | läuft; die Verbindung selbst braucht ein angemeldetes claude.ai und ist hier nur bis zur Prüfung der Adresse belegt | K12                                  |
| Terminal und Chat umschalten, Eingabe         | läuft                                                                                          | läuft                                                                                                               | K13, A-chat                          |
| Modell und Aufwand wählen, Nebenfrage (BTW)   | läuft                                                                                          | läuft                                                                                                               | K14, K15                             |
| Meldung und Zähler im Fenstertitel            | läuft                                                                                          | läuft                                                                                                               | K17                                  |
| Neu starten (Respawn)                         | läuft                                                                                          | läuft                                                                                                               | K18                                  |
| Beenden                                       | halb: Ein Auftrag mit offenem Tab lief weiter                                                  | läuft                                                                                                               | V, A-issue, K54                      |
| Löschen                                       | läuft                                                                                          | läuft                                                                                                               | K54                                  |
| `orkumo clear` und `orkumo stop`              | halb: Claude und Oh My Pi verhielten sich verschieden (#365)                                   | läuft                                                                                                               | `365-neu.txt`                        |
| Statusbericht je Sitzung                      | halb: Jede Sitzung konnte für jede andere berichten (#336)                                     | läuft                                                                                                               | `336-neu.txt`                        |
| Geteilte Ansicht                              | halb: brach unter Last mit „Too many agent operations“ ab                                      | läuft                                                                                                               | A-split                              |
| Neuer Tab nach dem Start                      | halb: konnte durch eine verspätete Listenantwort verschwinden                                  | läuft                                                                                                               | V, Test `sessionListOrder`           |
| Entwurf im Chat                               | halb: nach einem Neuladen direkt nach dem Start weg                                            | läuft                                                                                                               | V, Test `chatPaneMemory`             |
| General Director                              | läuft                                                                                          | läuft                                                                                                               | K19                                  |

## Board, Issues, Pull Requests

| Funktion                                 | vorher                                                      | jetzt                                                                      | Beleg                                                                                |
| ---------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Board ansehen, filtern                   | läuft                                                       | läuft                                                                      | K22                                                                                  |
| Status ändern, Karte ziehen              | läuft                                                       | läuft                                                                      | K23, K26                                                                             |
| Kommentar, Issue anlegen                 | läuft                                                       | läuft                                                                      | K24, K25                                                                             |
| Agent aus einem Issue starten            | läuft                                                       | läuft                                                                      | A-issue                                                                              |
| Bahnen: Parent issue, Repository, None   | läuft                                                       | läuft                                                                      | K52                                                                                  |
| Issues suchen und öffnen                 | läuft                                                       | läuft                                                                      | K27                                                                                  |
| Pull Requests sehen                      | halb: Ein neuer erschien erst nach Minuten                  | läuft: innerhalb von Sekunden                                              | A-issue                                                                              |
| Fehlertext bei nicht erreichbarem Server | halb: nannte nur den rohen Fehler des Browsers              | läuft: „the Orkumo server does not answer“, danach lädt die Ansicht wieder | K47, `bilder/offline-issues.jpg`, `bilder/offline-board.jpg`, Test `boardApiOffline` |
| Start ohne Antwort vom Schriftserver     | kaputt: das Fenster blieb leer, bis Google Fonts antwortete | läuft: die Schrift lädt erst nach dem Start                                | K48, Test `startOffline`                                                             |

## Code, Terminal, Browser

| Funktion                              | vorher                                                                                                     | jetzt | Beleg                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------- |
| VS Code für ein Projekt               | halb: startete je nach Umgebung nicht, nannte den Grund nicht, Stop beendete fremde Programme auf dem Port | läuft | K28, A-code, Test `codeServerProxy` |
| VS Code im Hintergrund                | halb: nahm beim Laden die Tastatur an sich, Getipptes ging verloren                                        | läuft | K29, Test `hiddenFrameFocus`        |
| Terminal im Ordner eines Agenten      | läuft                                                                                                      | läuft | A-code                              |
| Browser-Tab mit Breitenwahl           | läuft                                                                                                      | läuft | K16                                 |
| Link aus einer Sitzung öffnet daneben | läuft                                                                                                      | läuft | K45                                 |

## Kontext, Gerätenetz, Cockpit, Übersicht, Einstellungen

| Funktion                                                       | vorher                                                                                                                  | jetzt                                                                   | Beleg                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------ |
| Sprung Pull Request → Agent, → Code, daneben öffnen            | läuft                                                                                                                   | läuft                                                                   | K38 bis K41                    |
| Sprung Agent → Board, → Code                                   | läuft; das Board kennt einen neuen Pull Request erst nach seinem nächsten Abruf (höchstens 1 Minute) oder nach „Reload“ | läuft                                                                   | K42, K44                       |
| Issue → Agent → Pull Request → aufräumen                       | läuft                                                                                                                   | läuft                                                                   | A-issue                        |
| Cluster: Rechner sehen, zu seinen Agenten springen             | läuft                                                                                                                   | läuft                                                                   | K49, `bilder/1440-cluster.jpg` |
| Agenten eines zweiten Rechners                                 | halb: Markierung und Rolle landeten beim gleichnamigen Agenten des anderen Rechners (#364)                              | läuft                                                                   | `364-neu.txt`                  |
| Oh My Pi außerhalb von Orkumo, Marken nach `/new`              | halb (#366, #370)                                                                                                       | läuft                                                                   | `370-366.txt`                  |
| Status anderer Rechner lesen                                   | fehlt (#363)                                                                                                            | wartet auf Hape (E-492)                                                 | –                              |
| Cockpit: lesen, antworten, Leiste                              | läuft                                                                                                                   | läuft                                                                   | A-leitung, K32                 |
| Workflows: Gleis und Leitstand, Agentenkarte                   | läuft                                                                                                                   | läuft                                                                   | K30, K31, K53                  |
| Übersicht, Verbrauch                                           | läuft                                                                                                                   | läuft                                                                   | K20, K21                       |
| Systemanzeige (CPU, Speicher, Prozesse)                        | überflüssig: seit #202 bewusst entfernt, in README und auf der Landingpage noch versprochen                             | Versprechen entfernt                                                    | Commits `694174cd`, `6d3547f6` |
| „Pull Requests aller Projekte“                                 | halb: Die Liste umfasst die Repos der Agenten, die Landingpage versprach alle                                           | Text an die App angeglichen, Ausbau als Frage E-495                     | Commit `6d3547f6`              |
| Befehlspalette, Ansichten per Tastatur                         | läuft                                                                                                                   | läuft                                                                   | K33, K34                       |
| Projektordner verwalten                                        | läuft                                                                                                                   | läuft                                                                   | K35, K36                       |
| Schutz: gefährliche Schalter und Ordner außerhalb der Projekte | läuft: abgelehnt, nichts startet                                                                                        | läuft                                                                   | K46                            |
| Einstellungen per Tastatur                                     | halb: Das Panel bekam keinen Fokus und schloss nicht mit Escape                                                         | läuft                                                                   | K37, Test `adminPanelKeys`     |
| Absturz einer Ansicht oder eines Moduls                        | halb: Das ganze Fenster war weg                                                                                         | läuft: nur der betroffene Teil hält an, mit Grund und „Open again“      | `absturz.txt`, `absturz-…jpg`  |
| „Show Workflows“ im Agentenmenü                                | halb: auch für Agenten ohne Workflow anklickbar, die Ansicht blieb dann leer                                            | läuft: nur für Agenten, die ein Workflow gestartet hat, führt zur Karte | K43, Test `scopedModeMenu`     |

## Offene Mängel

Beim Prüfen gefunden, nicht behoben, weil keiner den Alltag blockiert:

- VS Code wird nur an einer offenen Verbindung erkannt: Ein fremdes Programm auf demselben Port gilt als Editor.
- Im schmalen Fenster bricht die Werkzeugleiste der Agentenliste um; im Startdialog für Claude rutscht „Dispatch“ in eine zweite Zeile.
- Der Hinweis nach „Mark as orchestrator“ nennt bei Agenten eines anderen Rechners einen Pfad dieses Rechners.
- Nach dem Umbau einer geteilten Ansicht bleiben zusätzliche `claude attach`-Prozesse bis zum Ende des Auftrags offen.

## Nicht geprüft

Diese Funktionen sind sichtbar, aber nicht bis zum Ende benutzt:

- Cloud-Sitzungen über die Adressprüfung hinaus: blockiert: Zugang oder Schlüssel fehlt (Anmeldung bei claude.ai).
- GO in den Workflows und „Set up Tailscale sharing“: blockiert: wartet auf Hape (würden echte Abläufe oder das echte Gerätenetz ändern).
- Schreiben bei GitHub: lief gegen die Attrappe, damit keine echten Issues entstehen.
- Linux-Pakete: gebaut wird in der CI, geklickt wurde nur auf macOS.
