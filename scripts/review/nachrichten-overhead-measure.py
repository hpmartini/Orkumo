#!/usr/bin/env python3
"""Messages to orchestrators on one day, from the real Claude Code transcripts (read only).

Counts per way (orkumo send, orkumo send --info, SendMessage), the share that needs no action,
the turns they started and the tokens of those turns. Prints counts and roles only, never a
message text (docs/konzept-nachrichtenzustellung.md, section 5, same method).

  python3 -I nachrichten-overhead-measure.py --day 2026-12-07 \
      --projects ~/.claude/projects --agents <orkumo agents --all --json> \
      [--mailbox <data>/agent-mailbox.json] [--records out.json]

--records writes one line per message with its first line, for a private check of the
classification; keep it out of the repo.
"""
import argparse, json, os, re, sys
from datetime import datetime, timezone

ORCH_NAME = re.compile(r'(APPOR|MAIN|ORCH):|Orchestrator-Proxy')
ORKUMO_HEAD = re.compile(r'^\s*\[from agent (?P<from>.*?) via orkumo send\]', re.S)
CROSS = re.compile(r'<cross-session-message[^>]*from-name="(?P<from>[^"]*)"')
SEND_CMD = re.compile(r'orkumo(?:\.mjs)?\s+send\b(?P<args>[^\n|;&]*)')
REBUILD = 50000
# The server's wake guard for an --info note (needsAction in server/services/agentMessages.js)
GUARD = re.compile(r'^\s*(?:(?:ENTSCHEIDUNG|FRAGE|AUFTRAG)\s*:|(?i:BLOCKIERT|ABBRUCH)\s*:|\S+ blockiert:)|\?\s*$', re.M)

# Needs action: what the contract calls a decision, a blocker, an order or a question.
# The same markers the server checks before it keeps an --info message (needsAction in server/services/agentMessages.js), plus words without a marker
ACTION = re.compile(
    r'(^|\n)\s*(BLOCKIERT|ABBRUCH|ENTSCHEIDUNG|FRAGE|AUFTRAG)\s*:'
    r'|\b[A-Z]+-\d+ blockiert:'
    r'|\?\s*$'
    r'|\bWort (zum Merge )?(angefragt|nötig|fehlt)|\bdein Wort\b|\bMerge-?Wort\b|\bHape-Wort\b'
    r'|\bentscheide\b|\bEntscheid(ung)? (nötig|offen)|\bAuftrag\b',
    re.M,
)


def text_of(r):
    c = (r.get('message') or {}).get('content')
    if isinstance(c, str):
        return c
    return ''.join(x.get('text', '') for x in (c or []) if isinstance(x, dict) and x.get('type') == 'text')


def local_day(ts):
    try:
        return datetime.fromisoformat(ts.replace('Z', '+00:00')).astimezone().strftime('%Y-%m-%d')
    except Exception:
        return None


def ctx(u):
    return u.get('input_tokens', 0) + u.get('cache_creation_input_tokens', 0) + u.get('cache_read_input_tokens', 0)


def body_after_head(t):
    return t.split('\n', 1)[1] if '\n' in t else ''


def first_line(t):
    # the thread tag line says nothing about the message
    return next((l.strip() for l in t.split('\n') if l.strip() and not l.startswith('[Thread:')), '')[:160]


def classify(body):
    return 'action' if ACTION.search(body) else 'status'


def sender_kind(name):
    # `<id> "<name>"` (orkumo send) or the from-name of SendMessage
    n = re.sub(r'^\S+ "', '', name or '').lstrip('🧭🌐 ')
    return 'orchestrator' if ORCH_NAME.match(n) else 'worker'


def scan(path, day):
    rows = []
    with open(path, errors='replace') as fh:
        for line in fh:
            try:
                rows.append(json.loads(line))
            except ValueError:
                pass
    names = [r.get('agentName') or r.get('customTitle') or r.get('name') or '' for r in rows if r.get('type') in ('agent-name', 'custom-title')]
    return rows, names


def measure_session(rows, day):
    reqs, seen = [], set()
    for i, r in enumerate(rows):
        if r.get('type') != 'assistant' or r.get('isSidechain'):
            continue
        m = r.get('message') or {}
        u = m.get('usage')
        if not u or m.get('id') in seen:
            continue
        seen.add(m.get('id'))
        reqs.append((i, ctx(u), u.get('output_tokens', 0), u.get('cache_creation_input_tokens', 0)))
    turn_ends = [i for i, r in enumerate(rows) if r.get('type') == 'system' and r.get('subtype') == 'turn_duration']
    out = []
    for i, r in enumerate(rows):
        if r.get('type') != 'user' or r.get('isSidechain') or local_day(r.get('timestamp', '')) != day:
            continue
        t = text_of(r)
        m = ORKUMO_HEAD.match(t)
        way, frm = (('orkumo send', m.group('from')) if m else (None, None))
        if not way:
            c = CROSS.search(t[:400])
            if c and t.lstrip().startswith(('Another Claude session', '<cross-session-message')):
                way, frm = 'SendMessage', c.group('from')
        if not way:
            continue
        body = body_after_head(t) if way == 'orkumo send' else t
        prev_end = max([j for j in turn_ends if j < i], default=-1)
        started = not any(prev_end < q[0] < i for q in reqs)
        te = next((j for j in turn_ends if j > i), None)
        tr = [q for q in reqs if q[0] > i and (te is None or q[0] < te)]
        before = [q for q in reqs if q[0] < i]
        rec = {
            'way': way, 'from': frm, 'senderKind': sender_kind(frm), 'class': classify(body),
            'guardWakes': bool(GUARD.search(body)),
            'chars': len(t), 'startedTurn': started, 'ts': r.get('timestamp'), 'firstLine': first_line(body),
            'requests': len(tr) if started else 0,
            'output': sum(q[2] for q in tr) if started else 0,
            'cacheCreation': sum(q[3] for q in tr if q[3] < REBUILD) if started else 0,
            # a compaction inside the turn makes the difference negative: no kept load then
            'kept': max(0, tr[-1][1] - before[-1][1]) if started and tr and before else 0,
        }
        out.append(rec)
    return out


def sender_side(rows, day, orch_ids):
    """`orkumo send` calls in Bash tool uses: (to an orchestrator?, --info?)"""
    calls = []
    for r in rows:
        if r.get('type') != 'assistant' or local_day(r.get('timestamp', '')) != day:
            continue
        for x in ((r.get('message') or {}).get('content') or []):
            if not (isinstance(x, dict) and x.get('type') == 'tool_use' and x.get('name') == 'Bash'):
                continue
            for m in SEND_CMD.finditer(str((x.get('input') or {}).get('command', ''))):
                args = m.group('args').split()
                target = next((a for a in args if not a.startswith('-')), '')
                calls.append({'info': '--info' in args, 'toOrchestrator': target.strip('"\'') in orch_ids})
    return calls


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--day', required=True)
    ap.add_argument('--projects', required=True)
    ap.add_argument('--mailbox')
    ap.add_argument('--agents', required=True, help='output of `orkumo agents --all --json`: who is an orchestrator')
    ap.add_argument('--records')
    a = ap.parse_args()
    agents = json.load(open(a.agents))['agents']
    orch = [x for x in agents if x.get('orchestrator') or x.get('role')]
    orch_ids = {x['id'] for x in orch}
    orch_sessions = {x['sessionId'] for x in orch if x.get('sessionId')}
    recs, calls, sessions = [], [], []
    for root, dirs, files in os.walk(a.projects):
        dirs[:] = [d for d in dirs if d != 'subagents']
        for f in files:
            if not f.endswith('.jsonl'):
                continue
            p = os.path.join(root, f)
            if datetime.fromtimestamp(os.path.getmtime(p)).strftime('%Y-%m-%d') < a.day:
                continue
            rows, names = scan(p, a.day)
            calls += sender_side(rows, a.day, orch_ids)
            # the live orchestrators, and their earlier sessions of the day (same name, reset)
            if f[:-6] not in orch_sessions and not any(ORCH_NAME.match(n.lstrip('🧭🌐 ')) for n in names):
                continue
            got = measure_session(rows, a.day)
            if got:
                sessions.append(f[:8])
                for g in got:
                    g['to'] = f[:8]
                recs += got
    info_kept = 0
    if a.mailbox and os.path.exists(a.mailbox):
        info_kept = sum(1 for m in json.load(open(a.mailbox)).get('messages', []) if local_day(m.get('createdAt', '')) == a.day)
    if a.records:
        json.dump(recs, open(a.records, 'w'), indent=1, ensure_ascii=False)

    def row(label, rs):
        st = [r for r in rs if r['startedTurn']]
        return (f"| {label} | {len(rs)} | {sum(r['class'] == 'status' for r in rs)} | {len(st)} | "
                f"{sum(r['requests'] for r in st)} | {sum(r['output'] for r in st)} | "
                f"{sum(r['cacheCreation'] for r in st)} | {sum(r['kept'] for r in st)} |")

    print(f"Tag {a.day}, Orchestrator-Sessions mit Meldungen: {len(sessions)} ({', '.join(sorted(sessions))})\n")
    print('| Weg / Absender | Meldungen | Inhalt Status, nicht handlungsrelevant (Marker-Regel) | Turns gestartet | Requests | Output Σ | Cache-Creation Σ ohne Rebuild | bleibende Last |')
    print('|---|---|---|---|---|---|---|---|')
    for way in ('orkumo send', 'SendMessage'):
        for kind in ('worker', 'orchestrator'):
            print(row(f'{way} · {kind}', [r for r in recs if r['way'] == way and r['senderKind'] == kind]))
    print(f"| orkumo send --info (Mailbox) | {info_kept} | {info_kept} | 0 | 0 | 0 | 0 | 0 |")
    print(row('gesamt', recs))
    print(row('nur Status (nicht auslösend)', [r for r in recs if r['class'] == 'status']))
    print(row('nur handlungsrelevant', [r for r in recs if r['class'] == 'action']))
    g = [r for r in recs if r['guardWakes']]
    print(f"\nWären alle {len(recs)} als --info gesendet: der Weck-Schutz weckt {len(g)} "
          f"(handlungsrelevant {sum(r['class'] == 'action' for r in g)}, Status {sum(r['class'] == 'status' for r in g)}); "
          f"handlungsrelevant ohne Marker, also nur über den Absender auslösend: {sum(r['class'] == 'action' and not r['guardWakes'] for r in recs)}.")
    to_o = [c for c in calls if c['toOrchestrator']]
    print(f"\nAbsenderseite (Bash `orkumo send` am {a.day}): {len(calls)} Aufrufe, davon an Orchestratoren {len(to_o)}, "
          f"mit --info {sum(c['info'] for c in calls)} (an Orchestratoren {sum(c['info'] for c in to_o)}).")


if __name__ == '__main__':
    sys.exit(main())
