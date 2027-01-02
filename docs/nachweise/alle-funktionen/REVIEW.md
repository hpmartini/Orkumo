# Review-Bericht

Unabhängiges Review durch Codex (`gpt-6.2-sol`), nur lesend, höchstens zwei Runden.

## Review-Runde 1

Beide Branches geprüft. **Geänderte Dateien: keine.**

| Kriterium | Urteil        | Begründung                                                                                                                                                                       |
| --------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1      | Nicht erfüllt | Die Funktionsliste enthält Aufnahmen und Nutzungsbelege, führt aber sichtbare Funktionen wie Cloud-Sitzungen, „Show Workflows“ und Tailscale-Einrichtung ohne Funktionsnachweis. |
| AC-2      | Nicht erfüllt | Die 52 grünen Klickprüfungen decken die behaupteten Ergebnisse teilweise nicht ab, etwa den Fehlerzustand des Boards bei einem Verbindungsabriss.                                |
| AC-3      | Nicht erfüllt | #359 und #363 sind erlaubte Übergabepunkte, aber #336 akzeptiert weiterhin Statusberichte für bestimmte Sitzungen ohne Identitätsnachweis.                                       |
| AC-4      | Nicht erfüllt | Das Protokoll enthält 30 grüne Abläufe, obwohl das Skript beim Neustart einen verlorenen Tab selbst wieder öffnen kann und den Verbindungsabriss nicht durchgehend bestätigt.    |
| AC-5      | Nicht erfüllt | Der Test belegt die Isolation für den gezielt ausgelösten Absturz, aber ein Modulfehler ohne zuordenbaren Stack löst weiterhin das Herunterfahren des Hosts aus.                 |
| AC-6      | Nicht erfüllt | Die Vorher-/Nachher-Messung deckt den reproduzierten Verlust eines Peek-Entwurfs bei voller Speicherquote nicht ab.                                                              |
| AC-7      | Blockiert     | Lokale Tests, Typprüfung, Lint, Builds und Vorschlagsliste sind dokumentiert, während PR-CI und Prüfung mit dem endgültigen agents-ui-Pin bei der erlaubten Übergabe ausstehen.  |

## Befunde

- **[major] Orkumo, `server/index.js:2964`** — Für markierte Altsitzungen und Hintergrundjobs mit fehlender oder unlesbarer Token-Datei reicht weiterhin die angegebene Sitzungskennung. Der Bericht kann den Status der Rolle überschreiben. Tokenpflicht dauerhaft an die Sitzung binden und Alt- oder Fehlerzustände mit einer Aufforderung zur erneuten Anmeldung abweisen.
- **[major] Orkumo, `server/index.js:5125`** — Stoppt man einen Agenten, während sein Tab die WebSocket-Verbindung verloren hat, erhält der Tab das Stop-Signal nicht. Der nächste automatische Reconnect kann den Agenten erneut starten. Beim Wiederverbinden den serverseitigen Stop-Zustand prüfen und einen neuen Start erst nach manueller Aktion zulassen.
- **[major] agents-ui, `src/utils/peekReplies.ts:22`** — Liegt bereits ein Peek-Entwurf im Speicher und schlägt das nächste Schreiben wegen der Speicherquote fehl, verdeckt der alte Wert den neuen Entwurf im Speicher-Fallback. Der alte Text erscheint sofort wieder. Den neuesten Speicherstand zuerst lesen und auch ein fehlgeschlagenes Leeren im Fallback abbilden.
- **[major] Orkumo, `server/services/moduleLoader.js:394`** — Wirft ein Modul aus einem Timer einen Wert ohne Stack, kann `noteCrash` ihn keinem Modul zuordnen. Der Host fährt herunter und Nachbarmodule sind nicht mehr erreichbar. Modul-Callbacks an ihrer Ausführungsgrenze isolieren und diesen Fehlerfall testen.
- **[major] Orkumo, `scripts/review/funktionen-klick.cjs:19`** — `until` behandelt beim ersten abgelehnten asynchronen Prüfschritt den Fehlertext als Erfolg. Zusätzlich prüft K46 trotz seines Namens ausschließlich Issues. Fehler getrennt vom Prüfergebnis halten und die Fehlermeldung samt Wiederherstellung in beiden Ansichten prüfen.
- **[major] Orkumo, `scripts/review/funktionen-ablaeufe.cjs:480`** — Fehlt die Neustart-Datei, entfällt die Prüfung. Ist der Tab verschwunden, öffnet `open()` ihn erneut. In der Abrissrunde können zeitgesteuerte Netzwerkunterbrechungen den kritischen Schritt verpassen. Die Neustart-Datei voraussetzen, Tab und Auswahl vor jeder Interaktion prüfen und den Verbindungsabriss am betroffenen Vorgang bestätigen.
- **[minor] Orkumo, `scripts/review/funktionen-chat.cjs:12`** — Ein `FAIL` für #354, #355 oder #356 bleibt bei normalem Skriptende Exitcode 0. Die Meldung beim gescheiterten OMP-Start wird außerdem nur protokolliert. Fehlgeschlagene Prüfungen in den Exitcode übernehmen und die sichtbare Meldung als Bedingung prüfen.

**Prüfung.** `git diff --check f74c26b4..HEAD` und `git diff --check d611988..HEAD -- src` waren sauber. `node --check` für zehn CJS-Skripte und `bash -n` für zwei Shell-Skripte waren grün. Eine schreibfreie `node --experimental-strip-types`-Probe mit simuliertem Quotenfehler lieferte den alten statt des neuen Peek-Entwurfs, Exitcode 1.

**Offen.** Die Befunde, der App-Nachtest und die PR-CI mit endgültigem Pin stehen aus. Das Cockpit blieb im schreibfreien Auftrag unverändert.

**Blocker: 0 · Major: 6**

### Was daraus wurde

| Befund                                                      | Stand                | Beleg                                                                                                                                |
| ----------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `server/index.js:2964` Bericht ohne Token                   | behoben              | `test/orchestratorReportCli.test.js`, am alten Code rot                                                                              |
| `server/index.js:5125` Stop während der Trennung            | behoben              | `test/paneReconnect.test.js` (echter Server und PTY), `agentTerminal.test.tsx`, am alten Code rot                                    |
| `peekReplies.ts:22` volle Speicherquote                     | behoben              | `peekReplies.test.ts`, am alten Code rot                                                                                             |
| `moduleLoader.js:394` Fehler ohne Stack                     | behoben              | `test/moduleLoader.test.js`, am alten Code rot                                                                                       |
| `funktionen-klick.cjs:19` `until`                           | falsch, nachgemessen | eine dauerhaft werfende Bedingung endet mit „nicht eingetreten“, nicht mit Erfolg                                                    |
| `funktionen-klick.cjs` „Server nicht erreichbar“ ohne Board | behoben              | die Prüfung trennt jetzt auch das Board vom Server und stellt es wieder her                                                          |
| `funktionen-ablaeufe.cjs:480` Neustart, Abriss              | behoben              | Neustart-Datei ist Pflicht, Tab wird vor jedem Klick geprüft, jeder Abriss belegt getrennte Verbindungen und den arbeitenden Agenten |
| `funktionen-chat.cjs:12` Exitcode                           | behoben              | FAIL ergibt Exitcode 1, die sichtbare Meldung ist Bedingung                                                                          |

## Review-Runde 2

Review 2 von 2 für Orkumo `070798a4` und agents-ui `932a5e7` abgeschlossen. Keine Dateien geändert.

1. **Behoben.** Die Route verlangt einen passenden Sitzungstoken, und der CLI-Test prüft für eine alte Sitzung und eine fehlende Token-Datei jeweils HTTP 403 und einen unveränderten Berichtsspeicher.
2. **Nicht behoben.** Die getrennten Client- und Servertests belegen den markierten Reconnect im laufenden Server, aber der gepinnte Client sendet die Markierung nicht und ein Serverneustart löscht den Stop-Vermerk.
3. **Behoben in agents-ui.** Die Tests prüfen, dass bei fehlgeschlagenem Schreiben oder Löschen der aktuelle Entwurf Vorrang hat und nach einem erfolgreichen Schreibversuch wieder aus dem Speicher gelesen wird.
4. **Nicht behoben.** Die Tests decken Timer aus Modulrouten mit Text- und Socketfehlern ab, während der Host Timer aus Workflow-Callbacks weiterhin keinem Modul zuordnet.
5. **Behoben.** Die Klickprüfung lädt das Board offline neu, verlangt den konkreten Fehlergrund und prüft, dass die Karte sichtbar bleibt und die Fehlermeldung nach erneutem Laden verschwindet.
6. **Nicht behoben.** Der reguläre Neustartlauf verlangt den gespeicherten Zustand und prüft den aktiven Tab vor dem ersten Klick, aber die Abrissprüfung akzeptiert weiterhin null getrennte Verbindungen.
7. **Behoben.** Die sichtbare Startfehlermeldung ist Teil der Prüfung und jede `FAIL`-Zeile ergibt Exitcode 1.

**Befunde**

- [major] Orkumo, `package.json:51`. Ein regulärer Build zieht `d611988`, das weder die Reconnect-Markierung noch den Peek-Entwurfsfix enthält. Der lokale Testaufbau kann die Bibliothek austauschen und dadurch den Unterschied verdecken. Den geprüften agents-ui-Stand in Manifest und Lockfile pinnen.
- [major] Orkumo, `server/services/paneResume.js:45`. Nach Stop bei getrenntem Fenster und anschließendem Serverneustart ist `stopped` leer. Der nächste automatische Reconnect kann den Agenten erneut starten. Den Stop-Vermerk über den Serverneustart erhalten und den Ablauf mit demselben offenen Fenster testen.
- [major] Orkumo, `server/services/moduleLoader.js:301`. Startet `workflow.annotate` beim Laden des Boards einen Timer, der einen String wirft, fehlt der Modulkontext und der Server fährt herunter. Workflow-Callbacks im Modulkontext ausführen und diesen Einstieg testen.
- [major] Orkumo, `server/services/moduleLoader.js:416`. Wirft ein zugeordneter Modultimer `Object.create(null)`, wirft die Fehlerformatierung selbst im `uncaughtException`-Handler. Geworfene Werte fehlertolerant formatieren und den Fall testen.
- [major] Orkumo, `scripts/review/funktionen-ablaeufe.cjs:273`. Bei null erfassten Sockets und einem fehlgeschlagenen `/config`-Fetch kann der Ablauf `PASS` melden, ohne eine Verbindung des geprüften Vorgangs getrennt zu haben. Vorher die Verbindung des Zielvorgangs nachweisen und danach ihre Trennung und Wiederverbindung prüfen.

**Prüfung.** `git diff --check` war für beide Bereiche sauber und `node --check` für alle geänderten Orkumo-JavaScript-Dateien erfolgreich. `git merge-base --is-ancestor` bestätigte mit Exitcode 1 den fehlenden UI-Stand im Pin. Isolierte Node-Prüfungen bestätigten den Quoten-Fix und reproduzierten den Abriss mit null Sockets sowie beide Lücken in der Modulfehlerbehandlung. App-, Browser- und Integrationstests blieben gemäß Auftrag offen.

0 Blocker, 5 Major

### Was daraus wurde

Nach Runde 2 gibt es keine weitere Runde. Diese Fixes sind deshalb mit Tests belegt, aber nicht erneut begutachtet.

| Befund                                               | Stand           | Beleg                                                                                                   |
| ---------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------- |
| `package.json:51` alter agents-ui-Pin                | offen, Übergabe | Der Commit ist erst nach dem Push von agents-ui erreichbar; der Pin wird beim Merge gehoben (PR-Blöcke) |
| `paneResume.js:45` Stop-Vermerk nach Serverneustart  | behoben         | `test/paneReconnect.test.js`: Stop, Serverneustart, Wiederverbinden startet nichts                      |
| `moduleLoader.js:301` Workflow-Callbacks             | behoben         | `test/moduleLoader.test.js`, Testmodul `absturz-workflow`                                               |
| `moduleLoader.js:416` Wert ohne Text                 | behoben         | `test/moduleLoader.test.js`, Fall `boom-bare`                                                           |
| `funktionen-ablaeufe.cjs:273` Abriss ohne Verbindung | behoben         | mindestens eine offene Verbindung muss getrennt werden und danach wieder da sein, sonst FAIL            |

## Folgeauftrag A-175, Schritt 1 (Commit `744efc39`), Review-Runde 1

Codex (`gpt-6.2-sol`), nur lesend. **Blocker: 1 · Major: 5**

| Befund                                                                                       | Stand                                                                                                                            | Beleg                                                         |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [blocker] Die Verbindung wird nur über Portnummern gesucht, IPv4 und IPv6 sind verwechselbar | behoben: Adresse und Port beider Enden müssen stimmen                                                                            | `test/callerProcess.test.js` „this very connection“           |
| [major] Prozessnummer kann seit der letzten Liste an einen anderen Agenten gegangen sein     | behoben: Eine Zusage wird mit einer frischen Sitzungsliste wiederholt                                                            | `server/index.js`, echter Lauf `336-neu.txt`                  |
| [major] Ein Server innerhalb der Sitzung leitet eine fremde Anfrage weiter                   | behoben: Nur die `orkumo`-CLI gilt als Absender                                                                                  | `test/callerProcess.test.js` „passes a request on“, Container |
| [major] Unlesbares Token galt als „kein Token“                                               | behoben: dann passt gar nichts                                                                                                   | `test/sessionToken.test.js`                                   |
| [major] `/proc` wurde synchron durchsucht                                                    | behoben: asynchron                                                                                                               | Container                                                     |
| [major] Prozess eines anderen Benutzers mit geerbter Verbindung                              | nicht geändert: Die Verbindung kann er nur von einem Prozess der Sitzung geerbt haben, die Sitzung hat ihn also selbst gestartet | –                                                             |

Zusätzlich: Antwortet das System nicht (Zeitlimit bei hoher Last), sagt der Server das mit 503 und „Run the command again“ statt mit einer Ablehnung.
