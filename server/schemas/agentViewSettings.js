import { z } from 'zod';

export const optionalShortString = z.string().max(200).optional().nullable();

/** Owner name written into the orchestrator templates: plain words only (it lands in Markdown) */
export const OWNER_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'-]{0,59}$/u;
export const DEFAULT_OWNER_NAME = 'the owner';

/**
 * Revision of the stored grouping: 2 = the rail groups by state (Needs you / Running /
 * Finished). A stored 'project' from before it is migrated once (settingsService.js); the
 * marker then keeps a later choice of 'project'.
 */
export const GROUPING_REV = 2;

/** PUT /api/settings/agent-view body; strict, so every new preference must be listed here */
export const agentViewSettingsSchema = z
  .object({
    grouping: z.enum(['state', 'directory', 'project', 'none']).optional(),
    // Migration marker of the grouping (settingsService.js): the server owns it, a client may
    // send it back
    groupingRev: z.number().int().min(1).optional(),
    layout: z.enum(['tabs', 'columns', 'rows', 'grid']).optional(),
    scopeCwd: z.string().max(500).nullable().optional(),
    taskCwd: z.string().max(500).nullable().optional(),
    collapsedGroups: z.array(z.string().max(500)).max(200).optional(),
    notifications: z.boolean().optional(),
    desktopNotifications: z.boolean().optional(),
    cardDensity: z.enum(['comfortable', 'compact']).optional(),
    cardFields: z
      .object(
        Object.fromEntries(
          [
            'issue',
            'pr',
            'project',
            'branch',
            'git',
            'metrics',
            'status',
            'links',
            'servers',
            'subagents',
            'harness',
          ].map((k) => [
            k,
            z.enum(['left', 'title', 'row2', 'row3', 'row4', 'details', 'hidden']).optional(),
          ])
        )
      )
      .strict()
      .optional(),
    disabled: z.boolean().optional(),
    chatSubmitKey: z.enum(['enter', 'mod+enter']).optional(),
    threadTabs: z.boolean().optional(), // chat pane: horizontal thread tab row instead of the list
    planInChat: z.boolean().optional(), // chat pane: the plan in the conversation, else in the side panel
    backgroundInChat: z.boolean().optional(), // chat pane: shells and sub-agents in the conversation, else side panel
    chatShowSteps: z.boolean().optional(),
    agentOpenView: z.enum(['chat', 'terminal']).optional(),
    // Session name or id (unique prefix) of the General Director popover
    generalDirector: z.string().trim().min(1).max(100).optional(),
    // Orchestrator sessions: row id, transcript uuid or pane id (orchestratorService.js)
    orchestrators: z
      .array(z.string().regex(/^[\w.:-]{1,200}$/))
      .max(200)
      .optional(),
    // Role of an orchestrator session (same keys) -> role file id in <workspace>/roles
    orchestratorRoles: z
      .record(z.string().regex(/^[\w.:-]{1,200}$/), z.string().regex(/^[a-z0-9][\w.-]{0,63}$/i))
      .optional(),
    // Context size (tokens) above which a pane offers Handoff + Reset
    handoffResetTokens: z.number().int().min(1000).max(10_000_000).optional(),
    // Who the orchestrator templates name ("the owner" by default), orchestratorService.js
    ownerName: z.string().trim().regex(OWNER_NAME_PATTERN).optional(),
    // Command (argv) every agent-requested Claude start must pass, exit 0 = start (services/startGate.js); null = none
    startGate: z.array(z.string().min(1).max(500)).min(1).max(20).nullable().optional(),
    // Who gets Orkumo's blockade reports (agent ids or unique prefixes, `orkumo send` style) and
    // their thresholds (services/blockadeReports.js); no targets = off
    blockadeReports: z
      .object({
        targets: z.array(z.string().regex(/^[\w.:-]{1,200}$/)).max(10),
        queueMinutes: z.number().int().min(1).max(1440).optional(),
        approvalHours: z.number().int().min(1).max(720).optional(),
      })
      .strict()
      .optional(),
    dispatch: z
      .object({
        harness: z.enum(['claude', 'omp', 'opencode', 'codex', 'pi']).optional(),
        model: optionalShortString,
        effort: optionalShortString,
        permissionMode: optionalShortString,
        agent: optionalShortString,
        fallbackModel: optionalShortString,
        skipPermissions: z.boolean().optional(),
        allowSkipPermissions: z.boolean().optional(),
        restricted: z.boolean().optional(),
        strictMcpConfig: z.boolean().optional(),
        settings: z.string().max(10000).optional().nullable(),
        addDirs: z.array(z.string().max(500)).max(20).optional(),
        pluginDirs: z.array(z.string().max(500)).max(20).optional(),
        mcpConfigs: z.array(z.string().max(10000)).max(20).optional(),
      })
      .optional(),
  })
  .strict();
