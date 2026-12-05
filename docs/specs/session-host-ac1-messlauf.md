# AC-1 Messlauf 2026-12-05T21:48:04.549Z

worktree <wt> @ 12da795, port 3471, data <data>

## Szenario: Server SIGTERM

### vorher (SIGTERM)

server pid 91778, ptmx im Server: 1

- claude: pid 93405 LEBT, ppid 93310, ptmx im Elternprozess 1
- omp: pid 93655 LEBT, ppid 93531, ptmx im Elternprozess 1
- shell: pid 94030 LEBT, ppid 91778, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
91778 91565 91434 R    350384 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
93310 91778 93310 Ss    46368 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
93531 91778 93531 Ss    47168 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
93405 93310 93405 Rs+  261168 claude --session-id 4c6fd829-6517-4b66-91b7-754ab62c35b5
93655 93531 93655 Rs+  336080 /opt/homebrew/bin/omp --config <data>/omp-skills.json
94030 91778 94030 Rs+    8896 /bin/zsh --login
```

Server 91778 nach SIGTERM beendet nach 10.7 s

### nach SIGTERM, Server weg

server pid -

- claude: pid 93405 LEBT, ppid 93310, ptmx im Elternprozess 1
- omp: pid 93655 LEBT, ppid 93531, ptmx im Elternprozess 1
- shell: pid 94030 TOT, ppid -, ptmx im Elternprozess -

```
  PID  PPID  PGID STAT    RSS COMMAND
93310     1 93310 Ss    46640 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
93531     1 93531 Ss    47232 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
93405 93310 93405 Rs+  348320 claude --session-id 4c6fd829-6517-4b66-91b7-754ab62c35b5
93655 93531 93655 Ss+  336128 /opt/homebrew/bin/omp --config <data>/omp-skills.json
```

### nach Neustart, Panes neu geöffnet

- claude: vorher pid 93405 → nachher pid 93405, reattached=true, GLEICHE Sitzung
- omp: vorher pid 93655 → nachher pid 93655, reattached=true, GLEICHE Sitzung
- shell: vorher pid 94030 → nachher pid 4058, reattached=false, NEUE Sitzung (alte verloren)

### nach Neustart

server pid 552, ptmx im Server: 1

- claude: pid 93405 LEBT, ppid 93310, ptmx im Elternprozess 1
- omp: pid 93655 LEBT, ppid 93531, ptmx im Elternprozess 1
- shell: pid 4058 LEBT, ppid 552, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
  552 91565 91434 R    258256 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
93310     1 93310 Ss    46848 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
93531     1 93531 Ss    47872 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 4058   552  4058 Rs+    9936 /bin/zsh --login
93405 93310 93405 Rs+  409088 claude --session-id 4c6fd829-6517-4b66-91b7-754ab62c35b5
93655 93531 93655 Ss+  336560 /opt/homebrew/bin/omp --config <data>/omp-skills.json
```

## Szenario: Server SIGKILL

### vorher (SIGKILL)

server pid 552, ptmx im Server: 1

- claude: pid 7665 LEBT, ppid 7368, ptmx im Elternprozess 1
- omp: pid 8155 LEBT, ppid 7870, ptmx im Elternprozess 1
- shell: pid 8396 LEBT, ppid 552, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
  552 91565 91434 R    278256 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
 7368   552  7368 Ss    46480 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 7870   552  7870 Ss    47408 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 7665  7368  7665 Rs+  241760 claude --session-id 4925f337-a408-4e13-aa9b-f8637e4a52eb
 8155  7870  8155 Ss+  336336 /opt/homebrew/bin/omp --config <data>/omp-skills.json
 8396   552  8396 Rs+    6192 /bin/zsh --login
```

Server 552 nach SIGKILL beendet nach 0.1 s

### nach SIGKILL, Server weg

server pid -

- claude: pid 7665 LEBT, ppid 7368, ptmx im Elternprozess 1
- omp: pid 8155 LEBT, ppid 7870, ptmx im Elternprozess 1
- shell: pid 8396 TOT, ppid -, ptmx im Elternprozess -

```
  PID  PPID  PGID STAT    RSS COMMAND
 7368     1  7368 Ss    46656 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 7870     1  7870 Ss    47456 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 7665  7368  7665 Rs+  315088 claude --session-id 4925f337-a408-4e13-aa9b-f8637e4a52eb
 8155  7870  8155 Rs+  336400 /opt/homebrew/bin/omp --config <data>/omp-skills.json
```

### nach Neustart, Panes neu geöffnet

- claude: vorher pid 7665 → nachher pid 7665, reattached=true, GLEICHE Sitzung
- omp: vorher pid 8155 → nachher pid 8155, reattached=true, GLEICHE Sitzung
- shell: vorher pid 8396 → nachher pid 16773, reattached=false, NEUE Sitzung (alte verloren)

### nach Neustart

server pid 12992, ptmx im Server: 1

- claude: pid 7665 LEBT, ppid 7368, ptmx im Elternprozess 1
- omp: pid 8155 LEBT, ppid 7870, ptmx im Elternprozess 1
- shell: pid 16773 LEBT, ppid 12992, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
 7368     1  7368 Ss    46928 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 7870     1  7870 Ss    47664 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
12992 91565 91434 R    354016 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
 7665  7368  7665 Rs+  418800 claude --session-id 4925f337-a408-4e13-aa9b-f8637e4a52eb
 8155  7870  8155 Ss+  336608 /opt/homebrew/bin/omp --config <data>/omp-skills.json
16773 12992 16773 Ss+   10656 /bin/zsh --login
```

Aufgeräumt: eigene Test-PIDs und Dev-Server beendet.
