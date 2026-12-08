# Konzept: Agentennachrichten zuverlässig und ohne Kontextflut zustellen

Stand 2026-12-05. Gilt für `orkumo send`, die Zustell-Warteschlange (`server/services/deliveryQueue.js`) und das Postfach für nicht auslösende Meldungen (`server/services/agentMailbox.js`). Kein Broker in diesem Schritt.

## 1. Ist-Ablauf (vor dieser Änderung)

1. `orkumo send <id> <text>` → `POST /api/agents/:id/reply` (Hintergrundjob) bzw. `POST /api/agents/panes/:paneId/message` (Pane).
2. Die Warteschlange hält je Ziel eine FIFO und gibt eine Nachricht erst frei, wenn das Ziel keinen Turn läuft und auf nichts wartet (`deliveryProbe.js`).
3. Zustellung:
   - **Pane:** Text wird in die PTY des Panes getippt (Orkumos eigene PTY).
   - **Claude-Code-Hintergrundjob:** `agentService.replySession(id, text, { mode: 'attach' })` startet `claude attach <id>` in einer versteckten PTY, wartet auf 1,2 s Ruhe, schreibt den ganzen Text in **einem** `write`, nach 300 ms `\r`, nach 2,5 s Ctrl+Z, danach Ende.
4. Danach `markDelivered` – **ohne** zu prüfen, ob der Text beim Ziel ankam. „delivered“ hieß „getippt“.

### Befund 05.12.2026 (zwei verlorene Nachrichten)

Zwei Nachrichten eines Orchestrators an einen anderen (Hintergrundjob) standen in der Queue-Historie als „delivered“, kamen aber nicht (bzw. erst 21 min / 69 min später, abgeschnitten und mit der Folgenachricht verschmolzen) im Ziel-Transkript an. Ursache:

- Ein einzelner `write` von mehr als **1024 Byte** in die PTY (Eingabepuffer einer macOS-PTY) wurde abgeschnitten; der Rest samt `\r` ging verloren. Der Anfang blieb unabgeschickt im Eingabefeld und wurde erst mit dem nächsten Enter zusammen mit der Folgenachricht abgeschickt.
- Unter 1024 Byte ging in einem Fall nur das getrennt gesendete `\r` verloren (kurz nach einem Turn-Ende getippt).
- Die Queue selbst (Reihenfolge, Zeitpunkte, Zustände) war korrekt; der Fehler lag in der Zustellung an Hintergrundjobs plus fehlender Empfangsbestätigung.

Reproduziert auf dem alten Code mit einer Wegwerf-Session über die echte send-API: von zwei 1,5-KB-Nachrichten war die erste „delivered“, aber nicht im Transkript; sie erschien später verschmolzen mit der zweiten (`scripts/review/zustellung-ac2.mjs`, Logs in `docs/nachweise/agentnachrichten/`).

## 2. Zielbild

Drei Orte, eine Regel: **Orkumo, nicht der Text, entscheidet, ob eine Meldung einen Modellturn auslöst.**

| Ort                                                                                      | Was dort landet                                         | Kosten                 |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------- |
| **Kontext** des Empfängers (Modellturn)                                                  | nur auslösende Meldungen (`orkumo send` ohne `--info`)  | voller Text + ein Turn |
| **Oberfläche** (Pane-Kopf „Inbox“, Liste mit Metadaten, Klick = Volltext)                | nicht auslösende Meldungen (`orkumo send --info`)       | 0 Token beim Empfänger |
| **Archiv** (`<data>/agent-mailbox.json`, Queue-Historie in `<data>/delivery-queue.json`) | alles; nicht zugestellte Nachrichten im vollen Wortlaut | –                      |

Abruf per CLI: `orkumo inbox [id] [--unread]` (Liste), `orkumo inbox read <msg-id>` (Volltext – auch einer Nachricht, die die Queue verworfen hat).

### Zustellsemantik

- **Hintergrundjob: at-least-once mit Empfänger-Quittung, Doppel vermieden.** „delivered“ erst, wenn der volle Text als neuer Prompt (`user`-Eintrag oder `queue-operation` `enqueue`) im Transkript des Ziels steht (`deliveryConfirm.js`).
  - Tippen in Stücken ≤ 256 Byte, Enter erst nach Ruhe der Ausgabe.
  - Nicht angekommen → einmal nur Enter (Text steht evtl. ungesendet im Eingabefeld), erneut prüfen.
  - Immer noch nicht → Status bleibt `held` (`attempts`), Wiederholung nach `retryMs`; vor jedem neuen Tippen wird geprüft, ob die frühere Eingabe inzwischen doch ankam (kein Doppel).
  - Abgeschnitten angekommen oder `maxAttempts` erreicht → `dropped` mit Grund, Blockade-Meldung (bestehender Kanal `blockadeReports.js`), Volltext bleibt abrufbar (**Dead-Letter**).
  - Kein Transkript auffindbar → es wird nichts getippt und nichts als „delivered“ gemeldet (gleicher Weg: Wiederholung, dann Dead-Letter).
- **Pane:** unverändert (Orkumos eigene PTY, keine Quittung).
- **Dialog-Antworten, `!`-Zeilen, Slash-Befehle:** unverändert ohne Quittung (sie schreiben keinen normalen Prompt).
- **Info-Meldung:** at-most-once in den Kontext = nie; genau einmal ins Postfach.

Nicht Teil dieses Schritts (Vorschlag): Idempotenz-Kennung im Nachrichtenkopf, damit auch harness-übergreifend (Pane, extern) exactly-once-Wirkung möglich wird.

## 3. Metadatensatz einer Meldung

| Feld               | Quelle                                                                  | Unbekannt |
| ------------------ | ----------------------------------------------------------------------- | --------- |
| `id`               | Postfach (`m-…`) bzw. Queue (`mx…`)                                     | –         |
| `to`               | Ziel (`job:<id>` / `pane:<id>`)                                         | –         |
| `from`             | Absender-Agent (`ORKUMO_PANE_ID`/Session) + Name aus seiner Agent-Zeile | `unknown` |
| `status`           | Zustand des Absenders beim Senden (`displayState`)                      | `unknown` |
| `createdAt`        | Server-Zeit                                                             | –         |
| `durationMs`       | Laufzeit des Absenders (`startedAt` der Zeile)                          | `unknown` |
| `tokens`           | Verbrauch des Absenders (`tokens` der Zeile)                            | `unknown` |
| `chars`, `preview` | erste inhaltliche Zeile (ohne Absenderkopf), 160 Zeichen                | –         |
| `readAt`           | erster Volltext-Abruf                                                   | `null`    |

Kein Feld wird geschätzt: was die Agent-Zeile nicht liefert, steht als „unknown“.

## 4. Auslöse-Regel

1. Der **Absender** legt die Stufe fest: `orkumo send` = auslösend (wie heute), `orkumo send --info` = nicht auslösend.
2. Orkumo **stuft nie herunter**: eine Nachricht ohne `--info` weckt immer, egal was im Text steht (Textheuristiken waren in der Messung unzuverlässig, Zeile 8 unten).
   2a. **Nur Orchestratoren behalten Infos**: ein `--info` an einen Worker (kein Eintrag in `agentView.orchestrators`, auch nicht über seine Session) wird normal zugestellt, nach seinem Turn (`escalated: not-orchestrator`). Ein Worker bekommt keine weckende Nachricht, die die Liste mitbrächte (APPOR 07.12.: THRD sah eine Info nie).
3. **Weck-Schutz** (Teil 2, `needsAction` in `server/services/agentMessages.js`): eine `--info`-Nachricht mit einer Zeile, die mit `BLOCKIERT:`, `ABBRUCH:`, `ENTSCHEIDUNG:`, `FRAGE:`, `AUFTRAG:` (`BLOCKIERT`/`ABBRUCH` auch klein geschrieben) oder `<ID> blockiert:` beginnt oder auf `?` endet, weckt trotzdem (Antwort `escalated: 'needs-action'`). Der Text wirkt nur in diese Richtung: ein vergessener Blocker darf nicht ungesehen liegen. Am Realkorpus 07.12. (93 Meldungen) hätte der Schutz keine Statusmeldung geweckt (`scripts/review/nachrichten-overhead-measure.py`).
4. **Bündelung**: die nächste weckende Nachricht an denselben Empfänger trägt dessen noch nicht gelistete Info-Notizen als kompakte Liste (Kennung, Absender, Status, erste Zeile) am Ende; jede Notiz erscheint einmal. Nicht in Dialog-Antworten und Slash-Befehlen.
5. Vorgabe an Worker und Orchestratoren (Startvorlagen, `mw goal`, Skills, Rollendateien): Endstatus, Zwischenstand und Bestätigungen mit `--info`; Fragen, Aufträge, Entscheide, Blockaden ohne, mit Marker am Zeilenanfang.
6. Blockade-Meldungen von Orkumo selbst bleiben auslösend.

## 5. Ist-Aufnahme: Kontextlast realer Meldungen

Messung an zwei realen Orchestrator-Transkripten vom 05.12.2026 (nur gelesen; keine Inhalte, Rollen statt Namen). Orchestrator A = App-Orchestrator, Orchestrator B = Proxy-Orchestrator.

| #   | Empfänger | Absender       | Kategorie                                       | Zeichen | Kontextzuwachs (Token) | Requests im Turn | Output Σ | Cache-Creation Σ ohne Rebuild | Bleibende Last |
| --- | --------- | -------------- | ----------------------------------------------- | ------- | ---------------------- | ---------------- | -------- | ----------------------------- | -------------- |
| 1   | A         | Orchestrator B | auslösend (Auftrag)                             | 470     | 1108                   | 34               | 13320    | 34741                         | 34741          |
| 2   | A         | Orchestrator B | auslösend (neue Regel)                          | 1034    | 596                    | 7                | 4471     | 8881                          | 8881           |
| 3   | A         | Orchestrator B | auslösend (Entscheide)                          | 1351    | 704                    | 32               | 23225    | 45790                         | 46821          |
| 4   | B         | Orchestrator C | auslösend (Bitte um Weiterleitung)              | 1283    | 827                    | 2                | 1513     | 2252                          | 2252           |
| 5   | B         | Orchestrator C | auslösend (Rückfragen)                          | 2524    | 1307                   | 2                | 1726     | 2052                          | 2052           |
| 6   | B         | Worker         | nicht auslösend (Endstatus)                     | 408     | 219                    | 8                | 3789     | 6368                          | 6366           |
| 7   | B         | Worker         | nicht auslösend (Endstatus)                     | 420     | 239                    | 5                | 2019     | 3332                          | 3332           |
| 8   | B         | Worker         | nicht auslösend (Endstatus, „bitte“ ohne Frage) | 537     | 280                    | 3                | 1613     | 2701                          | 2699           |
| 9   | B         | Worker         | nicht auslösend (Zwischenmeldung)               | 334     | 319                    | 13               | 4909     | 7540                          | 10784          |
| 10  | B         | Worker         | nicht auslösend (Zwischenstand)                 | 524     | 294                    | 3                | 2026     | 2923                          | 2923           |
| 11  | B         | Orchestrator C | nicht auslösend (Statusbestätigung)             | 274     | 155                    | 2                | 362      | 562                           | 562            |
| 12  | B         | Orchestrator A | nicht auslösend (Statusbestätigung)             | 273     | 145                    | 2                | 390      | 1709                          | 1709           |

| Gruppe          | n   | Zeichen | Kontextzuwachs | Requests | Output Σ | Cache-Creation Σ | Bleibende Last |
| --------------- | --- | ------- | -------------- | -------- | -------- | ---------------- | -------------- |
| auslösend       | 5   | 6662    | 4542           | 77       | 44255    | 93716            | 94747          |
| nicht auslösend | 7   | 2770    | 1651           | 36       | 15108    | 25135            | 28375          |

- Eine nicht auslösende Meldung kostete im Mittel 236 Token Zuwachs, löste aber einen Turn mit 5,1 Requests aus; die **bleibende Last** pro Meldung lag bei ≈ 4050 Token (28375 / 7) – das Siebzehnfache des Meldungstexts.
- Anteil nicht auslösender Meldungen an der bleibenden Last: 23 % (28375 / 123122).
- **Nachher** (`orkumo send --info`): 0 Token, 0 Requests beim Empfänger – die Nachricht wird nicht getippt; geprüft an einer echten Session (Transkript vor/nach dem Senden byte-gleich, `docs/nachweise/agentnachrichten/`).

Methode: Kontextzuwachs = (input + cache_creation + cache_read) des ersten Requests nach der Meldung − dieselbe Summe des letzten Requests davor − dessen output. Requests nur Hauptkette (`isSidechain` false), je `message.id` einmal. Turn = bis zum nächsten `turn_duration`. Cache-Rebuilds (ein Request ≥ 50 000 cache_creation) ausgenommen. Bleibende Last = Kontext des letzten Turn-Requests − Kontext vor der Meldung.

Einschränkungen: 12 Meldungen aus zwei Transkripten, nicht zufällig. Klassifikation nach Absenderrolle und Endstatus. Ob die Arbeit in nicht auslösenden Turns nötig war, ist aus dem Transkript nicht messbar. Werte in Token, nicht in Abo-Anteil.

## 6. Broker-Bewertung

Kernpunkt vorab: Die kritische Strecke ist **„steht im Ziel-Kontext“** – vom Orkumo-Server in eine PTY bzw. ein Transkript auf demselben Rechner. Kein Broker sichert diese Strecke; die Quittung aus dem Transkript bleibt in jedem Fall App-Code. Ein Broker sichert nur die Strecke bis zum Orkumo des Zielrechners.

|                                          | AMQP (Protokoll, 0-9-1 / 1.0)                                                                 | RabbitMQ (Broker)                                                                                   | MQTT 5                                                     | STOMP                                                       | Kafka                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| Zustellsemantik                          | 0-9-1: Ack/Nack pro Nachricht; 1.0: Outcomes (accepted/rejected/released), Semantik je Broker | at-least-once (manuelles Ack + Publisher Confirms), kein exactly-once                               | QoS 0/1/2 (2 = exactly-once zwischen Client und Broker)    | ACK-Modi auto/client/client-individual, Rest brokerabhängig | at-least-once; exactly-once nur Kafka→Kafka                               |
| Empfänger-Ack                            | ja                                                                                            | ja, pro Nachricht; unacked → Redelivery                                                             | nur Transport-Ack (PUBACK), App-Ack selbst bauen           | ja (ACK/NACK)                                               | nein, Offset-Commit                                                       |
| Dead-Letter                              | Brokersache                                                                                   | ja (DLX, Delivery-Limit)                                                                            | nein                                                       | brokerabhängig                                              | Anwendungsmuster                                                          |
| **Cluster (mehrere Rechner, Tailscale)** | + offener Standard, mehrere Broker                                                            | − Clustering nur für LAN, >100 ms / Paketverlust abgeraten; + Federation/Shovel tolerieren Ausfälle | + Broker-Bridges üblich; − QoS über Bridge ungeprüft       | − hängt am Broker dahinter                                  | − für stabile Rechenzentren gebaut, Quorum-Pflicht                        |
| **Offline-Phasen** (Laptop schläft)      | Brokersache                                                                                   | + Queues halten bis Ack; − schläft der Broker-Rechner, steht alles                                  | + persistente Sessions (Session Expiry), Store-and-forward | brokerabhängig                                              | + Retention-Log, Consumer liest ab Offset weiter; − Head-of-line-Blocking |
| Betrieb lokal                            | –                                                                                             | − Erlang-VM, eigener Dienst                                                                         | + klein (Mosquitto, eingebettet `aedes`)                   | –                                                           | − JVM-Broker, schwer                                                      |

Quellen: rabbitmq.com/docs/confirms, /amqp, /clustering, /quorum-queues; docs.oasis-open.org/mqtt/mqtt/v5.0; stomp.github.io/stomp-specification-1.2.html; kafka.apache.org/42/design/design; docs.oasis-open.org/amqp/core/v1.0. Footprint-Zahlen und Client-Bibliotheken sind nicht belegt.

### Empfehlung

1. **Jetzt (ein Rechner): kein Broker.** Die Queue-Datei mit Empfänger-Quittung, Wiederholung und Dead-Letter (dieser Stand) deckt die Semantik ab. Nächster Schritt bei Bedarf: Queue von JSON auf SQLite-Outbox (transaktional, ohne Extraprozess).
2. **Mehrere Rechner:** Outbox pro Rechner + Weiterleitung per HTTP an den Orkumo des Zielrechners (Store-and-forward, Idempotenz-Kennung gegen Doppel). Kein zentraler Broker, der schlafen kann.
3. **Falls doch ein Broker:** RabbitMQ mit Federation/Shovel (nicht Cluster) oder MQTT 5 mit persistenten Sessions und eigenem App-Ack-Topic. Kafka und STOMP nicht (Kafka: kein Ack pro Nachricht, schwerer Betrieb; STOMP: nur Protokoll). Außerhalb der fünf geprüften Kandidaten wäre NATS JetStream (ein Binary, Ack pro Nachricht) die erste Wahl. Der Broker entscheidet in keinem Fall, was auslöst.

## 7. Bekannte Grenzen (Stand dieses PRs)

- **Altreste im Eingabefeld:** Text, der vor dieser Änderung abgeschnitten im Eingabefeld eines Jobs liegen blieb, wird mit der ersten neuen Nachricht zusammen abgeschickt. Gemessen am 05.12.: der Rest des alten Laufs plus die neue Nachricht in einem Prompt. Die Quittung meldet das als zugestellt, weil die neue Nachricht vollständig darin steht. Neue Reste entstehen nicht mehr (Stücke ≤ 256 Byte). Ziele, die vom Fehler am 05.12. betroffen waren, können einen solchen Rest noch einmal tragen.
- **Gestoppter Job (T2):** Eine Antwort an einen Job ohne Prozess geht wie bisher an der Queue vorbei (`replySession`: attach, sonst `--resume`). Sie meldet jetzt nur dann „zugestellt“, wenn das Transkript sie innerhalb von 60 s zeigt, sonst kommt ein Fehler (502). Der Absender hat den Text dann noch.
  - Warum das Fortsetzen die Nachricht manchmal verliert, ist offen. Gemessen am 07.12. am selben Job: einmal angekommen, einmal spurlos verschwunden.
- **Blockierter Job mit offener Frage (T1):** Die Nachricht läuft über die Queue und die Transkript-Quittung. Bei Last am 07.12. kamen auf main und auf diesem Zweig kurze und lange Nachrichten an. Den Verlust vom 05.12. erklärt das Abschneiden aus Abschnitt 1.
