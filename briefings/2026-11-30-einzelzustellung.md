# Einzelzustellung: Orkumo hält Nachrichten an beschäftigte Agenten zurück

Entscheidung Hape (30.11.): „Orkumo hält zurück, schickt einzeln.“

## Problem

`orkumo send`, Antworten aus der UI (Chat-Composer, Status-Karten, Instruct) und Antworten an
Hintergrundjobs werden sofort in das PTY der Harness getippt. Läuft gerade ein Turn, sammeln sie
sich im Eingabepuffer der Harness und werden als ein Block gelesen oder überlagern sich.

## Ziel

Ein verlässliches Turn-für-Turn-Gespräch mit jedem Agenten: jede Nachricht kommt einzeln, in
Reihenfolge, mit erkennbarem Absender; der Absender sieht, ob und wann sie zugestellt wurde.

## Verhalten

1. Ziel einer Nachricht: ein Agent-Pane (`paneId`) oder ein Claude-Hintergrundjob (Job-id).
   Pro Ziel eine FIFO-Warteschlange im Server (`server/services/deliveryQueue.js`).
2. Zustellen sofort nur, wenn die Warteschlange leer ist, das Ziel keinen Turn ausführt und
   kein vorher zugestellter Text noch auf sein Turn-Ende wartet. Sonst wird die Nachricht
   zurückgehalten; Antwort `{ queued: true, position, id }` (Position 1-basiert unter den
   wartenden Nachrichten dieses Ziels), sonst `{ delivered: true, queued: false, id }`.
3. Nach jeder Zustellung wartet das Ziel auf den Turn, den sie auslöst: die nächste Nachricht
   geht erst, wenn dieser Turn begonnen und geendet hat (Signal: siehe „Turn-Signal“). Startet
   kein Turn (z. B. Slash-Befehl ohne Antwort), gibt eine Frist das Ziel frei.
4. Wartet der Agent auf eine Eingabe in einem Dialog (Berechtigung, AskUserQuestion, omp ask),
   wird nicht zugestellt: der Text würde den Dialog beantworten. Wartende Nachrichten melden
   dann `blocked: dialog` (`orkumo queue`, `send --wait`). Eine ausdrückliche Antwort
   (`orkumo send --answer`, `source: 'answer'`) geht bei leerer Warteschlange sofort in den
   Dialog: so beantwortet ein Orchestrator die Frage eines Workers wie heute.
5. Ausnahmen, die nie zurückgehalten werden: Dialog-Antworten und Tasten aus der UI (Esc/Stop,
   nummerierte Wahl), Handoff + Reset (eigene Turn-Wartelogik). `!`-Shellzeilen gehen bei offenem
   Dialog sofort hinein, sonst warten sie wie Nachrichten auf das Turn-Ende.
6. Persistenz: `<data>/delivery-queue.json` (atomar geschrieben bei jeder Änderung). Nach einem
   Neustart des Servers laufen die Warteschlangen weiter. „Pane nicht verbunden“ beim Tippen
   (PTY nach Neustart noch nicht wieder angebunden) zählt als „läuft nicht“, nicht als Fehler:
   die Nachricht bleibt. Ein Ziel, das 60 s am Stück nicht läuft (Pane ohne PTY, Job ohne
   Prozess), verwirft seine Nachrichten sichtbar: Eintrag mit Grund im Verlauf (`dropped`),
   Server-Log, `orkumo queue` und UI zeigen ihn.
7. Verlauf: die letzten 50 zugestellten/verworfenen Nachrichten je Ziel mit Zeitpunkt
   (`deliveredAt` / `droppedAt`, `reason`).
8. Absender: `orkumo send` setzt wie heute die Absenderzeile; jeder Eintrag trägt `source`
   (`cli` mit Absender-id, `ui`, `answer`).

## Schnittstellen

- `POST /api/agents/panes/:paneId/message` und `POST /api/agents/:id/reply` (laufender Job)
  gehen durch die Warteschlange; Antwort wie unter 2.
- `orchestratorReports.deliverText` (Karten-Antworten, Instruct) ebenso.
- `GET /api/agents/delivery-queue[?target=]` → wartende Nachrichten und Verlauf je Ziel.
- Agent-Zeilen (`/api/agents`, SSE) tragen `held: [{ id, text, source, createdAt }]`, damit
  die UI wartende Nachrichten am Agenten zeigt; jede Änderung der Warteschlange löst einen
  Refresh aus.

## CLI

- `orkumo send`: „Queued for <agent> at position N (id …): Orkumo delivers it once the
  agent has finished its current turn.“ bzw. „Sent to <agent>.“
- `orkumo send --wait`: blockiert bis zugestellt (Exit 0, nennt Zeitpunkt) oder verworfen (Exit 1).
- `orkumo queue [agent]`: wartende Nachrichten (Position, Alter, Absender) und Verlauf.

## UI (agents-ui): nicht Teil dieses Auftrags

Rail und Composer baut das Threads-/Status-Redesign (`feat/threads-status-redesign`, agents-ui).
Dieser Auftrag liefert nur das API-Feld `held` an den Agent-Zeilen und die Route. Für die
Anzeige dort: wartende Nachrichten wie die gestrichelten Queue-Blasen, Thread-Tag routet sie in
ihren Thread (Bug F); der Composer sendet Prompts über `transport.messaging.sendToPane`, damit
auch UI-Nachrichten zurückgehalten werden.

## Turn-Signal

Belege: `~/MAGOS/system/runs/handoff/orkumo-einzelzustellung-research.md` (Live-Läufe Claude Code
2.1.332 interaktiv + `--bg`/`attach`, omp 19.3.0).

- Heute: Text, der während eines Turns ankommt, wird nicht „am Turn-Ende gelesen“: Claude
  nimmt ihn in den laufenden Turn auf (`queue-operation` `absorbed_mid_turn`), omp steuert ihn
  in den laufenden Turn (`steering: true`). Die bisherige CLI-Meldung war falsch.
- Gewählt: Variante A „Warten“ (Hapes Entscheidung): erst nach dem Turn-Ende tippen, wie heute
  (bracketed paste + Enter). Variante B (Claude `ctrl+x ctrl+s`, omp `ctrl+q`) greift in den
  laufenden Turn ein und bleibt außen vor.
- Turn-Ende: Zähler abgeschlossener Turns aus dem Transkript, inkrementell gelesen
  (`server/services/deliveryProbe.js`): Claude `system`/`turn_duration` oder `stop_hook_summary`
  (einmal je Turn) und ein abgebrochener Turn (`[Request interrupted by user`), omp letzte
  Assistant-`message` mit `stopReason ∈ {stop, aborted, error, length}`. Ein Pegel
  („gerade idle“) allein verpasst kurze Turns zwischen zwei Abfragen; der Zähler nicht. Fehlt
  der Marker trotzdem, gibt die Flanke nach 5 Idle-Abfragen ohne Dialog frei.
- Beschäftigt/Dialog: Zeilenstatus (`busy`, `waiting`/`waitingFor`). Fehlt die Zeile eines Panes,
  dessen Terminal Claude oder omp ausführt, gilt der Zustand als unbekannt und damit als
  beschäftigt (kein Tippen in einen unsichtbaren Dialog). Andere Harnesses ohne Zeile (pi):
  PTY-Ausgabe der letzten 3 s, ohne Zähler (dann Flanke busy → zweimal idle, sonst Frist).
- Sicherheitsabstand: Zustellung erst nach zwei aufeinanderfolgenden Idle-Abfragen (≥ 1 s;
  gemessen reichen 150 ms Claude / 200 ms omp nach dem Marker).
- Dialog (Berechtigung, AskUserQuestion, omp ask): nie tippen; der Text würde verschluckt oder
  als Antwort gelesen, Enter bestätigt den Default.

## Nachweise

- Unit: Warteschlange (Reihenfolge, Position, Turn-Abwarten, Frist, Dialog, Neustart, Verwerfen).
- Integration über den echten Pfad: HTTP-Route → Warteschlange → `typeIntoPanePty` → gehaltenes
  PTY mit einem Fake-Agenten, drei Nachrichten → drei getrennte Turns in Reihenfolge.
- Live-Beleg in einer Testinstanz mit Claude Code und omp.
