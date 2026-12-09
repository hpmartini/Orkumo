# Kopfbereich: impeccable-Kritik des Ist-Stands (AC-1)

> ⚠️ DEGRADED: single-context (Vertrag: keine Subagenten-Fan-outs). Bewertung durch den Worker selbst,
> Nielsen-Heuristiken + kognitive Last nach impeccable `critique`; Rückfragen übersprungen (Lauf autonom).

Basis: `main` 06e2fed + agents-ui v0.4.71, isolierte Instanz mit belebter Fixture (8 Kontexte, 2
Orchestratoren gesplittet, Inbox 6/3, 26 Threads). Screens: `vorher/<breite>-<single|split>-<side|tabs>.png`
bei 1024 (Fenster-Minimum, `electron/main.js` minWidth) / 1280 / 1600 / 2560. Messung: `vorher/check.md`
(`scripts/review/kopf-header-check.cjs`) → **FAIL, 60 Befunde**; nur 2560 sauber.

## Aufbau (5 Zeilen Kopf)

1. TitleBar: Kontext-Tabs, Gruppieren, Neuer Kontext, Main, Suche
2. Agents-Leiste: New task, Zähler, Fokus-Hinweis (F6), Modell, `{}` JSON, Refresh, Einstellungen, Hilfe
3. Workspace-Tabs (Pane-Tabs, Layout-Schalter)
4. Pane-Kopf: Name, Rolle, Zustand, Show in Status, Inbox n/m, Schritte, nur Prompts, Terminal, ⋯, eigener Tab, schließen
5. Thread-Leiste: Main, Thread-Tabs, All threads (n), +, Layout

## Befunde nach Schwere

| #   | Schwere | Ort           | Befund                                                                                                                               | Heuristik                                          | Breiten                |
| --- | ------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | ---------------------- |
| 1   | P0      | TitleBar      | Kontext-Tabs schieben „New context“ und „Group contexts…“ aus dem Fenster, letzte Tabs angeschnitten; ohne Scrollen nicht erreichbar | H3 Kontrolle, H7 Effizienz                         | 1024, 1280             |
| 2   | P1      | Agents-Leiste | `flex-wrap`: 9 Dinge dauerhaft sichtbar, Leiste bricht auf 2 Zeilen (66–71 px); Einstellungen/Hilfe landen allein in Zeile 2         | H8 Minimalismus, kognitive Last (>7 Elemente)      | 1024, 1280             |
| 3   | P1      | Pane-Kopf     | bricht im Split auf 2 Zeilen (55 px); Host-Buttons „Show in Status“/„Inbox 6/6“ nehmen ~200 px                                       | H4 Konsistenz (Terminal-Pane faltet bereits ins ⋯) | 1024, 1280, 1600 split |
| 4   | P1      | Thread-Leiste | horizontale Scrollleiste (790>782 px, 629>626 px): px-Schätzung (190 px/Tab) ≠ echte Breite, Tabs `shrink-0` + `overflow-x-auto`     | H1 Sichtbarkeit, AC-3                              | 1280 split, 1600       |
| 5   | P2      | Workspace-Tab | Session-Id (`553b5df9`) verdrängt den Namen („Release 4…“)                                                                           | H2 Sprache des Nutzers                             | ≤1600 split            |
| 6   | P2      | Agents-Leiste | Fokus-Hinweis und Modell-Label (selten gebraucht) stehen gleichrangig neben Status-Zählern (oft gebraucht)                           | H8, Hierarchie                                     | alle                   |
| 7   | P3      | Agents-Leiste | `{}`-Button ohne sichtbare Beschriftung, Bedeutung nur über Tooltip                                                                  | H6 Wiedererkennen statt Erinnern                   | alle                   |
| 8   | P3      | Kontext-Tabs  | Scroll-Pfeile links/rechts statt Überlauf-Menü; aktiver Kontext kann außer Sicht sein                                                | H1, H7                                             | 1024, 1280             |

Nielsen (0–4, Kopf gesamt): H1 2 · H2 3 · H3 2 · H4 2 · H5 3 · H6 3 · H7 2 · H8 1 · H9 3 · H10 3.
Kognitive Last: Agents-Leiste 9 gleichrangige Elemente, Pane-Kopf 11 → über der 7±2-Schwelle.

## Ursachen (RC)

- RC 1: TitleBar-Wrapper `overflow-hidden`, ContextTabs ohne `min-w-0` → rechte Buttons abgeschnitten
- RC 2: Agents-Leiste `flex-wrap`, alles immer sichtbar
- RC 3: ChatPane-Kopf `flex-wrap` bei schmaler Pane, Host-Buttons immer mit Text
- RC 4: ThreadTabs-Schätzung + `overflow-x-auto` statt schrumpfender Tabs
- RC 5: Tab-Name und Id gleich stark schrumpfend

Nicht Kopf, beobachtet: 1024 vertikaler Split – Fragekarte der Pricing-Pane überlappt den Composer;
1024 – Werkzeugleiste der Agentenliste (Status/Attention/Filter) bricht um.
