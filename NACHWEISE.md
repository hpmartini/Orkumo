# NACHWEISE – Orkumo: alle Funktionen fertigstellen (A-164)

Vertrag: `~/MAGOS/system/runs/handoff/auftraege-3112/orkumo-alle-funktionen.vertrag.md`
Basis: Orkumo `f74c26b4`, agents-ui `d611988`. Branch in beiden Repos: `feat/alle-funktionen`.
Belege: `docs/nachweise/alle-funktionen/` (kurz `N/`).

| ID   | Befehl oder Artefakt                                                                                                                                                                | Ergebnis                                                                                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | [Funktionsliste](docs/nachweise/alle-funktionen/FUNKTIONEN.md) mit Bildern in `N/bilder/` (1440 px und 900 px)                                                                      | erfüllt: jede sichtbare und versprochene Funktion mit Stand vorher und jetzt                                                                               |
| AC-2 | `scripts/review/funktionen-klick.cjs`, [Klickprotokoll](docs/nachweise/alle-funktionen/klickprotokoll.txt)                                                                          | erfüllt: 38 von 38 in der gebauten App; zwei leere Versprechen aus README und Landingpage entfernt. Ausnahme: Status anderer Rechner, siehe #363           |
| AC-3 | siehe Tabelle „Issues“                                                                                                                                                              | 11 von 13 gelöst. #363 blockiert: wartet auf Hape (E-492). #359 blockiert: vom Auto-Modus oder einer Berechtigung abgelehnt (E-491)                        |
| AC-4 | `PHASES="1 2" VIDEO=1`, `scripts/review/funktionen-ablaeufe.cjs`, [Ablaufprotokoll](docs/nachweise/alle-funktionen/ablaeufe.txt), `N/videos/`                                       | erfüllt: fünf Abläufe dreimal hintereinander, nach einem Neustart erneut dreimal, je Runde 2 mit Verbindungsabriss und Runde 3 mit 20 Sitzungen, 30 von 30 |
| AC-5 | `scripts/review/funktionen-absturz.cjs`, [Absturzprotokoll](docs/nachweise/alle-funktionen/absturz.txt); Tests `viewIsolation`, `moduleLoader` (Orkumo), `PartBoundary` (agents-ui) | erfüllt: Absturz in Modul-Server, Modul-Ansicht und eingebauter Ansicht; der Agent nimmt jedes Mal weiter Nachrichten an, Entwurf und Prozess bleiben      |
| AC-6 | `scripts/review/funktionen-verlust.cjs`, [vorher](docs/nachweise/alle-funktionen/verlust-vorher.txt), [nachher](docs/nachweise/alle-funktionen/verlust-nachher.txt)                 | erfüllt: 4 von 11 Messpunkten verloren vorher, 0 nachher; 30 s Leerlauf ohne Verschiebung und ohne Neuaufbau                                               |
| AC-7 | Befehle unter „Prüfung“, [Vorschläge](docs/nachweise/alle-funktionen/VORSCHLAEGE.md), „Reihenfolge“                                                                                 | lokal grün; PRs siehe „Reihenfolge“                                                                                                                        |

## Issues

| Issue              | Stand                                                               | Beleg                                                                        |
| ------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Orkumo #336        | gelöst                                                              | `N/336-neu.txt`                                                              |
| Orkumo #354, #355  | gelöst (agents-ui)                                                  | `N/chat-vorher.txt`, `N/chat-nachher.txt`, `N/354-…`, `N/355-…`              |
| Orkumo #356        | gelöst                                                              | `N/356-…`                                                                    |
| Orkumo #359        | blockiert: vom Auto-Modus oder einer Berechtigung abgelehnt (E-491) | Änderung liegt ungeprüft in `/Users/hape/REPOS/wt/orkumo-neutrale-testnamen` |
| Orkumo #363        | blockiert: wartet auf Hape (E-492)                                  | –                                                                            |
| Orkumo #364        | gelöst                                                              | `N/364-basis.txt`, `N/364-neu.txt`                                           |
| Orkumo #365        | gelöst                                                              | `N/365-neu.txt`                                                              |
| Orkumo #366, #370  | gelöst                                                              | `N/370-366.txt`                                                              |
| Orkumo #415        | gelöst                                                              | `N/415-ansicht.json`, `bun run test:regression befehl`                       |
| agents-ui #47, #51 | gelöst (agents-ui)                                                  | Commit `4ee7822`, Tests dort                                                 |

## Prüfung

| Befehl | Orkumo                                             | agents-ui                                  |
| ------ | -------------------------------------------------- | ------------------------------------------ |
| Tests  | `bun run test:run`: 2372 bestanden, 1 übersprungen | `bun run test`: 1438 bestanden             |
| Typen  | `npx tsc --noEmit`: 0 Fehler                       | `bun run typecheck`: 0 Fehler              |
| Lint   | `bun run lint`: 0 Fehler                           | `bun run lint`: 0 Fehler                   |
| Build  | `bun run build`: grün; App für macOS arm64 gepackt | `bun run build`: grün, `dist/` eingecheckt |

Orkumo ist mit dem gepinnten agents-ui (`d611988`) und mit dem neuen Stand grün. Die Klickbelege gelten für den neuen Stand.

## Reihenfolge

1. agents-ui `feat/alle-funktionen` nach main.
2. In Orkumo den Pin auf diesen Merge heben (`package.json`, `bun install`), auf demselben Branch.
3. Orkumo `feat/alle-funktionen` nach main. Ein Merge, damit nur eine Version entsteht.
