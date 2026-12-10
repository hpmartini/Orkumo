# Spec: Threads nach Thema (Zuordnen, Aufteilen, Zusammenführen)

Vertrag: `~/MAGOS/briefings/2026-12-10-orkumo-threads-themen.md` (AC-1 … AC-11).

## Datenmodell (Thread-Datei `<data>/orchestrator-reports/threads/<owner>.json`, keine Migration)

- Thread bekommt optional `slug`: die Thema-Kennung. Dieselbe Zeichenkette ist Postfach-`--thema` und Handoff-Dateiname `system/runs/handoff/<slug>.md`. Ein Postfach-Thema wird wörtlich übernommen (nie umbenannt); ein vom Modell vorgeschlagenes neues Thema wird zu einem Slug (`slugify`).
- Neuer Schlüssel `topics` neben `threads`/`overrides`/`undo`:
  - `since`: ab hier (ms) werden Nachrichten zugeordnet; ältere nie (kein Massenlauf über die Historie).
  - `entries[key]`: Zuordnungsstatus je Nachricht: `pending` (Modell läuft), `auto` (über Schwelle verschoben), `suggested` (Vorschlag), `kept` (bleibt), `unassigned` (Modell fiel aus), `fixed` (von Hape gesetzt). `by`: `model` | `tag` | `turn` | `user` | `thema`.
  - `routes[key] = { to, by }`: eigene Routing-Schicht. Wirksam: `{...routes(auto/turn), ...overrides.entries (CLI), ...routes(user)}`; Merges: `{...overrides.merged, ...topics.merged}`. Die Tidy-Undo-Schicht des Orchestrators bleibt unberührt und kann keine Themen-Zuordnung verschlucken.
  - `suggestions[]`: `split` (Thread C, Schlüssel, Ziel neues Thema oder Thread X) und `merge` (C in X).
  - `ops[]`: angewandte Zuordnen/Aufteilen/Zusammenführen-Schritte mit Vorher-Werten; Undo stellt genau diese Werte wieder her. Ein dabei angelegter Thread wird geschlossen, nie gelöscht.

## Ablauf

1. Jede Abfrage der Thread-Liste (UI pollt) gleicht die Einträge des Transkripts ab (`syncTopics`, rein, synchron).
   - Antworten erben die Zuordnung ihres Prompts (kein Modell).
   - Mit CLI-Verschiebung: `fixed`.
   - Sonst `pending` + Job für das Modell. Nachrichten in einem Thread (Tag oder verknüpfter Agent) werden auch klassifiziert, aber nie automatisch verschoben, nur für Aufteilen/Zusammenführen.
2. Der Klassifizierer läuft asynchron (`claude -p --model haiku`, Abo-Login, Umgebung ohne `ANTHROPIC_API_KEY`/`POSTFACH_*`/`ORKUMO_*`, `--tools ""`, keine Session, Zeitlimit). Der Agent sieht davon nichts.
3. Urteil (`applyVerdict`):
   - Hauptchat: Konfidenz ≥ `AUTO_ASSIGN_CONFIDENCE` (0,85) → automatisch verschoben (bestehender Thread oder neuer Thread mit Slug); ≥ `SUGGEST_CONFIDENCE` (0,5) → Vorschlag; darunter bleibt sie.
   - Im Thread: anderes Thema ≥ 0,5 → Vorschlag `split` (neues Thema oder anderer Thread). Zeigt die Mehrheit der Nachrichten von C auf X: `merge` C → X.
   - Ausfall → `unassigned`, Nachricht bleibt, UI zeigt „nicht zugeordnet“.
4. Postfach: Zeilen an die Adresse des Orchestrators (Job-ID/Session/Rolle) mit `thema` seit `since` öffnen den Thread mit `slug = thema` (Ursprung = erste Nachricht) und erscheinen dort als Postfach-Karten. DB nur lesend.

## Routen

- `GET /api/orchestrator/threads` liefert zusätzlich `topics` (Status je Schlüssel, Vorschläge, letzter Undo-fähiger Schritt) sowie je Thread `slug`, `mail`, `handoff`.
- `POST /api/orchestrator/threads/assign` `{ session, key, to: threadId | 'main' | { name } }` → Schritt (Undo-fähig).
- `POST /api/orchestrator/threads/suggestions/:id` `{ session, action: 'apply' | 'dismiss' }`.
- `POST /api/orchestrator/threads/ops/:id/undo` `{ session }`.

## Nie

Kein automatischer Wechsel des sichtbaren Threads, kein Fokuswechsel; nichts wird gelöscht; keine Klassifikation alter Nachrichten; kein API-Key.
