# AC-1 Messlauf 2026-12-05T21:34:22.541Z

worktree <wt> @ 0b55be6, port 3471, data <data>

## Szenario: Server SIGTERM

### vorher (SIGTERM)

server pid 88492, ptmx im Server: 1

- claude: pid 90938 LEBT, ppid 90633, ptmx im Elternprozess 1
- omp: pid 91414 LEBT, ppid 91177, ptmx im Elternprozess 1
- shell: pid 91805 LEBT, ppid 88492, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
88492 88260 88087 R    369712 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
90633 88492 90633 Ss    46384 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
91177 88492 91177 Ss    47536 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
90938 90633 90938 Rs+  263504 claude --session-id cc38b35c-5eb5-44cd-8a71-dd2586c50727
91414 91177 91414 Ss+  329504 /opt/homebrew/bin/omp --config <data>/omp-skills.json
91805 88492 91805 Rs+    8368 /bin/zsh --login
```

### nach SIGTERM, Server weg

server pid -

- claude: pid 90938 LEBT, ppid 90633, ptmx im Elternprozess 1
- omp: pid 91414 LEBT, ppid 91177, ptmx im Elternprozess 1
- shell: pid 91805 LEBT, ppid 88492, ptmx im Elternprozess 1

```
  PID  PPID  PGID STAT    RSS COMMAND
88492 88260 88087 Z         0 <defunct>
90633     1 90633 Ss    46688 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
91177     1 91177 Ss    47616 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
90938 90633 90938 Rs+  411536 claude --session-id cc38b35c-5eb5-44cd-8a71-dd2586c50727
91414 91177 91414 Rs+  329488 /opt/homebrew/bin/omp --config <data>/omp-skills.json
```

### nach Neustart, Panes neu geöffnet

- claude: vorher pid 90938 → nachher pid 90938, reattached=true, GLEICHE Sitzung
- omp: vorher pid 91414 → nachher pid 91414, reattached=true, GLEICHE Sitzung
- shell: vorher pid 91805 → nachher pid 1221, reattached=false, NEUE Sitzung (alte verloren)

### nach Neustart

server pid 97696, ptmx im Server: 1

- claude: pid 90938 LEBT, ppid 90633, ptmx im Elternprozess 1
- omp: pid 91414 LEBT, ppid 91177, ptmx im Elternprozess 1
- shell: pid 1221 LEBT, ppid 97696, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
90633     1 90633 Ss    46768 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
91177     1 91177 Ss    47840 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
97696 88260 88087 R    363376 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
90938 90633 90938 Rs+  433712 claude --session-id cc38b35c-5eb5-44cd-8a71-dd2586c50727
91414 91177 91414 Rs+  330992 /opt/homebrew/bin/omp --config <data>/omp-skills.json
 1221 97696  1221 Ss+   10144 /bin/zsh --login
```

## Szenario: Server SIGKILL

### vorher (SIGKILL)

server pid 97696, ptmx im Server: 1

- claude: pid 6614 LEBT, ppid 6247, ptmx im Elternprozess 1
- omp: pid 6941 LEBT, ppid 6802, ptmx im Elternprozess 1
- shell: pid 7125 LEBT, ppid 97696, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
 6247 97696  6247 Ss    46144 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 6802 97696  6802 Ss    47312 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
97696 88260 88087 R    370720 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
 6614  6247  6614 Rs+  255216 claude --session-id 2f2c9c68-9346-45f7-831b-f575b4b0f146
 6941  6802  6941 Rs+  313792 /opt/homebrew/bin/omp --config <data>/omp-skills.json
 7125 97696  7125 Ss+    8976 /bin/zsh --login
```

### nach SIGKILL, Server weg

server pid -

- claude: pid 6614 LEBT, ppid 6247, ptmx im Elternprozess 1
- omp: pid 6941 LEBT, ppid 6802, ptmx im Elternprozess 1
- shell: pid 7125 TOT, ppid -, ptmx im Elternprozess -

```
  PID  PPID  PGID STAT    RSS COMMAND
 6247     1  6247 Ss    46384 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 6802     1  6802 Ss    47408 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 6614  6247  6614 Rs+  374304 claude --session-id 2f2c9c68-9346-45f7-831b-f575b4b0f146
 6941  6802  6941 Rs+  313920 /opt/homebrew/bin/omp --config <data>/omp-skills.json
```

### nach Neustart, Panes neu geöffnet

- claude: vorher pid 6614 → nachher pid 6614, reattached=true, GLEICHE Sitzung
- omp: vorher pid 6941 → nachher pid 6941, reattached=true, GLEICHE Sitzung
- shell: vorher pid 7125 → nachher pid 15754, reattached=false, NEUE Sitzung (alte verloren)

### nach Neustart

server pid 13073, ptmx im Server: 1

- claude: pid 6614 LEBT, ppid 6247, ptmx im Elternprozess 1
- omp: pid 6941 LEBT, ppid 6802, ptmx im Elternprozess 1
- shell: pid 15754 LEBT, ppid 13073, ptmx im Elternprozess 1 (Server)

```
  PID  PPID  PGID STAT    RSS COMMAND
 6247     1  6247 Ss    46672 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
 6802     1  6802 Ss    47424 /opt/homebrew/Cellar/node/26.13.1_2/bin/node <wt>/server/services/ptyHolder.js
13073 88260 88087 R    331168 /opt/homebrew/Cellar/node/26.13.1_2/bin/node server/index.js
 6614  6247  6614 Rs+  435504 claude --session-id 2f2c9c68-9346-45f7-831b-f575b4b0f146
 6941  6802  6941 Rs+  315056 /opt/homebrew/bin/omp --config <data>/omp-skills.json
15754 13073 15754 Rs+    9056 /bin/zsh --login
```

Aufgeräumt: eigene Test-PIDs und Dev-Server beendet.
