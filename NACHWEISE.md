# NACHWEISE – Orkumo: alle Funktionen fertigstellen (A-164)

Vertrag: `~/MAGOS/system/runs/handoff/auftraege-3112/orkumo-alle-funktionen.vertrag.md`
Basis: Orkumo `f74c26b4`, agents-ui `d611988`. Branch in beiden Repos: `feat/alle-funktionen`.
Belege: `docs/nachweise/alle-funktionen/` (kurz `N/`). Befehle unter „Nachstellen“.

## Folgeauftrag A-175, Schritt 1 (02.01.2027): fertig, PR 430 kann damit gemergt werden

Ein Orchestrator ohne Sitzungs-Token (in einem Terminal mit `claude --bg` gestartet oder älter als das Update) berichtet ohne
Handarbeit. Der Server fragt das Betriebssystem, welcher Prozess am anderen Ende der lokalen Verbindung sitzt, und prüft
dessen Abstammung: Der nächste Agent darüber muss die genannte Sitzung sein. Anders als in der Idee wird dabei gar kein
Geheimnis herausgegeben, also kann auch keines liegen bleiben (`server/services/callerProcess.js`). Hat eine Sitzung ein
Token, gilt weiter nur das Token.

| Beleg                                                                                                                                                                          | Ergebnis                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Lauf mit echtem Claude und Oh My Pi](docs/nachweise/alle-funktionen/336-neu.txt), gebaute App, vor und nach einem Neustart, `rolle-extern` = `claude --bg` aus einem Terminal | 31 von 31: eigener Bericht geht, fremder Prozess ohne und mit falschem Geheimnis bekommt 403                                                                                 |
| `test/callerProcess.test.js` mit echten Prozessen                                                                                                                              | abgelehnt: andere Sitzung, fremder Benutzer, Agent innerhalb der Sitzung, Server in der Sitzung, der eine Anfrage weiterreicht, doppelt gelistete Sitzung oder Prozessnummer |
| derselbe Weg unter Linux (Container `node:22-bookworm`, als root und als Benutzer)                                                                                             | eigener Prozess ja, verschachtelter Agent nein, fremder Prozess nein                                                                                                         |
| `bun run test:run`, `npx tsc --noEmit`, `bun run lint`                                                                                                                         | 2390 bestanden, 1 übersprungen; Typen und Lint ohne Fehler                                                                                                                   |

Review-Runde 1 durch Codex: 1 blocker, 5 major. Fünf behoben, einer begründet nicht geändert, siehe [REVIEW.md](docs/nachweise/alle-funktionen/REVIEW.md).

Grenze: Wer als derselbe Benutzer Befehle **in** der Sitzung ausführen kann, berichtet in ihrem Namen. Das ist gewollt, denn das ist die Sitzung.

## A-164

AC-1 blockiert: wartet auf Hape (GO in den Workflows, Tailscale-Einrichtung; für Cloud-Sitzungen: Zugang oder Schlüssel fehlt)

AC-2 blockiert: wartet auf Hape (#363, Frage E-492)

AC-3 blockiert: wartet auf Hape (#363, Frage E-492; #359: vom Auto-Modus oder einer Berechtigung abgelehnt, Frage E-491)

| ID   | Befehl oder Artefakt                                                                                                                                                 | Ergebnis                                                                                                                                                                                                                                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1 | [Funktionsliste](docs/nachweise/alle-funktionen/FUNKTIONEN.md), `N/bilder/` (1440 px und 900 px)                                                                     | erfüllt für alles, was sich hier benutzen lässt: jede sichtbare und versprochene Funktion mit Stand vorher und jetzt. Drei Funktionen sind nicht bis zum Ende benutzt: Cloud-Sitzungen (blockiert: Zugang oder Schlüssel fehlt), GO in den Workflows und Tailscale-Einrichtung (blockiert: wartet auf Hape) |
| AC-2 | `funktionen-klick.cjs`, [Klickprotokoll](docs/nachweise/alle-funktionen/klickprotokoll.txt)                                                                          | erfüllt bis auf eine Funktion: 54 von 54 Prüfungen in der gebauten App bestanden, zwei falsche Versprechen entfernt. Der Status anderer Rechner (#363) ist blockiert: wartet auf Hape (E-492)                                                                                                               |
| AC-3 | Tabelle „Issues“                                                                                                                                                     | 11 von 13 gelöst, 2 blockiert (siehe oben)                                                                                                                                                                                                                                                                  |
| AC-4 | `funktionen-ablaeufe.cjs`, [Ablaufprotokoll](docs/nachweise/alle-funktionen/ablaeufe.txt), `N/videos/`                                                               | erfüllt: fünf Abläufe dreimal hintereinander und nach einem Neustart erneut dreimal, Runde 2 mit Verbindungsabriss (getrennt, während der Agent arbeitet, und selbst wieder verbunden), Runde 3 mit 20 Sitzungen: 30 von 30                                                                                 |
| AC-5 | `funktionen-absturz.cjs`, [Absturzprotokoll](docs/nachweise/alle-funktionen/absturz.txt); Tests `viewIsolation`, `moduleLoader` (Orkumo), `PartBoundary` (agents-ui) | erfüllt: Absturz im Server eines Moduls, in einer Modul-Ansicht und in einer eingebauten Ansicht; der Agent arbeitet jedes Mal weiter, Entwurf und Prozess bleiben                                                                                                                                          |
| AC-6 | `funktionen-verlust.cjs`, [vorher](docs/nachweise/alle-funktionen/verlust-vorher.txt), [nachher](docs/nachweise/alle-funktionen/verlust-nachher.txt)                 | erfüllt: vorher 4 von 11 Messpunkten verloren, nachher 0; 30 s Leerlauf ohne Verschiebung und Neuaufbau                                                                                                                                                                                                     |
| AC-7 | „Prüfung“, „PR-Blöcke“, [Vorschläge](docs/nachweise/alle-funktionen/VORSCHLAEGE.md)                                                                                  | Tests, Typen, Lint und Builds lokal grün (dieselben Befehle wie `.woodpecker/ci.yml`); nicht gepusht, kein PR: Übergabe an den Orchestrator                                                                                                                                                                 |

## Review

Zwei Runden durch Codex, Bericht mit Stand je Befund: [REVIEW.md](docs/nachweise/alle-funktionen/REVIEW.md). Runde 1: 6 major, Runde 2: 5 major.

- REVIEW-1 offen: [major] Orkumo pinnt noch agents-ui `d611988`. Erst nach dem Merge von agents-ui möglich, Übergabe (siehe „PR-Blöcke“)
- REVIEW-2 behoben ohne Review (Runde-2-Grenze): Stop-Vermerk überlebt den Serverneustart, `test/paneReconnect.test.js`
- REVIEW-3 behoben ohne Review (Runde-2-Grenze): Fehler aus Workflow-Callbacks bleiben beim Modul, `test/moduleLoader.test.js`
- REVIEW-4 behoben ohne Review (Runde-2-Grenze): geworfener Wert ohne Text beendet den Server nicht, `test/moduleLoader.test.js`
- REVIEW-5 behoben ohne Review (Runde-2-Grenze): Abriss ohne getrennte Verbindung ist ein FAIL, `funktionen-ablaeufe.cjs`

Auch diese Änderungen nach Runde 2 hat niemand unabhängig geprüft: Schriftserver (`1db42521`), Menüpunkt „Show Workflows“
(agents-ui `9487877`) und die angepassten Prüfskripte.

Ein Urteil per `mw urteil` liegt nicht vor: Codex lief nur lesend und konnte es nicht ablegen, eine dritte Runde ist ausgeschlossen.
Das klärt der Orchestrator.

## Issues

| Issue              | Stand                                                               | Beleg                                                            |
| ------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Orkumo #336        | gelöst                                                              | `N/336-neu.txt`                                                  |
| Orkumo #354, #355  | gelöst (agents-ui)                                                  | `N/chat-vorher.txt`, `N/chat-nachher.txt`, `N/354-…`, `N/355-…`  |
| Orkumo #356        | gelöst                                                              | `N/356-…`                                                        |
| Orkumo #359        | blockiert: vom Auto-Modus oder einer Berechtigung abgelehnt (E-491) | Änderung liegt ungeprüft im Worktree `orkumo-neutrale-testnamen` |
| Orkumo #363        | blockiert: wartet auf Hape (E-492)                                  | –                                                                |
| Orkumo #364        | gelöst                                                              | `N/364-basis.txt`, `N/364-neu.txt`                               |
| Orkumo #365        | gelöst                                                              | `N/365-neu.txt`                                                  |
| Orkumo #366, #370  | gelöst                                                              | `N/370-366.txt`                                                  |
| Orkumo #415        | gelöst                                                              | `N/415-ansicht.json`, `bun run test:regression befehl`           |
| agents-ui #47, #51 | gelöst (agents-ui)                                                  | Commit `4ee7822`, Tests dort                                     |

## Prüfung

| Prüfung | Orkumo                                             | agents-ui                                  |
| ------- | -------------------------------------------------- | ------------------------------------------ |
| Tests   | `bun run test:run`: 2380 bestanden, 1 übersprungen | `bun run test`: 1445 bestanden             |
| Typen   | `npx tsc --noEmit`: 0 Fehler                       | `bun run typecheck`: 0 Fehler              |
| Lint    | `bun run lint`: 0 Fehler                           | `bun run lint`: 0 Fehler                   |
| Build   | `bun run build`: grün; App für macOS arm64 gepackt | `bun run build`: grün, `dist/` eingecheckt |

Orkumo ist mit dem gepinnten agents-ui (`d611988`) und mit dem neuen Stand grün. Im Lauf mit dem gepinnten Stand scheiterte
einmal `agentContextService` (echtes git-Worktree) unter hoher Last des Macs; einzeln und im Lauf davor bestand der Test. Die Klickbelege gelten für den neuen Stand.

### Verlauf der letzten Läufe

- Der erste Schlusslauf der Abläufe scheiterte dreimal. Zweimal blieb das Fenster nach dem Neuladen leer: Orkumo wartete beim Start
  auf Google Fonts. Der Fehler ist nachgestellt und behoben (Klickprüfung 48, `test/startOffline.test.js`).
- Einmal meldete das Fenster „Found unexpected null“. Der Text steht im Webview von VS Code (code-server), nicht in Orkumo. Das
  Skript schreibt solche Fehler seitdem ins Protokoll, statt den Ablauf scheitern zu lassen. Im grünen Lauf trat er nicht mehr auf.
- Danach liefen alle Prüfungen durch: 30 von 30 Abläufen, Absturz, Verlust, Token und Chat, mit agents-ui `932a5e7`. Die eine spätere
  Änderung an der App (`9487877`, Menüpunkt „Show Workflows“) prüfen die ganze Klickliste und die Tests von agents-ui.
- Zwei Klickläufe scheiterten bei einer Systemlast von fast 200 an Wartezeiten, bei ruhigerem Mac bestanden alle 54.

## Nachstellen

Im Orkumo-Worktree, agents-ui liegt als `../agents-ui-alle-funktionen` daneben:

```sh
export PW=<Ordner von playwright> MODULES=<gebaute Module samt mw-workflow> GITHUB=stub CLI=echt MODELL_PORT=4397 \
  HANDOFF=<Skill-Ordner handoff-reset>
APP=/tmp/claude/ork/mac-arm64/Orkumo.app
# packt die App aus beiden Worktrees und klickt jede Funktion einmal
BUILD=1 AGENTS_UI=../agents-ui-alle-funktionen \
  bash scripts/review/funktionen-lauf.sh $APP scripts/review/funktionen-klick.cjs klick
PHASES="1 2" VIDEO=1 bash scripts/review/funktionen-lauf.sh $APP scripts/review/funktionen-ablaeufe.cjs ablaeufe
bash scripts/review/funktionen-lauf.sh $APP scripts/review/funktionen-verlust.cjs verlust
# für die Absturzprüfung kommen zwei Testmodule zu den gebauten Modulen
cp -R "$MODULES" /tmp/claude/module && cp -R test/fixtures/absturz/* /tmp/claude/module/
MODULES=/tmp/claude/module bash scripts/review/funktionen-lauf.sh $APP scripts/review/funktionen-absturz.cjs absturz
```

## PR-Blöcke

1. agents-ui `feat/alle-funktionen` (`d611988..HEAD`): Chat, Start, Liste, Vorschau, Dialoge.
2. Orkumo Block A, Issues (`f74c26b4..f9d8a96b`): #356, #365, #336, #364, #366, #370, #415.
3. Orkumo Block B, Absturztrennung (`5c4ff588`).
4. Orkumo Block C, Alltag und Belege (`5c4ff588..HEAD`): Stop, VS Code, Fokus, Entwürfe, Einstellungen, Prüfskripte.

Reihenfolge: zuerst 1. Danach in Orkumo den Pin auf diesen Merge heben (`package.json`, `bun install`) und 2 bis 4 auf einmal
übernehmen, damit nur eine Version entsteht.

Nach dem Update ist nichts von Hand nötig: Auch Orchestratoren von vor dieser Version oder von außerhalb von Orkumo
berichten sofort (#336, E-497, siehe „Folgeauftrag A-175“).
