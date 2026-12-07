# AC-1 Messlauf 2026-12-05T22:06:22.786Z

worktree <wt> @ 530ba93, port 3471, data <data>

## Szenario: Server SIGTERM

### vorher (SIGTERM)

server pid 27845, ptmx im Server: 1

- claude: pid 30155 LEBT, ppid 29912, ptmx im Elternprozess 1
- omp: pid 30869 LEBT, ppid 30533, ptmx im Elternprozess 1
- shell: pid 31262 LEBT, ppid 27845, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
27845 27662 27570 R    304624 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
29912 27845 29912 Ss    46400 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
30533 27845 30533 Ss    47216 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
30155 29912 30155 Rs+  364400 claude --session-id 878d23cc-3785-4c8a-b635-4d00164c68e8
30869 30533 30869 Ss+  341168 /opt/homebrew/bin/omp --config <data>/omp-skills.json
31262 27845 31262 Rs+   10288 /bin/zsh --login
```

Server 27845 nach SIGTERM beendet nach 10.7 s

### nach SIGTERM, Server weg

server pid -

- claude: pid 30155 LEBT, ppid 29912, ptmx im Elternprozess 1
- omp: pid 30869 LEBT, ppid 30533, ptmx im Elternprozess 1
- shell: pid 31262 TOT, ppid -, ptmx im Elternprozess -

```
  PID  PPID  PGID STAT    RSS COMMAND
29912     1 29912 Ss    46528 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
30533     1 30533 Ss    47296 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
30155 29912 30155 Rs+  398928 claude --session-id 878d23cc-3785-4c8a-b635-4d00164c68e8
30869 30533 30869 Rs+  341136 /opt/homebrew/bin/omp --config <data>/omp-skills.json
```

### nach Neustart, Panes neu geöffnet

- claude: vorher pid 30155 → nachher pid 30155, reattached=true, GLEICHE Sitzung
- omp: vorher pid 30869 → nachher pid 30869, reattached=true, GLEICHE Sitzung
- shell: vorher pid 31262 → nachher pid 44918, reattached=false, NEUE Sitzung (alte verloren)

### nach Neustart

server pid 42466, ptmx im Server: 1

- claude: pid 30155 LEBT, ppid 29912, ptmx im Elternprozess 1
- omp: pid 30869 LEBT, ppid 30533, ptmx im Elternprozess 1
- shell: pid 44918 LEBT, ppid 42466, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
29912     1 29912 Ss    46704 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
30533     1 30533 Ss    47312 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
42466 27662 27570 R    361024 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
44918 42466 44918 Ss+   11008 /bin/zsh --login
30155 29912 30155 Rs+  428624 claude --session-id 878d23cc-3785-4c8a-b635-4d00164c68e8
30869 30533 30869 Rs+  341504 /opt/homebrew/bin/omp --config <data>/omp-skills.json
```

## Szenario: Server SIGKILL

### vorher (SIGKILL)

server pid 42466, ptmx im Server: 1

- claude: pid 55050 LEBT, ppid 54650, ptmx im Elternprozess 1
- omp: pid 55555 LEBT, ppid 55231, ptmx im Elternprozess 1
- shell: pid 55636 LEBT, ppid 42466, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
42466 27662 27570 R    303472 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
54650 42466 54650 Ss    46496 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
55231 42466 55231 Ss    47488 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
55050 54650 55050 Rs+  217664 claude --session-id 3a8c463a-261f-4447-adbd-1654cbf6529d
55555 55231 55555 Rs+  327936 /opt/homebrew/bin/omp --config <data>/omp-skills.json
55636 42466 55636 Ss+    9808 /bin/zsh --login
```

Server 42466 nach SIGKILL beendet nach 0.1 s

### nach SIGKILL, Server weg

server pid -

- claude: pid 55050 LEBT, ppid 54650, ptmx im Elternprozess 1
- omp: pid 55555 LEBT, ppid 55231, ptmx im Elternprozess 1
- shell: pid 55636 TOT, ppid -, ptmx im Elternprozess -

```
  PID  PPID  PGID STAT    RSS COMMAND
54650     1 54650 Ss    46704 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
55231     1 55231 Ss    47568 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
55050 54650 55050 Rs+  395920 claude --session-id 3a8c463a-261f-4447-adbd-1654cbf6529d
55555 55231 55555 Rs+  328032 /opt/homebrew/bin/omp --config <data>/omp-skills.json
```

### nach Neustart, Panes neu geöffnet

- claude: vorher pid 55050 → nachher pid 55050, reattached=true, GLEICHE Sitzung
- omp: vorher pid 55555 → nachher pid 55555, reattached=true, GLEICHE Sitzung
- shell: vorher pid 55636 → nachher pid 64066, reattached=false, NEUE Sitzung (alte verloren)

### nach Neustart

server pid 60645, ptmx im Server: 1

- claude: pid 55050 LEBT, ppid 54650, ptmx im Elternprozess 1
- omp: pid 55555 LEBT, ppid 55231, ptmx im Elternprozess 1
- shell: pid 64066 LEBT, ppid 60645, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
54650     1 54650 Ss    47024 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
55231     1 55231 Ss    47968 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
60645 27662 27570 R    342912 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
55050 54650 55050 Rs+  441632 claude --session-id 3a8c463a-261f-4447-adbd-1654cbf6529d
55555 55231 55555 Rs+  328224 /opt/homebrew/bin/omp --config <data>/omp-skills.json
64066 60645 64066 Ss+    8576 /bin/zsh --login
```

Aufgeräumt: eigene Test-PIDs und Dev-Server beendet.
