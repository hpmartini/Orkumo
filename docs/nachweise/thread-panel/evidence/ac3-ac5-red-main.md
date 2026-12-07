❯ src/test/redMain.test.tsx (2 tests | 2 failed) 75ms
× AC-5: two open threads of the same name get apart 67ms
× AC-3: an agent thread and a topic look different in the tabs 7ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

FAIL src/test/redMain.test.tsx > red on main > AC-5: two open threads of the same name get apart
AssertionError: expected 2 to be 3 // Object.is equality

- Expected

* Received

- 3

* 2

❯ src/test/redMain.test.tsx:17:33

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

FAIL src/test/redMain.test.tsx > red on main > AC-3: an agent thread and a topic look different in the tabs
AssertionError: expected 'lucide lucide-message-square shrink-0…' not to be 'lucide lucide-message-square shrink-0…' // Object.is equality
❯ src/test/redMain.test.tsx:22:27
20| strip([stateOf(thread('b', 'W', { agents: ['w1'], origin: { text: …
21| const icon = (id: string) => document.querySelector(`[data-thread-…
22| expect(icon('b')).not.toBe(icon('i'));
| ^
23| });
24| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯

Test Files 1 failed (1)
Tests 2 failed (2)
Start at 22:41:29
Duration 983ms (transform 287ms, setup 57ms, import 507ms, tests 75ms, environment 248ms)
