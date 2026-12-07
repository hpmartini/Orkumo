# Session-Host Phase 2: Messläufe AC-4..AC-7

Skript `scripts/review/session-host-check.mjs`, eigener Dev-Server und Daten-Ordner je Lauf (nie das Live-Orkumo). Build A für das Update = `origin/main` 4b6339a.

## AC-4 + AC-5 (kill -9): `restart`

```
# session host restart 2026-12-07T11:31:19.481Z
worktree <wt> @ 38d751c

## SIGTERM of the server
OK   before: ptmx masters in the server: 0
  queue: second message {"queued":true,"delivered":false}
server SIGTERM: gone after 10.1 s
OK   SIGTERM: claude shclaude1mxd6wgup pid 19977 → 19977, reattached=true
OK   SIGTERM: claude shclaude1mxd6wgup listed with pane and session 47b6a4e0
OK   SIGTERM: omp shomp1mxd6wgup pid 19992 → 19992, reattached=true
OK   SIGTERM: shell shshell1mxd6wgup pid 20003 → 20003, reattached=true
OK   SIGTERM: shell shshell1mxd6wgup scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGTERM: queued message delivered after the restart (state delivered, in transcript: true)

## kill -9 of the server
OK   before: ptmx masters in the server: 0
server SIGKILL: gone after 0.1 s
OK   SIGKILL: claude shclaude1mxd6xldz pid 28061 → 28061, reattached=true
OK   SIGKILL: claude shclaude1mxd6xldz listed with pane and session d072645b
OK   SIGKILL: omp shomp1mxd6xldz pid 28076 → 28076, reattached=true
OK   SIGKILL: shell shshell1mxd6xldz pid 28087 → 28087, reattached=true
OK   SIGKILL: shell shshell1mxd6xldz scrollback kept
OK   after: ptmx masters in the server: 0
OK   cleanup: 0 own processes left

ALL OK
```

## AC-5 Update, gebündelter Build A (dist-server) → Build B (Quelle): `update` mit `ENTRY_A=dist-server/index.js`

```
# session host update 2026-12-07T11:32:36.556Z
worktree <wt> @ 38d751c

## SIGTERM of the server
OK   before: ptmx masters in the server: 0
  queue: second message {"queued":true,"delivered":false}
server SIGTERM: gone after 10.1 s
OK   SIGTERM: claude shclaude1mxd6y4cg pid 32841 → 32841, reattached=true
OK   SIGTERM: claude shclaude1mxd6y4cg listed with pane and session 5c24a4ca
OK   SIGTERM: omp shomp1mxd6y4cg pid 32861 → 32861, reattached=true
OK   SIGTERM: shell shshell1mxd6y4cg pid 32872 → 32872, reattached=true
OK   SIGTERM: shell shshell1mxd6y4cg scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGTERM: queued message delivered after the restart (state delivered, in transcript: true)
OK   cleanup: 0 own processes left

ALL OK
```

## AC-5 Update vom alten Build (origin/main, Shell noch im Server) → B: einmaliger Übergang

```
# session host update 2026-12-07T11:33:30.533Z
worktree <wt> @ 4b6339a
worktree <wtB> @ 38d751c

## SIGTERM of the server + start of build B
FAIL before: ptmx masters in the server: 1
  queue: second message {"queued":true,"delivered":false}
server SIGTERM: gone after 10.0 s
OK   SIGTERM: claude shclaude1mxd6zadf pid 42359 → 42359, reattached=true
OK   SIGTERM: claude shclaude1mxd6zadf listed with pane and session b46b6ca0
OK   SIGTERM: omp shomp1mxd6zadf pid 42396 → 42396, reattached=true
FAIL SIGTERM: shell shshell1mxd6zadf pid 42406 → 47858, reattached=false
FAIL SIGTERM: shell shshell1mxd6zadf scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGTERM: queued message delivered after the restart (state delivered, in transcript: true)
OK   cleanup: 0 own processes left

3 FAILED
```

## AC-6: `reboot`

```
# session host reboot 2026-12-07T11:34:23.390Z
worktree <wt> @ 38d751c

## simulated reboot: agents, holders and server end together
  omp pane runs session - (never prompted)
OK   record holds the claude pane and its session
OK   after the "reboot" no agent, shell or holder runs
OK   claude pane listed after the reboot, resumes fa96a59f: ["--resume","fa96a59f-f254-4e39-ae95-ddf6cdcb45a6"]
OK   resumed claude runs (pid 61504) with the same session id: listed fa96a59f pid 61504
  omp pane after the reboot: no row
OK   shell pane: a new shell in the same folder (pid 64671)
OK   cleanup: 0 own processes left

ALL OK
```

## AC-7 + Stretch (20 Sessions, 3 Arten): `count`

```
# session host count 2026-12-07T11:35:32.680Z
worktree <wt> @ 38d751c

## 20 sessions over 3 kinds
OK   20 sessions run: 20
OK   control: ptmx in a holder (pid 64912): 1
OK   20 sessions: ptmx masters in the server: 0
server SIGTERM: gone after 10.1 s
OK   restart: claude shclaude1mxd71w80 pid 64913 → 64913, reattached=true
OK   restart: claude shclaude1mxd71w80 listed with pane and session c4b39f81
OK   restart: claude shclaude2mxd71w80 pid 64926 → 64926, reattached=true
OK   restart: claude shclaude2mxd71w80 listed with pane and session 12709436
OK   restart: claude shclaude3mxd71w80 pid 64952 → 64952, reattached=true
OK   restart: claude shclaude3mxd71w80 listed with pane and session d86a8d4d
OK   restart: claude shclaude4mxd71w80 pid 64970 → 64970, reattached=true
OK   restart: claude shclaude4mxd71w80 listed with pane and session cad9b21f
OK   restart: omp shomp1mxd71w80 pid 65037 → 65037, reattached=true
OK   restart: omp shomp2mxd71w80 pid 65117 → 65117, reattached=true
OK   restart: omp shomp3mxd71w80 pid 65155 → 65155, reattached=true
OK   restart: omp shomp4mxd71w80 pid 65200 → 65200, reattached=true
OK   restart: omp shomp5mxd71w80 pid 65252 → 65252, reattached=true
OK   restart: omp shomp6mxd71w80 pid 65298 → 65298, reattached=true
OK   restart: omp shomp7mxd71w80 pid 65474 → 65474, reattached=true
OK   restart: omp shomp8mxd71w80 pid 65641 → 65641, reattached=true
OK   restart: shell shshell1mxd71w80 pid 65849 → 65849, reattached=true
OK   restart: shell shshell1mxd71w80 scrollback kept
OK   restart: shell shshell2mxd71w80 pid 65952 → 65952, reattached=true
OK   restart: shell shshell2mxd71w80 scrollback kept
OK   restart: shell shshell3mxd71w80 pid 66149 → 66149, reattached=true
OK   restart: shell shshell3mxd71w80 scrollback kept
OK   restart: shell shshell4mxd71w80 pid 66273 → 66273, reattached=true
OK   restart: shell shshell4mxd71w80 scrollback kept
OK   restart: shell shshell5mxd71w80 pid 66343 → 66343, reattached=true
OK   restart: shell shshell5mxd71w80 scrollback kept
OK   restart: shell shshell6mxd71w80 pid 66386 → 66386, reattached=true
OK   restart: shell shshell6mxd71w80 scrollback kept
OK   restart: shell shshell7mxd71w80 pid 66457 → 66457, reattached=true
OK   restart: shell shshell7mxd71w80 scrollback kept
OK   restart: shell shshell8mxd71w80 pid 66545 → 66545, reattached=true
OK   restart: shell shshell8mxd71w80 scrollback kept
OK   after the restart: ptmx masters in the server: 0
OK   cleanup: 0 own processes left

ALL OK
```

## Nach Review-Runde 2 (8ec385b): `reboot` mit abonnierter Seite (SSE)

```
# session host reboot 2026-12-07T12:13:24.001Z
worktree <wt> @ 8ec385b

## simulated reboot: agents, holders and server end together (a page stays subscribed)
  omp pane runs session - (never prompted)
OK   record holds the claude pane and its session
OK   after the "reboot" no agent, shell or holder runs
OK   claude pane listed after the reboot, resumes 54f84ae5: ["--resume","54f84ae5-808b-40fd-9d47-5d975d151e5a"]
OK   resumed claude runs (pid 61914) with the same session id: listed 54f84ae5 pid 61914
  omp pane after the reboot: no row
OK   shell pane: a new shell in the same folder (pid 64051)
OK   cleanup: 0 own processes left

ALL OK
```

## Nach Review-Runde 2 (8ec385b): `restart`, Queue auch nach kill -9

```
# session host restart 2026-12-07T12:14:39.523Z
worktree <wt> @ 8ec385b

## SIGTERM of the server
OK   before: ptmx masters in the server: 0
  queue: second message {"queued":true,"delivered":false}
server SIGTERM: gone after 10.1 s
OK   SIGTERM: claude shclaude1mxd8g7ga pid 64580 → 64580, reattached=true
OK   SIGTERM: claude shclaude1mxd8g7ga listed with pane and session cd1897b3
OK   SIGTERM: omp shomp1mxd8g7ga pid 64792 → 64792, reattached=true
OK   SIGTERM: shell shshell1mxd8g7ga pid 64836 → 64836, reattached=true
OK   SIGTERM: shell shshell1mxd8g7ga scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGTERM: queued message delivered after the restart (state delivered, in transcript: true)

## kill -9 of the server
OK   before: ptmx masters in the server: 0
  queue: second message {"queued":true,"delivered":false}
server SIGKILL: gone after 0.1 s
OK   SIGKILL: claude shclaude1mxd8hehv pid 74741 → 74741, reattached=true
OK   SIGKILL: claude shclaude1mxd8hehv listed with pane and session 6eb308fd
OK   SIGKILL: omp shomp1mxd8hehv pid 74813 → 74813, reattached=true
OK   SIGKILL: shell shshell1mxd8hehv pid 74824 → 74824, reattached=true
OK   SIGKILL: shell shshell1mxd8hehv scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGKILL: queued message delivered after the restart (state delivered, in transcript: true)
OK   cleanup: 0 own processes left

ALL OK
```

## Nach Review-Runde 2 (38803d2): `update` gebündelt → Quelle

```
# session host update 2026-12-07T12:20:32.604Z
worktree <wt> @ 38803d2

## SIGTERM of the server
OK   before: ptmx masters in the server: 0
  queue: second message {"queued":true,"delivered":false}
server SIGTERM: gone after 10.1 s
OK   SIGTERM: claude shclaude1mxd8nrhy pid 15873 → 15873, reattached=true
OK   SIGTERM: claude shclaude1mxd8nrhy listed with pane and session bed351e9
OK   SIGTERM: omp shomp1mxd8nrhz pid 15898 → 15898, reattached=true
OK   SIGTERM: shell shshell1mxd8nrhz pid 15921 → 15921, reattached=true
OK   SIGTERM: shell shshell1mxd8nrhz scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGTERM: queued message delivered after the restart (state delivered, in transcript: true)
OK   cleanup: 0 own processes left

ALL OK
```

## Nach Review-Runde 2 (Threads): `restart` (SIGTERM + kill -9) und `update` mit Thread-Prüfung

```
# session host restart 2026-12-07T12:24:13.952Z
worktree <wt> @ 47fe56d

## SIGTERM of the server
OK   before: ptmx masters in the server: 0
  queue: second message {"queued":true,"delivered":false}
  thread: settings 200, opened 201 81507ebe-ac3c-4105-bf55-b335719f4a84
server SIGTERM: gone after 10.0 s
OK   SIGTERM: claude shclaude1mxd8siod pid 44599 → 44599, reattached=true
OK   SIGTERM: claude shclaude1mxd8siod listed with pane and session 153e6f87
OK   SIGTERM: omp shomp1mxd8siod pid 44614 → 44614, reattached=true
OK   SIGTERM: shell shshell1mxd8siod pid 44636 → 44636, reattached=true
OK   SIGTERM: shell shshell1mxd8siod scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGTERM: queued message delivered after the restart (state delivered, in transcript: true)
OK   SIGTERM: threads kept (1 before, 1 after, 81507ebe-ac3c-4105-bf55-b335719f4a84 listed: true)

## kill -9 of the server
OK   before: ptmx masters in the server: 0
  queue: second message {"queued":true,"delivered":false}
  thread: settings 200, opened 201 6ccf36d5-866c-49b6-8451-96a8b1576065
server SIGKILL: gone after 0.1 s
OK   SIGKILL: claude shclaude1mxd8ttd7 pid 56437 → 56437, reattached=true
OK   SIGKILL: claude shclaude1mxd8ttd7 listed with pane and session 93e0043c
OK   SIGKILL: omp shomp1mxd8ttd7 pid 56527 → 56527, reattached=true
OK   SIGKILL: shell shshell1mxd8ttd7 pid 56586 → 56586, reattached=true
OK   SIGKILL: shell shshell1mxd8ttd7 scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGKILL: queued message delivered after the restart (state delivered, in transcript: true)
OK   SIGKILL: threads kept (1 before, 1 after, 6ccf36d5-866c-49b6-8451-96a8b1576065 listed: true)
OK   cleanup: 0 own processes left

ALL OK

# session host update 2026-12-07T12:25:55.049Z
worktree <wt> @ 47fe56d

## SIGTERM of the server
OK   before: ptmx masters in the server: 0
  queue: second message {"queued":true,"delivered":false}
  thread: settings 200, opened 201 55e8872c-41aa-4e09-bce1-7bdbf5eee07a
server SIGTERM: gone after 10.1 s
OK   SIGTERM: claude shclaude1mxd8uoaq pid 65474 → 65474, reattached=true
OK   SIGTERM: claude shclaude1mxd8uoaq listed with pane and session 1a200f0c
OK   SIGTERM: omp shomp1mxd8uoaq pid 65489 → 65489, reattached=true
OK   SIGTERM: shell shshell1mxd8uoaq pid 65500 → 65500, reattached=true
OK   SIGTERM: shell shshell1mxd8uoaq scrollback kept
OK   after: ptmx masters in the server: 0
OK   SIGTERM: queued message delivered after the restart (state delivered, in transcript: true)
OK   SIGTERM: threads kept (1 before, 1 after, 55e8872c-41aa-4e09-bce1-7bdbf5eee07a listed: true)
OK   cleanup: 0 own processes left

ALL OK
```
