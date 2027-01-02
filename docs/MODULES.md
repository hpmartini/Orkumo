# Optional Modules

At start the server loads optional modules from a directory; "Module neu laden" loads them again without a restart (see Lifecycle). No directory, no modules: no routes, no UI, nothing in the build changes. Modules are how separately distributed features plug into Orkumo without touching this repo.

## Location

`DEVHUB_PREMIUM_DIR` if set, otherwise `<dataPath>/modules`:

| Mode             | Default                                 |
| :--------------- | :-------------------------------------- |
| Dev / standalone | `data/modules` (gitignored via `data/`) |
| Electron         | `<userData>/modules`                    |

The default is not cwd-relative (packaged Electron starts with cwd `/`). To use a checkout elsewhere, put it in `.env.local`:

```sh
DEVHUB_PREMIUM_DIR=/path/to/modules   # contains one subdirectory per module
```

## Layout and contract

One subdirectory per module with an `index.js` (ESM; the module needs `"type": "module"` in its own `package.json`):

```js
export default {
  id: 'my-module', // /^[a-z0-9-]+$/, unique; becomes the URL segment
  name: 'My Module',
  ui: './ui.js', // optional, path inside the module directory
  mode: {
    label: 'My Module',
    icon: 'Puzzle',
    keywords: 'search words',
    scoped: false,
    orchestratorFilter: false,
    rail: false,
  }, // optional, needs ui
  slot: 'agents-rail', // optional, needs ui, excludes mode: where the UI renders (see Slots)
  version: '1.2.0', // optional, shown in the admin panel; else package.json `version`
  settings: { label: 'Open settings', hint: 'optional tooltip', to: '/my-module?view=settings' }, // optional, see Settings link
  async register(ctx) {}, // may be async
};
```

Ids of host routes (`dashboard`, `usage`, `agents`, `board`, `code`, `pulls`) are reserved: a module with such an id is skipped.

### Modes

A module with `mode` brings its own work mode, like Board or Code:

| Field                | Content                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| route                | `/<id>`; the shell keeps the module UI mounted and tells it whether the mode is visible                                                                                                                                                                                                                                                                                                                                           |
| `label`              | name in the title-bar toggles, the agents rail and the command palette (`Open <label>`)                                                                                                                                                                                                                                                                                                                                           |
| `icon`               | optional lucide icon name from the host allowlist (`Workflow`, `Puzzle`, `Boxes`, `Sparkles`, `Layers`); unknown or missing -> `Puzzle`                                                                                                                                                                                                                                                                                           |
| `keywords`           | optional palette search words                                                                                                                                                                                                                                                                                                                                                                                                     |
| `scoped`             | optional; `true` adds `View <label>` to a repo group and `Show <label>` to an agent with board issues, opening `/<id>?repo=owner/name[&agent=<jobId>]`                                                                                                                                                                                                                                                                            |
| `orchestratorFilter` | optional; `true` adds `Show in <label>` to every orchestrator pane (tab and split): it toggles that pane between the agent and the mode's UI, mounted with `host.pane = { orchestrator }` and `search` `orchestrator=<role id, else agent id>`; same button or Esc goes back                                                                                                                                                      |
| `rail`               | optional; `true`: while the mode is visible the agents rail column is the mode's (`host.rail`, an empty element it renders its own items into, like Chats mode), and agent tabs can show beside it: `host.openAgent` opens one there, `host.showWorkspace(true/false)` switches the main area between the tabs and the mode's UI (`host.workspace`). Small screens (below `md`) and a collapsed rail (Cmd/Ctrl+B) hide the column |

Without the module there is no route, no toggle, no palette entry, no rail entry; `/<id>` redirects to `/dashboard` like any unknown path (`/` itself opens `/agents`).

### Settings link

`settings: { label, hint?, to }` puts a button `label` (tooltip `hint`) next to the module in Admin panel → Modules; it navigates to the app path `to` (must start with `/`, `//` is refused) and closes the panel. Usually a page of the module's own mode. A malformed `settings` skips the module like any contract violation.

`ctx`:

| Field                | Content                                                                                                                   |
| :------------------- | :------------------------------------------------------------------------------------------------------------------------ |
| `id`, `dir`          | the module id and its directory                                                                                           |
| `dataDir`            | `<dataPath>/module-data/<id>` for the module's own files; not created by the host                                         |
| `router`             | Express router mounted at `/api/modules/<id>`                                                                             |
| `services`           | see below                                                                                                                 |
| `logger`             | `info`/`warn`/`error`, prefixed `[module:<id>]`                                                                           |
| `onUpgrade(handler)` | WebSocket upgrades under `/api/modules/<id>/...` go to `handler(req, socket, head)` (Node `upgrade` event arguments)      |
| `addAuthorizer(fn)`  | sync `fn(req)`; `=== true` lets a non-local request in without the pairing token (only with remote access on)             |
| `isViaServe(req)`    | `true` when the request came in under the serve path secret, i.e. was relayed by `tailscale serve` (see Authorizers)      |
| `isOwner(req)`       | `{ ok, via }`, see Owner check                                                                                            |
| `serveSecret()`      | that secret, for the setup command `tailscale serve … http://127.0.0.1:<port>/<secret>`; file `<data>/serve-secret` (600) |
| `onDispose(fn)`      | `fn()` (may be async) runs when the module is unloaded; end timers, watchers, servers, listeners here (see Lifecycle)     |

`onUpgrade` and `addAuthorizer` take effect only after `register` succeeded, like the routes.

### WebSocket upgrades

The server has one `upgrade` dispatcher. It refuses a browser `Origin` that is neither a CORS origin nor the page's own host (`403`; browsers apply no CORS to WebSockets), then applies the same check as HTTP requests (`remoteAccess.isAuthorized`: local request, pairing token or a module authorizer; otherwise `401`), then routes `/api/pty` to the host PTY server and `/api/modules/<id>/...` to that module's `onUpgrade` handler; anything else gets `404`. The handler owns the socket: it either completes the handshake (e.g. relays it raw to another server) or writes an HTTP error and destroys the socket. A throwing handler gets `500`.

### Authorizers

An authorizer widens who may call the whole API, not only the module's routes, so it must be narrow and sync (it also runs for WebSocket upgrades). A throwing authorizer counts as a no. Example: the mesh module accepts a request that `tailscale serve` relayed for the machine owner's own tailnet login (`Tailscale-User-Login`, which serve overwrites on every request) from one of the owner's own devices (the last `X-Forwarded-For` hop, checked against `tailscale status`). Never trust an identity header alone: check it against a source the client cannot write. An identity header proves the device, not the page: also refuse cross-site browser requests (`Sec-Fetch-Site` other than `same-origin`/`none`, or an `Origin` without it), or any site open in the owner's browser can call the API (CSRF). Headers a proxy on this machine adds prove nothing on their own either: every local process reaches the loopback port and can set them. `ctx.isViaServe(req)` closes that: with `tailscale serve` pointed at `http://127.0.0.1:<port>/<ctx.serveSecret()>`, only requests it relayed arrive under that path (a Unix socket would be tighter, but tailscaled on macOS cannot reach one).

### Owner check

The global gate records how each request passed it: `local` (direct loopback request), `open` (remote access off), `authorizer` (a module authorizer said yes; checked before the token) or `token` (pairing token). Routes that change the machine's own setup (services, configuration) call `ctx.isOwner(req)`:

- `{ ok: true, via: 'local' }`: this machine's own UI, the same check as the `_status`/`_reload` routes (loopback request with a loopback or no `Origin`, or the Electron renderer).
- `{ ok: true, via: 'authorizer' }`: a module authorizer let the request in (e.g. the owner's other device through `tailscale serve`).
- `{ ok: false, via: null }`: everything else, notably a request that passed with the pairing token alone, a foreign `Origin` on loopback, or a relayed request while remote access is off.

`ctx.services`:

| Service                        | Content                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| :----------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentService`, `boardService` | the host services (`agentService.listSessions`, `boardService.getBoard`, ...)                                                                                                                                                                                                                                                                                                                                                             |
| `db`                           | `{ getDb, isDatabaseConnected }`                                                                                                                                                                                                                                                                                                                                                                                                          |
| `getBoardSettings()`           | `{ source, ... }` board source from the admin settings                                                                                                                                                                                                                                                                                                                                                                                    |
| `findRepoInKnownDirs(slug)`    | local checkout of `owner/name` in the configured project dirs, or throws                                                                                                                                                                                                                                                                                                                                                                  |
| `getAgentContexts()`           | `{ [jobId]: AgentContext }` (repo, worktree, PRs of each agent)                                                                                                                                                                                                                                                                                                                                                                           |
| `workflow`                     | workflow provider contract ([WORKFLOW_PROVIDER.md](WORKFLOW_PROVIDER.md)): `provider()` -> provider info plus `control` (ops without argv) or null, `context(itemId, { refresh })` -> `{ source, item, state }` (`state` = `item.workflow?.state ?? null`; 404 if not on the board), `start(url)` -> StartResult, `applyGo(ctx, go)` -> `{ status, body }`, `control(op, { issue?, input? })` -> `{ code, data, stderr }` (see "control") |
| `agentLimiter`, `validate`     | the host's rate limiter middleware and `validate(zodSchema)`; `zod` is the host's `z`, so module routes validate like host routes                                                                                                                                                                                                                                                                                                         |
| `sendError(res, error)`        | error response with `error.status` (default 500)                                                                                                                                                                                                                                                                                                                                                                                          |

Modules must not import host packages (`express`, ...): the Electron bundle has no `node_modules` for them. Everything the host offers comes through `ctx`; a module with its own dependencies bundles them.

## API

- `GET /api/modules` -> `[{ id, name, ui, mode?, slot? }]` (`ui`: boolean; `mode`: `{ label, icon?, keywords?, scoped?, orchestratorFilter?, rail? }`; `slot`: `'agents-rail'`). `[]` without modules.
- `GET /api/modules/<id>/ui.js` is reserved for the module's UI bundle (only if `ui` is set).
- `GET /api/modules/_ui.css` -> one stylesheet with the Tailwind classes of every loaded `ui.js` and of the host, compiled on the first request after a (re)load.
- `GET /api/modules/_status` -> one row per module directory of the last load: `{ entry, id?, name?, version, status: 'loaded'|'error', error?, settings? }` (`version`: the `version` string of the default export, else the module's `package.json` `version`, else `null`; `settings`: the module's settings link). `POST /api/modules/_reload` reloads and answers the same rows. Both only for this machine's own UI (loopback request with a loopback or no `Origin`, or the Electron renderer), else `403`. `_` cannot start a module id, so they never shadow a module route.

## Lifecycle

Load at server start, then again on every reload: Admin panel → Module → "Module neu laden", or the palette command `Reload modules`. A reload

1. unloads every module, last loaded first: its routes, upgrade handler, authorizers and workflow provider go away, then its `onDispose` callbacks run (last registered first, each at most 5 s; a throwing or hanging one is logged and skipped);
2. loads the module directories of the start again, like at start. `index.js` is imported under a new URL (`?v=<n>`), so Node evaluates it anew; relative imports of it stay cached, so a module that wants to be reloadable ships one bundled file;
3. answers the per-module rows (above). The shell then refetches the module list, unmounts every module UI and imports its `ui.js` under a new URL, without a page reload. A module that is gone loses its mode and slot; a new one appears.

Reloads (and the start load) run one after another. A module that fails on reload is gone until the next reload that succeeds; the others are unaffected. Old instances are not freed: Node keeps every evaluated `index.js` in its module cache and the browser every imported `ui.js` (a bundle with its own copy of a library like Three.js warns about multiple instances). A restart clears both. What an old instance keeps running is the module's business, through `onDispose`.

A module without `onDispose` that starts a timer (`setInterval`), a server or a listener on a host service keeps it running after a reload, next to the new instance. Register the cleanup right where the resource starts:

```js
async register(ctx) {
  const timer = setInterval(refresh, 30_000);
  ctx.onDispose?.(() => clearInterval(timer)); // `?.`: hosts before the reload feature have no onDispose
}
```

`onDispose` callbacks also run when `register` throws, so what `register` started before failing ends too.

## Frontend

The shell renders `ModuleSlot` (`components/ModuleSlot.tsx`). For each module with `ui` it does `import('/api/modules/<id>/ui.js')` and calls the export:

```js
export function mount(el, host) {
  // el: an empty div owned by the module; render with any framework into el
  return {
    update(host) {}, // host state changed (mode shown/hidden, query string)
    unmount() {},
  };
  // a plain function return is still accepted as cleanup (no updates)
}
```

The host's Tailwind (v3) classes, including its own colours (`bg-gray-850`, `bg-sel`), work in `ui.js`: the server compiles them (`_ui.css`) and the shell loads the sheet before `mount`. It finds classes by scanning the file, so write them out: `` `bg-${color}-500` `` is not found.

`host` (a fresh object on every `update`):

| Field                                                                                               | Content                                                                                                                                                                                                                                                                                                                              |
| :-------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `active`                                                                                            | the module's mode is visible (poll only while true); `true` for slot UIs                                                                                                                                                                                                                                                             |
| `search`                                                                                            | query string of the current route, e.g. `?repo=owner/name`                                                                                                                                                                                                                                                                           |
| `navigate(to)`, `setSearch(params)`                                                                 | host router navigation; `setSearch({})` clears the query                                                                                                                                                                                                                                                                             |
| `apiBase`                                                                                           | API base URL (`/api` + backend prefix; absolute in Electron)                                                                                                                                                                                                                                                                         |
| `toast.success(msg)`, `toast.error(msg)`                                                            | host toasts                                                                                                                                                                                                                                                                                                                          |
| `urls.code(path)`, `urls.board(repo, agent?)`, `urls.agent(jobId)`                                  | routes of the host modes                                                                                                                                                                                                                                                                                                             |
| `agentTarget`, `setAgentTarget(target)`                                                             | instance the AgentsView talks to, see Agent target                                                                                                                                                                                                                                                                                   |
| `backend`                                                                                           | instance the whole UI talks to or `null`, see Backend target                                                                                                                                                                                                                                                                         |
| `connectBackend(prefix, label)`, `disconnectBackend()`                                              | switch the whole UI to an instance and back; both reload                                                                                                                                                                                                                                                                             |
| `pane`                                                                                              | `{ orchestrator }` when the UI is shown inside that orchestrator's agent pane (`orchestratorFilter`); `search` is then fixed, `setSearch` does nothing. `{ orchestrator, task: { project, task } }` in the maximised threads panel: show that report task's details (first `orchestratorFilter` module); Esc goes back to the thread |
| `instruct({ orchestrator, orchestratorName?, entry? \| task: { project, task }, title, project? })` | Opens the Instruct dialog: one message about that report item to its orchestrator, with images and files; the server adds the context header (`POST /api/orchestrator/reports/:id/instruct`)                                                                                                                                         |
| `openAgent(jobId, target?)`                                                                         | opens agent `jobId` of instance `target` (`''` or a module prefix, the `setAgentTarget` rule; else ignored) in a tab once it is listed: sets the agent target, then attaches it; in a `rail` mode beside the rail, else in Agents                                                                                                    |
| `rail`, `workspace`, `showWorkspace(visible)`                                                       | `rail` modes only (else `null`, `false`, no-op): the rail column element while the mode is visible; whether agent tabs show in place of the mode's UI; switch between both                                                                                                                                                           |

Modules with `ui` but without `mode` or `slot` render in the shell's module slot (`components/ModuleSlot.tsx`); modes render in their own pane, slot UIs at their slot.

### Slots

| `slot`        | Place                                                                                   |
| :------------ | :-------------------------------------------------------------------------------------- |
| `agents-rail` | agents header, right after the [New task \| ⌄] button; inline, keep it one control high |

A slot UI gets the same `mount(el, host)` contract with `active: true`. Without a module with that slot nothing renders there.

### Agent target

`host.agentTarget` is `''` (this machine) or an API prefix of a module route, e.g. `/modules/mesh/peer/<host>` (`utils/agentTarget.ts`). With a prefix set, the AgentsView sends every `/api/agents/*` call to `/api<prefix>/agents/*` and opens agent PTYs at `/api<prefix>/pty` on the local server; the module relays them. The agent view settings (`/api/settings/agent-view`), Code mode, board and everything else stay local.

- `setAgentTarget(target)` accepts only `''` or `/modules/<id>/...` (`[A-Za-z0-9._~-]` segments); anything else is ignored. Every UI module gets a fresh host on a change.
- A terminal's row id is its process id, which two machines can share: a peer's row is `interactive-<pid>@<target>` in the page (`rowIdOn`), requests carry the plain id (`serverId`). Orchestrator marks and roles are read from and saved to the instance of each session (`services/agentMarks.ts`, #364); everything else in the view settings is this machine's.
- `POST /orchestrator/reports` wants the session's own token (`X-Orkumo-Session-Token`, set by the `orkumo` CLI; #336), on every instance.
- A session or chat id remembers the target it was first listed on: an open tab keeps talking to its instance after a switch, and a switch closes or re-attaches nothing. Tabs of other instances are not pruned while their instance is not picked.
- The prefix module answers `<prefix>/agents/*` like `/api/agents/*` and an upgrade at `<prefix>/pty` like `/api/pty`; it must refuse to relay to anything but the instances it knows.

### Backend target

`host.backend` is `null` (this machine) or `{ prefix, label }`: the whole UI then talks to another Orkumo instance through a module route of the local server, e.g. `/modules/mesh/peer/<key>` (`utils/backendTarget.ts`). Unlike the agent target it covers everything: `API_BASE_URL` becomes `/api<prefix>` (so `host.apiBase`, module lists and module UIs too), `getWsUrl('/api/...')` inserts the prefix right after `/api`, `getSSEUrl` follows `API_BASE_URL` (`utils/apiConfig.ts`). An agent target is appended on top, after `API_BASE_URL`.

- `connectBackend(prefix, label)` accepts a prefix by the agent-target rule (`/modules/<id>/...`, `[A-Za-z0-9._~-]` segments, none of them `.` or `..`) and a non-empty label of at most 80 characters; it stores `{ prefix, label }` as JSON under the localStorage key `orkumo.backend` and reloads the window. Invalid input is ignored. `disconnectBackend()` removes the key and reloads.
- Read once at load, so no request, stream or cached state of one instance survives a switch. An invalid stored value counts as `null` and is removed.
- While connected the shell shows its own bar in every mode, also while the shell is still loading: "Verbunden mit <label>" and "Trennen" (`components/BackendBar.tsx`). The way back never depends on a module of the remote instance.
- The prefix module relays `<prefix>/<rest>` to `/api/<rest>` of the instance for every route, plus the upgrades at `<prefix>/pty` and `<prefix>/code-server/proxy/...`; it must refuse to relay to anything but the instances it knows.
- Code mode: with a backend, the VS Code iframe loads `${API_BASE_URL}/code-server/proxy/?folder=<abs path>`, code-server of that instance, started by the same `/code-server/status|start` calls, which go there too. The same proxy URL is used locally when `/code-server/status` reports `socket: true` (below). Otherwise nothing changes (`VITE_CODE_SERVER_URL` or `http://127.0.0.1:8080`).

`/api/code-server/proxy/<rest>` (`server/services/codeServerProxy.js`) reverse-proxies HTTP and WebSocket upgrades to code-server's `/<rest>` with the prefix stripped and the query kept; `/api/code-server/proxy` redirects to `proxy/` so code-server's relative URLs resolve. Same gates as every `/api` route and upgrade (origin, pairing token, authorizers). The pairing token (header and `token` query) and the renderer secret are dropped, cookies pass. `Host` and a present `Origin` are rewritten to the upstream, hop-by-hop headers are dropped both ways. An upgrade code-server does not complete within 10 s gets 504; a browser that leaves earlier cancels it. Not rate limited: the proxy sits before the global limiter, and the limiter skips the proxy through a module relay (`/api/modules/<id>/.../code-server/proxy/...`), since VS Code loads hundreds of assets per window.

Paired clients (iOS app, Electron with `ORKUMO_REMOTE`) send the pairing token in the `token` query on every WebSocket upgrade under `/api` (PTY, relayed PTYs, code-server). The VS Code iframe itself is a plain HTTP navigation that carries no token, so VS Code through the proxy works only from the machine's own UI (loopback), not over a token-paired connection.

code-server runs with `--auth none`, so where it listens is its access control. With trusted loopback (default) it binds `127.0.0.1:<codeServerPort>`. With `DEVORBIT_TRUST_LOOPBACK=false` (shared host: other local users or containers reach loopback) it listens on the Unix socket `<data>/code-server.sock` with `--socket-mode 600` instead, no TCP port; a stale socket file is removed before start. `/api/code-server/status` and `/start` then answer `socket: true` and `url: null`: only the proxy reaches it. Concurrent `/start` calls share one start. `/stop` stops only a code-server Orkumo started.

`mount(el, host)` instead of a React component on purpose: a bundled module ships its own React copy, and hooks across two React instances crash. Without modules the slot renders nothing. In Electron the import is cross-origin (`file://` -> `localhost`); the server's CORS setup allows it.

## Failure behavior

Import errors, validation errors (bad/duplicate id, `ui` outside the module directory) and exceptions in `register` are logged as `[Modules]` errors and the module is skipped; `_status` shows it with `status: 'error'` and the message. Its routes are mounted only after `register` succeeded, so a failed module leaves no route, and its `onDispose` callbacks run. A `register` that never resolves delays server start and blocks every later reload; there is no timeout.

## Security

Module routes sit behind the host's global rate limiter; use `ctx.services.agentLimiter` and `validate` for anything that runs commands or reads files.

Modules run with full server rights. The trust boundary is write access to the modules directory; only load code you trust. `data/modules` is in `.dockerignore` so module code never lands in an image build context.

## Development

`test/fixtures/premium/placeholder` is an empty module that only registers itself; `test/fixtures/premium/with-mode` brings a mode, `test/fixtures/premium/with-slot` a UI in the `agents-rail` slot. Load it with `DEVHUB_PREMIUM_DIR=$PWD/test/fixtures/premium bun run server` (the `broken-*` siblings there exercise the error path and log errors).

## Workflow provider

A module may declare `workflow` (at most one loaded module): see [WORKFLOW_PROVIDER.md](WORKFLOW_PROVIDER.md). `DEVHUB_PREMIUM_DIR` takes a `:`-separated path list, so a provider shipped by a workflow tool loads next to other modules.
