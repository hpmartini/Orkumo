# CLAUDE.md

Orkumo ist Hapes komplette Arbeitsumgebung für agentische Entwicklung (ADE). Kernobjekt: Kontext Issue ↔ Agent ↔ Worktree/Branch ↔ PR ↔ Code; Modi (Überblick, Board, Agents, Code, Terminal) teilen eine Shell. Verbindlich: `docs/VISION.md`.

- Gilt für alle Agent-Familien (`AGENTS.md` ist Symlink hierauf).
- Entwicklungsort: Dieses Repo ist der öffentliche Kern und Host. Pro-Features (mehrere Instanzen, mw-Workflows, native Clients) entstehen als Module und Apps im privaten Repo `hpmartini/DevHub-pro` (dort ADR-002), neue Issues standardmäßig dort; hierher kommen Kern, Modul-Vertrag (`docs/MODULES.md`) und Fixes.
- Before changing a mode (Agents, Chat, Issues, Dashboard, Usage) or usage setup: read `docs/agents/feature-map.md` (routes, services, data sources).
- Orkumo no longer starts, stops or analyzes apps (#143); project dirs are a registry only.
- UI (chat) view = second rendering of the agent's terminal pane: `chatService.js` tails the transcript (one reader per harness in `chatTranscripts.js`, Claude Code stream-json shapes) and never runs a process of its own; messages are typed into the pane's PTY.
- Every PTY (agents, shells, attach views, deliveries) runs in a detached holder process (`ptyHolder.js` / `heldPty.js`) and outlives page, server and Electron; closing an agent pane only detaches, a shell ends when no socket reclaims it (30 s). Reboot resume: `paneResume.js`.
- Dev servers and test instances (`node server/index.js` in a worktree) start with `ORKUMO_GITHUB_POLL=0`: every Orkumo instance polling GitHub drains the shared GraphQL budget that `gh pr`, releases and all agents need. Set `=1` only while checking PR or board freshness, and stop that instance afterwards.
- Pane xterm + PTY socket live in the `paneTerminals` registry in `AgentTerminal.tsx`, not in the component: split/unsplit remounts must reclaim them, else a new PTY ends omp and shell panes.
