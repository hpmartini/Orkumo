# Console: 404 `modules/mesh/peers` (review round 1, finding 4)

The cluster module (DevHub-pro, `dist/cluster/ui.js`) asks `${base}/modules/mesh/peers`. The
fixture links only the `workflows` and `cluster` modules; no `mesh` module serves that route, so
the server answers 404 without any UI involved:

```
$ curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3691/api/modules/mesh/peers
404
```

The 404s appear wherever the Cluster view renders (plain `/cluster` or a split pane); this change
adds no request. Not an error of this branch; the console is otherwise clean (0 errors in the
Electron e2e, 0 in the recorder probe).

## Nachtrag

Behoben: die Fixture verlinkt jetzt einen mesh-Stub (`scripts/review/fixture-modules/mesh`, leere Peer-Liste, kein `tailscale`). Web-e2e danach 43/43, Konsole 0 Fehler. Die e2e hält sich unter das Server-Limit (500 API-Requests/min; ein Seitenaufruf ≈ 30).
