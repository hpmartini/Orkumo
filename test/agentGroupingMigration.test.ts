import { describe, it, expect, vi, beforeEach } from 'vitest';

let stored = '{}';
vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn(() => true),
    mkdirSync: vi.fn(),
    readFileSync: vi.fn(() => stored),
    writeFileSync: vi.fn((_path: string, data: string) => {
      stored = data;
    }),
  },
}));

import {
  settingsService,
  DEFAULT_AGENT_VIEW_SETTINGS,
} from '../server/services/settingsService.js';

const onDisk = () => JSON.parse(stored).agentView ?? {};

describe('agent view grouping migration (rail groups by state)', () => {
  beforeEach(() => {
    stored = JSON.stringify({ agentView: {}, version: 1 });
  });

  it('defaults to the state grouping', () => {
    expect(DEFAULT_AGENT_VIEW_SETTINGS.grouping).toBe('state');
  });

  it('migrates a stored project grouping to state once and marks it', () => {
    stored = JSON.stringify({ agentView: { grouping: 'project' }, version: 1 });
    expect(settingsService.getAgentViewSettings().grouping).toBe('state');
    expect(settingsService.getAgentViewSettings().groupingRev).toBe(2);
  });

  it('keeps a project grouping the user chose after the migration', () => {
    stored = JSON.stringify({ agentView: { grouping: 'project' }, version: 1 });
    settingsService.updateAgentViewSettings({ grouping: 'project' });
    expect(onDisk().grouping).toBe('project');
    expect(onDisk().groupingRev).toBe(2);
    expect(settingsService.getAgentViewSettings().grouping).toBe('project');
  });

  it('leaves a stored project grouping with the marker alone', () => {
    stored = JSON.stringify({
      agentView: { grouping: 'project', groupingRev: 2 },
      version: 1,
    });
    expect(settingsService.getAgentViewSettings().grouping).toBe('project');
  });

  it('writes the marker with the next settings write', () => {
    stored = JSON.stringify({ agentView: { grouping: 'project' }, version: 1 });
    settingsService.updateAgentViewSettings({ cardDensity: 'compact' });
    expect(onDisk().grouping).toBe('state');
    expect(onDisk().groupingRev).toBe(2);
  });

  it('keeps its own marker: a stale one from the client does not undo the migration', () => {
    stored = JSON.stringify({ agentView: { grouping: 'project' }, version: 1 });
    // The client echoes the marker it knows; an old one must not survive
    settingsService.updateAgentViewSettings({ grouping: 'project', groupingRev: 1 });
    expect(onDisk().groupingRev).toBe(2);
    expect(settingsService.getAgentViewSettings().grouping).toBe('project');
  });
});

describe('agent view settings schema (grouping marker)', () => {
  it('accepts the grouping marker and rejects unknown keys', async () => {
    const { agentViewSettingsSchema } = await import('../server/schemas/agentViewSettings.js');
    expect(agentViewSettingsSchema.safeParse({ groupingRev: 2 }).success).toBe(true);
    expect(agentViewSettingsSchema.safeParse({ groupingRev: 'two' }).success).toBe(false);
    expect(agentViewSettingsSchema.safeParse({ groupingRevX: 2 }).success).toBe(false);
  });
});
