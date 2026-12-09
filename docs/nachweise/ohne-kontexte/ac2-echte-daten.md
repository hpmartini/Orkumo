# AC-2: Start auf Kopie der echten settings.json + config.json (2026-12-09T21:45:34Z)

## Server-Log (Fehler/Warnungen/Settings)

4:[Settings] project contexts removed (backup suffix .bak-2026-12-09T21-45-25-527Z)
7:⚠️ Database connection failed: password authentication failed for user "postgres"

## Backup = Original byte-gleich

backup: settings.json.bak-2026-12-09T21-45-25-527Z
cmp: identisch

## Schlüssel vorher/nachher (nur Namen, keine Werte)

entfernt: ['activeContextId', 'contextState', 'contexts']
neu: []
unverändert: ['agentView', 'apiKeys', 'archived', 'autoUpdate', 'board', 'customCommands', 'customNames', 'customPorts', 'customProjects', 'dismissedRecommendations', 'favorites', 'favoritesSortMode', 'keyboardShortcuts', 'linkKeys', 'linkTarget', 'preferredIDEs', 'projectMerges', 'remoteAccess', 'snoozedRecommendations', 'version']
geändert: []
vorher aktiv: all Kontexte: 9 geparkt: 9

## Laufende Routen

GET /api/agents 200
GET /api/settings/agent-view 200
GET /api/settings 200
GET /api/apps 200
GET /api/contexts 404

## Zweiter Start: kein zweites Backup

backups: 1
6:⚠️ Database connection failed: password authentication failed for user "postgres"
