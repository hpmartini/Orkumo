# Review Runde 1 (Codex)

Geprüfter Stand: agents-ui `2bfe369`, Orkumo `0e900f28`.

Runde 1 von 2. Die Messung belegt weniger Neuaufbauten beim Wiederverbinden. Dateiaufrufe, der Verlauf nach Verbindungsabbrüchen und die Abnahmenachweise haben offene Befunde.

| AC   | Urteil        | Begründung                                                                                                                                                                                                                                                                                                              |
| ---- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | Nicht erfüllt | Das lokale App-Protokoll enthält 51 erfolgreiche Prüfungen mit aufgezeichneten Systemaufrufen. Relative Ordner wie `docs/bilder` werden als Klartext übergangen, und ein Klick in den hinteren Teil eines absoluten Pfads mit Leerzeichen kann beim falschen Ziel landen. `textLinks.ts`                                |
| AC-2 | Nicht erfüllt | Die Tests decken mehrere Fehlermeldungen und Finder-Aufrufe ab. Gesperrte Schemata im Klartext bleiben stumm, der Editorpfad übergeht die Finder-Regel für ausführbare Dateien, und zwischen Dateiprüfung und Systemaufruf kann sich das Ziel ändern. `textLinks.ts`, `fileOpenRoutes.js`                               |
| AC-3 | Erfüllt       | Das Vorher-Nachher-Protokoll benennt Verbindungsabriss, Serverneustart und Split und zählt die neu aufgebauten Zeilen. Beim Split bleiben es 40. `NACHWEISE.md`                                                                                                                                                         |
| AC-4 | Nicht prüfbar | Der Bericht zählt 1.100 Textblöcke in 40 dargestellten Zeilen. Die Einzelpositionen je Bild fehlen im Diff, und die GIFs zeigen den Verbindungsabriss. Der Fall „neue Nachricht“ ergänzt eine bestehende Antwortgruppe, ohne eine neue Zeile einzufügen. `Messprotokoll`, `Browserprüfung`                              |
| AC-5 | Erfüllt       | Für spät geladene Bilder sind beide Lesepositionen geprüft. Beim Nachladen wächst die Ansicht von 40 auf 80 Zeilen, während die gemessene Leserzeile innerhalb von 1 px bleibt. `Messprotokoll`, `Nachladefall`                                                                                                         |
| AC-6 | Nicht erfüllt | Der Gesamtlauf in agents-ui hatte einen Timeout. Der Einzeltest wurde danach grün. Orkumo führt den vertraglich bekannten, sachfremden `ptyFds`-Fehler getrennt auf. Typen, Build und Vorschau-HTTP-200 sind dokumentiert. Aktueller PR- und Vorschauzustand wurden in diesem Review nicht live geprüft. `NACHWEISE.md` |

### Befunde

- [blocker] `fileOpenRoutes.js:185`, beim Öffnen mit Zeilenangabe liegt eine asynchrone Launch-Services-Abfrage zwischen Prüfung und Öffnen. Wird der geprüfte Pfad in dieser Zeit ausgetauscht, kann `open` ein ungeprüftes Ziel außerhalb der erlaubten Verzeichnisse oder eine ausführbare Datei erreichen.
- [major] `fileOpenRoutes.js:263`, der Editor-Endpunkt ignoriert `target.reveal` bei Dateien innerhalb der erlaubten Verzeichnisse. Cmd+Shift auf `./deploy.sh` reicht das Skript an VS Code weiter, obwohl die Finder-Regel greift.
- [major] `fileOpenRoutes.js:33`, HTML und SVG wurden in die Dokument-Allowlist aufgenommen. Ein Klick auf eine lokale HTML-Datei mit Skriptinhalt übergibt sie zur Ausführung an das Standardprogramm, wenn dieses ein Browser ist. Die frühere Fassung zeigte sie im Finder.
- [major] `fileLinks.ts:57`, `docs/bilder` wird als Klartext weder im Chat noch im Terminal erkannt. Bei `/tmp/Mein Büro/Plan.md` liefert ein Klick auf `Büro` nur den relativen Suffix `Büro/Plan.md`, der eine andere Datei bezeichnen kann. `textLinks.ts:115`
- [major] `textLinks.ts:25`, Cmd- oder Mittelklick auf `smb://server/share` im Klartext erzeugt keine Ablehnungsmeldung, weil der Scanner das gesperrte Schema gar nicht an die Prüfung übergibt.
- [major] `App.tsx:144`, im Web-IDE nutzt Mittelklick die Cmd-Einstellung. Mit unterschiedlichen Zielen für Cmd- und Mittelklick öffnet dieselbe Geste im Web-IDE und im Hauptfenster an verschiedenen Stellen.
- [major] `ChatPane.tsx:550`, nach einer Unterbrechung wird der sichtbare Verlauf ersetzt, wenn fünf ältere Seiten keine Überlappung liefern oder der Abruf vorher scheitert. Bereits geladene Beiträge und die Leseposition können dadurch verloren gehen.
- [major] `ChatPane.tsx:617`, eine verzögerte ältere Seite wird ohne Prüfung der View-ID übernommen. Kommt sie nach dem Wechsel der Sitzung im selben Pane an, erscheinen alte Beiträge im neuen Verlauf.
- [major] `ansicht-e2e.cjs:485`, der Split-Fall gilt trotz vollständigem Neuaufbau als bestanden. Split öffnen und schließen baut laut Nachher-Messung alle 40 Zeilen neu auf.
- [major] `ansicht-e2e.cjs:260`, der Belastungsnachweis zählt Textmarker, während die Identitätsprüfung 40 Zeilen erfasst. Der Fall „neue Nachricht“ hängt nur einen Assistant-Block an. Die im JSON erfassten Bildpositionen sind im Diff nicht enthalten.
- [major] `NACHWEISE.md:35`, AC-6 ist als erfüllt markiert, obwohl der dokumentierte agents-ui-Gesamtlauf einen Fehler enthält.
- [minor] `NACHWEISE.md:9`, `links-app.log` liegt lokal vor und enthält 51 PASS, ist aber Git-ignoriert. Der verlinkte Aufrufnachweis fehlt damit im PR-Diff.
- [minor] `links-app.sh:21`, bei gesetztem `APP=` verändert und signiert das Prüfsodium das übergebene Bundle direkt. Wird die installierte App als `APP` übergeben, greift die zugesagte Isolation nicht.

**Guardrails und Prüfung.** Beide Worktrees basieren auf den lokalen `origin/main`-Ständen mit Merge #57 und #428. Die Dateiaufrufe verwenden `execFile` mit getrennten Argumenten. Außerhalb von Home und Temp aufgelöste Ziele gehen regulär an Finder-Reveal. Beide vollständigen `git diff`-Prüfungen und `git diff --check` liefen erfolgreich. `bun -e` bestätigte fünf Gegenproben zu Pfaderkennung und Verlaufsabgleich. Beide Arbeitsbäume sind sauber. Geänderte Dateien gibt es keine. Testsuite und App-Proben wurden in dieser Runde nicht erneut gestartet. PR-Status, Vorschau und die Anzahl gleichzeitig laufender Testbrowser im ursprünglichen Lauf bleiben unbestätigt.

1 blocker, 10 major, 2 minor.
