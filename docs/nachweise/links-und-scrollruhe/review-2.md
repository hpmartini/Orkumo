# Review, Runde 2 (Codex)

Runde 2 am aktuellen Stand geprüft, agents-ui `b3e4ba6` und Orkumo `76515c00`. Keine Dateien geändert.

| AC   | Urteil        | Begründung                                                                                                                                                                                                                                         |
| ---- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | Nicht erfüllt | Das App-Protokoll belegt 56 erfolgreiche Prüfungen mit aufgezeichneten Aufrufen. Relative Ordner mit Leerzeichen werden weiterhin falsch erkannt. Für TypeScript übergeht der Systemweg die Dateizuordnung.                                        |
| AC-2 | Nicht erfüllt | Das Protokoll belegt die Fehlermeldung für einen fehlenden absoluten Pfad, die Ablehnung von `smb://` und Finder-Aufrufe für Skripte. Gesperrte Schemata ohne `//` bleiben im Klartext stumm.                                                      |
| AC-3 | Erfüllt       | Die Vorher-Nachher-Messung benennt die Auslöser und zählt die Neuaufbauten. Beim Verbindungsabriss und Serverneustart sinkt die Zahl auf null.                                                                                                     |
| AC-4 | Nicht prüfbar | Der Nachher-Lauf belegt für 1.100 Absätze und eine neu angehängte Runde keine verlorenen DOM-Knoten. Die CSV enthält auch Werte ohne Messung des gezeichneten Bildes. Die GIFs zeigen den Verbindungsabriss.                                       |
| AC-5 | Nicht prüfbar | Die protokollierten Bild- und Nachladeproben zeigen stabile Stichproben. Beim Nachladen wächst der Verlauf von 44 auf 80 Zeilen bei 1 px gemeldeter Abweichung. Für die durchgehend sichtbare Leseposition greift dieselbe Messlücke wie bei AC-4. |
| AC-6 | Nicht prüfbar | Beide PRs, Build, Typprüfung und Vorschau-HTTP-200 sind dokumentiert. Der aktuelle PR- und Vorschauzustand blieb ungeprüft. Der bekannte `ptyFds`-Fehler ist im Bericht separat ausgewiesen.                                                       |

- [major] [agents-ui/src/utils/textLinks.ts:98], `docs/Mein Büro` wird beim Klick auf `Mein` als `docs/Mein` aufgelöst. Auf `Büro` wird kein Ziel erkannt. Im Parser reproduziert.
- [major] [agents-ui/src/utils/textLinks.ts:26], die Schema-Korrektur erkennt im Klartext nur `://` und `mailto:`. Cmd- oder Mittelklick auf `data:text/plain,Hallo` löst keine Ablehnungsmeldung aus. Im Parser reproduziert.
- [major] [Orkumo/server/services/fileOpenRoutes.js:202], der neue `.ts`-Sonderweg umgeht die macOS-Dateizuordnung. Ist beispielsweise Xcode als Standard für `.ts` eingestellt und VS Code installiert, öffnet Cmd- oder Mittelklick auf eine TypeScript-Datei trotzdem VS Code.
- [major] [agents-ui/src/components/AgentsView/Chat/ChatPane.tsx:552], die Wiederverbindung ersetzt den sichtbaren Verlauf weiterhin, wenn alle vier Abrufversuche für eine benötigte Seite fehlschlagen. Auslöser ist ein Reconnect ohne Überlappung bei vorübergehend anhaltenden Fehlern des History-Endpunkts.
- [major] [agents-ui/src/components/AgentsView/Chat/ChatPane.tsx:623], nach einem Sitzungswechsel blockiert die alte Anfrage das automatische Nachladen der neuen Sitzung. Liegt deren kurzer Verlauf schon vor, wenn die alte Antwort eintrifft und verworfen wird, startet nach Freigabe der Sperre kein neuer Abruf.
- [major] [Orkumo/scripts/review/ansicht-e2e.cjs:216], fehlt beim Auslesen ein `IntersectionObserver`-Messwert, fließen aktuelle DOM-Koordinaten in die Auswertung ein. Die Bestehensprüfung akzeptiert solche Stichproben und die CSV verwirft die Kennzeichnung `painted`. Damit ist die behauptete Messung je gezeichnetem Bild nicht belegt.
- [minor] [Orkumo/NACHWEISE.md:12], für die alte Fassung mit sechsfach gebremster CPU nennt der Bericht 12 bestandene und 4 fehlgeschlagene Fälle. Das verlinkte Protokoll zählt 10 bestandene und 6 fehlgeschlagene Fälle.

**Prüfung:** Beide `git diff --check` sowie `node --check` und `bash -n` für die geänderten Skripte waren sauber. Der Parservergleich per `node -e` bestätigte die Linkbefunde. `awk` zählte 56 App-PASS und die Ergebnisse der Messprotokolle. `vitest run --configLoader runner --no-cache` für die drei geänderten agents-ui-Suiten brach mit `EPERM` beim Anlegen eines temporären Verzeichnisses ab, bevor Tests liefen. App, Browser und Vorschau wurden nicht erneut ausgeführt.

0 blocker, 6 major, 1 minor.
