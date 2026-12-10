import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Network, RotateCw } from 'lucide-react';
import { useAgentMap } from './useAgentMap';
import type { MapCard, MapDomain, MapNode, MapState, MapWorker } from './types';

/** "2h 05m", "12m", "40s" */
export function formatRuntime(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function runtimeLabel(card: Pick<MapCard, 'startedAt' | 'endedAt'>, now: number): string {
  if (card.startedAt == null) return 'runtime unknown';
  return formatRuntime((card.endedAt ?? now) - card.startedAt);
}

const STATE_DOT: Record<MapState, string> = {
  working: 'bg-emerald-600',
  blocked: 'bg-amber-500',
  done: 'bg-neutral-500',
};

const StateMark: React.FC<{ state: MapState | null }> = ({ state }) => (
  <span className="inline-flex items-center gap-1.5">
    <span
      aria-hidden="true"
      className={`h-2 w-2 shrink-0 rounded-full ${state ? STATE_DOT[state] : 'border border-neutral-600'}`}
    />
    {state ?? 'state unknown'}
  </span>
);

/** Up arrow of a reporting line (template: lines point up, sub-agents → worker → domain → coordinator) */
const UpArrow: React.FC<{ className?: string }> = ({ className = 'h-8' }) => (
  <div className={`flex flex-col items-center ${className}`} aria-hidden="true">
    <svg width="10" height="7" viewBox="0 0 10 7" className="shrink-0 text-neutral-300">
      <path d="M1 6 L5 1.5 L9 6" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
    <div className="w-px flex-1 bg-neutral-300" />
  </div>
);

/** One agent: name first, then state, runtime, topic. A click opens its pane, where it has one. */
const AgentCard: React.FC<{
  card: MapCard;
  now: number;
  size?: 'lg' | 'md' | 'sm';
  context?: string;
}> = ({ card, now, size = 'sm', context }) => {
  const navigate = useNavigate();
  const name = card.name ?? 'name unknown';
  const topic = card.topic ?? 'topic unknown';
  const runtime = runtimeLabel(card, now);
  const nameCls = size === 'lg' ? 'text-xl' : size === 'md' ? 'text-base' : 'text-sm';
  const body = (
    <>
      <span className={`block truncate font-semibold leading-tight ${nameCls}`} title={name}>
        {name}
      </span>
      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-neutral-700 tabular-nums">
        <StateMark state={card.state} />
        <span aria-hidden="true">·</span>
        <span>{runtime}</span>
      </span>
      <span className="mt-0.5 block truncate text-xs text-neutral-700" title={topic}>
        {topic}
        {context && <span className="text-neutral-600"> · {context}</span>}
      </span>
    </>
  );
  const cls =
    'block w-full min-w-0 rounded-md bg-neutral-300 px-3 py-2 text-left text-neutral-900 shadow-[0_6px_14px_-8px_rgb(0_0_0/0.8)]';
  if (!card.attachId) {
    return (
      <div
        className={`${cls} opacity-90`}
        title={card.noPaneReason ?? undefined}
        data-testid="map-card"
        data-key={card.key}
      >
        {body}
        <span className="sr-only">{card.noPaneReason}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      data-testid="map-card"
      data-key={card.key}
      onClick={() => navigate(`/agents?attach=${encodeURIComponent(card.attachId!)}`)}
      aria-label={`Open pane of ${name}: ${card.state ?? 'state unknown'}, ${runtime}, ${topic}`}
      className={`${cls} cursor-pointer transition-colors hover:bg-neutral-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400`}
    >
      {body}
    </button>
  );
};

const ORDER: Record<string, number> = { working: 0, blocked: 1, null: 2, done: 3 };

/**
 * Stacked cards for several agents (template: offset cards behind the front one). Collapsed it shows the
 * front card and up to two edges behind it; the toggle lists all.
 */
const Stack: React.FC<{
  label: string;
  scope: string;
  items: { card: MapCard; context?: string }[];
  now: number;
  empty: string;
}> = ({ label, scope, items, now, empty }) => {
  const [open, setOpen] = useState(false);
  const behind = Math.min(items.length - 1, 2);
  return (
    <div
      className="w-full rounded-lg border border-neutral-400/70 p-2.5"
      role="group"
      aria-label={`${label} of ${scope}`}
    >
      <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-neutral-300">
        <span className="truncate">
          {label} <span className="tabular-nums text-neutral-400">{items.length}</span>
        </span>
        {items.length > 1 && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="shrink-0 rounded px-1.5 py-0.5 text-neutral-200 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400"
          >
            {open ? 'Collapse' : `Show all ${items.length}`}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="px-1 py-2 text-xs text-neutral-400">{empty}</p>
      ) : open ? (
        <ul className="space-y-2">
          {items.map(({ card, context }) => (
            <li key={card.key}>
              <AgentCard card={card} now={now} context={context} />
            </li>
          ))}
        </ul>
      ) : (
        <div className="relative" style={{ paddingLeft: behind * 8, paddingTop: behind * 7 }}>
          {Array.from({ length: behind }, (_, i) => (
            <div
              key={i}
              aria-hidden="true"
              className="absolute rounded-md border border-neutral-500/60 bg-neutral-400"
              style={{ left: i * 8, top: i * 7, right: (behind - i) * 8, bottom: (behind - i) * 7 }}
            />
          ))}
          <div className="relative">
            <AgentCard card={items[0].card} now={now} context={items[0].context} />
          </div>
        </div>
      )}
    </div>
  );
};

const DomainColumn: React.FC<{ domain: MapDomain; now: number; arrowUp: boolean }> = ({
  domain,
  now,
  arrowUp,
}) => {
  const workers = [...domain.workers].sort(
    (a, b) => ORDER[String(a.state)] - ORDER[String(b.state)]
  );
  const subagents = workers
    .flatMap((w: MapWorker) => w.subagents.map((card) => ({ card, context: w.name ?? undefined })))
    .sort(
      (a, b) =>
        ORDER[String(a.card.state)] - ORDER[String(b.card.state)] ||
        (b.card.startedAt ?? 0) - (a.card.startedAt ?? 0)
    );
  const title = domain.id ? `Domain ${domain.label}` : 'No domain';
  return (
    <section
      className="flex min-w-0 flex-col items-center"
      aria-label={title}
      data-testid="map-domain"
    >
      {arrowUp ? (
        <UpArrow className="h-6" />
      ) : (
        <div className="h-6 w-px bg-neutral-300" aria-hidden="true" />
      )}
      <div className="w-full max-w-[20rem]">
        <p className="mb-1 truncate text-center text-xs text-neutral-300">
          {domain.id
            ? `Domain-Orchestrator · ${domain.label}`
            : 'No domain · reports to the coordinator'}
        </p>
        {domain.orchestrator ? (
          <AgentCard card={domain.orchestrator} now={now} size="md" />
        ) : (
          <div className="rounded-md border border-dashed border-neutral-500 px-3 py-2 text-xs text-neutral-400">
            {domain.id
              ? 'No orchestrator session for this domain'
              : 'Workers without a domain orchestrator'}
          </div>
        )}
      </div>
      <UpArrow />
      <div className="w-full max-w-[16rem]">
        <Stack
          label="Workers"
          scope={domain.label}
          items={workers.map((card) => ({ card }))}
          now={now}
          empty="No worker in the last 24 h"
        />
      </div>
      <UpArrow />
      <div className="w-full max-w-[16rem]">
        <Stack
          label="Sub-agents"
          scope={domain.label}
          items={subagents}
          now={now}
          empty="No sub-agents"
        />
      </div>
    </section>
  );
};

const MIN_COLUMN_PX = 210;

/** Columns for `n` domains in `width` px: all in one row when they fit, else balanced rows (4 → 2×2) */
export function domainColumns(n: number, width: number): number {
  const fit = Math.max(1, Math.floor(width / MIN_COLUMN_PX));
  if (fit >= n) return Math.max(n, 1);
  return Math.ceil(n / Math.ceil(n / fit));
}

const NodeFrame: React.FC<{ node: MapNode; now: number }> = ({ node, now }) => {
  const n = node.domains.length;
  const gridRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [n]);
  const cols = width ? domainColumns(n, width) : n;
  // one row: the reporting lines meet on a bar under the coordinator, like the template
  const oneRow = cols >= n;
  const edge = `calc(100% / ${2 * Math.max(n, 1)})`;
  return (
    <section
      className="rounded-xl border border-neutral-300/80 px-4 pb-8 pt-4 md:px-6"
      aria-label={`${node.id} (${node.host})`}
      data-testid="map-node"
    >
      <h2 className="text-2xl font-normal text-white md:text-3xl">
        {node.id}
        <span className="ml-3 text-sm text-neutral-400">
          {node.host}
          {node.local && ' · this Mac'}
        </span>
      </h2>
      <div className="mx-auto mt-2 flex w-full max-w-[20rem] flex-col items-center">
        {node.clusterCoordinator && (
          <p className="mb-1 text-sm text-neutral-200">Cluster-Coordinator</p>
        )}
        {node.coordinator ? (
          <AgentCard card={node.coordinator} now={now} size="lg" />
        ) : (
          <div className="w-full rounded-md border border-dashed border-neutral-500 px-3 py-3 text-center text-sm text-neutral-400">
            No coordinator session found
          </div>
        )}
      </div>
      {n > 0 && (
        <>
          <UpArrow className="h-8 md:h-10" />
          <div
            ref={gridRef}
            className="relative grid gap-x-4 gap-y-10"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
          >
            {oneRow && (
              <div
                className="absolute top-0 h-px bg-neutral-300"
                style={{ left: edge, right: edge }}
                aria-hidden="true"
              />
            )}
            {node.domains.map((d) => (
              <DomainColumn key={d.id ?? 'none'} domain={d} now={now} arrowUp={!oneRow} />
            ))}
          </div>
        </>
      )}
    </section>
  );
};

const POSTFACH_NOTE: Record<string, string> = {
  missing:
    'Postfach DB not found: workers started with mw start show only while their process runs.',
};

/** Agent map: per machine the coordinator, its domain orchestrators, their workers and sub-agents, live */
export const AgentMapView: React.FC<{ active: boolean }> = ({ active }) => {
  const { data, error, refresh } = useAgentMap(active);
  const now = data?.generatedAt ?? Date.now();
  const postfach = data?.sources.postfach;
  const sourceNote =
    postfach && postfach !== 'ok'
      ? (POSTFACH_NOTE[postfach] ?? `Postfach DB not readable (${postfach}).`)
      : null;

  return (
    <div
      className="h-full overflow-y-auto overflow-x-hidden bg-[#1b1b1b] text-neutral-200"
      style={{
        backgroundImage:
          'linear-gradient(rgb(255 255 255 / 0.035) 1px, transparent 1px), linear-gradient(90deg, rgb(255 255 255 / 0.035) 1px, transparent 1px)',
        backgroundSize: '24px 24px',
      }}
    >
      <div className="mx-auto max-w-[1600px] space-y-6 p-4 md:p-6">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Network size={20} className="text-blue-400" aria-hidden="true" />
          <h1 className="mr-auto text-lg font-semibold text-gray-100">Agent map</h1>
          {data && (
            <span className="text-xs text-neutral-400" aria-live="polite">
              Live · updated {new Date(data.generatedAt).toLocaleTimeString()}
            </span>
          )}
        </header>

        {sourceNote && (
          <p
            className="rounded-md border border-amber-500/40 px-3 py-2 text-xs text-amber-200"
            role="status"
          >
            {sourceNote}
          </p>
        )}

        {error && (
          <div
            className="flex flex-wrap items-center gap-3 rounded-lg border border-red-500/40 px-4 py-3 text-sm text-red-200"
            role="alert"
            data-testid="map-error"
          >
            <span className="mr-auto">Agent map not loaded: {error}</span>
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-300"
            >
              <RotateCw size={14} aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {!data && !error && (
          <div
            className="animate-pulse space-y-4"
            aria-busy="true"
            aria-label="Loading agent map"
            data-testid="map-loading"
          >
            <div className="h-[28rem] rounded-xl border border-neutral-700 bg-neutral-800/40" />
          </div>
        )}

        {data && data.nodes.length === 0 && (
          <div
            className="rounded-xl border border-neutral-600 px-6 py-10 text-center"
            data-testid="map-empty"
          >
            <p className="text-base text-neutral-200">
              No coordinator or domain orchestrator runs on this machine.
            </p>
            <p className="mt-2 text-sm text-neutral-400">
              Start one with{' '}
              <code className="font-mono text-neutral-300">mw start --rolle general-director</code>;
              the map fills as soon as it reports.
            </p>
          </div>
        )}

        {data?.nodes.map((node) => (
          <NodeFrame key={node.id} node={node} now={now} />
        ))}
      </div>
    </div>
  );
};
