#!/usr/bin/env python3
"""claude CLI stub for scripts/review/haenger-last.sh: lists the sessions of $STUB_STATE and, attached,
redraws its screen like a working Claude Code TUI (a frame every 80 ms, a full redraw every 20 s)."""
import json, os, sys, time

args = sys.argv[1:]
cmd = args[0] if args else ''
if cmd == '--version':
    print('2.1.318 (Claude Code)')
elif cmd == 'agents':
    with open(os.environ['STUB_STATE']) as f:
        print(f.read())
elif cmd == 'attach':
    line = 'load test output 0123456789 ' * 4
    frame = 0
    while True:
        rows = 2000 if frame % 250 == 0 else 12
        body = ''.join(f'\x1b[3{i % 7 + 1}m{frame:06d} {line[:90]}\x1b[0m\r\n' for i in range(rows))
        sys.stdout.write(f'\x1b[H{body}')
        sys.stdout.flush()
        frame += 1
        time.sleep(0.08)
