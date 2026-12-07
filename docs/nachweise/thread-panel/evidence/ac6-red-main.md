stdout | test/orchestratorThreads.test.js
[PTY] Service initialized with default shell: /bin/zsh

❯ test/orchestratorThreads.test.js (87 tests | 1 failed | 82 skipped) 15ms
↓ one line, no brackets or quotes, capped
↓ name, binding and linked agents from the report task
↓ an inbox entry binds to its task
↓ null for an unknown task
↓ view: summary from title, note, entry description and refs; repo of the project
↓ repo agents: sessions whose repo is the project repo, never the orchestrator
↓ creates, reuses a bound thread, keeps unbound names unique
↓ a reused thread that was closed opens again; links only grow
↓ read time only moves forward; unknown thread is a 404
↓ command marks: a command sent from the thread is marked at server time; cancel drops it
↓ state survives a restart: written by one process, read by another
↓ the tag line in front of the message
↓ without every transcript only the answered message proves; a rerun changes nothing
↓ a change to the role file during the scan is kept; a moved thread goes as it is then
↓ a Claude terminal keys its threads by its transcript uuid, not its pid row
↓ a repair keeps the tidy-up layer and undo stack of both files
↓ entries and merge links go with their thread; the session decides first; undo stays true
↓ F2-rest: a role undo of moved threads goes along to their session and takes back there only
↓ F2-rest: a run cut short before the role file shrank carries the undo once
↓ threads moved by an earlier repair: their stranded entries follow
↓ reads only appended whole lines; a half-written line waits; a rewritten file starts over
↓ F3: lists every entry of a long transcript, not only the last 5000
↓ N2: two first scans of the same transcript at once list every entry once
↓ agent before status task before project mention before the provisional name
↓ the start thread is opened anyway and the bound thread lets go of the agent
↓ a poll keeps the tidy-up layer and undo stack of the file
↓ a command mark claims its one turn; the next same command stays in the main chat
↓ a tidy-up move beats the mark; a merge carries the marked turn to its target
↓ a turn of tool calls alone has no entry
↓ a turn with text has its entry
↓ the text of a turn that follows tool calls is one entry with the key of the turn
↓ an empty entry is not served
↓ an answer that is only a tag no thread has is text, as the UI shows it
↓ an answer that is only the tag of a thread (closed ones too) has no entry
↓ a tag inside a code fence is text; a tag line between text lines is not
↓ counts the threads whose newest own message has no answer
↓ counts no closed thread
↓ counts a message of another agent no own message
↓ is the title of the agent, not its first prompt
↓ is nothing when the agent is named after its first prompt
↓ is the title of the task the thread is bound to
↓ never renames a thread the owner renamed
↓ is the request that created it
↓ is set once and never replaced
↓ is served with the thread list
↓ is null for a thread without one
↓ joins the thread of its topic although the thread was renamed since
↓ opens a thread of its own for another topic that shares the display name
↓ R2-2: joins the thread the start names, whatever its name, prompt and topic
↓ R2-2: two starts of one name with different threads stay in their threads
↓ R2-2: a closed thread the start names opens again
↓ lets go of a bound thread a poll linked the successor to
↓ a thread made by the server with nothing in it is closed
↓ a thread the owner made stays open
↓ a thread with an agent or with an entry in it stays open
↓ R2-6: a draft the user created stays open however long it waits
↓ R2-6: a thread the owner opened again stays open after the grace period
× closes a start tab whose agents no longer run, once the grace is over; data stays 10ms
✓ keeps a start tab while one of its agents runs 1ms
✓ keeps it when the sessions are unknown (no alive check) 1ms
✓ keeps a start tab with an entry, a bound task, a user origin or a manual name 2ms
✓ a start tab the owner opened again stays open 1ms
↓ threadAgentState: the most pressing state of the linked agents
↓ shows the thread in the closed list
↓ keeps a command mark sent from the thread after the action
↓ is the text behind the tag line, whole and multi-line
↓ is nothing for a thread that has its request already, an untagged text or a bare tag
↓ is nothing when two threads wear the tag
↓ is the first message under the tag with the request behind it, key without page prefix
↓ is null for an origin of an agent, before the message is typed, or for a peer message
↓ ignores a message from before the thread existed
↓ matches a request longer than the scanner keeps by its start
↓ the thread bound to the task wins over a worker thread
↓ else the one open unbound thread that links a referenced worker, in either id form
↓ no thread when none or several qualify, a closed or other-task thread never does
↓ the tagged answer and the reply that follows it land in the thread
↓ Claude: the first user prompt of the transcript, whole
↓ omp: the first user message of the session file, not the one-line preview
↓ null when nothing in the file is a user prompt, or the file is unreadable
↓ is read again when the file changes, not before
↓ changes when a thread closes or opens, though the chat did not grow
↓ R2-5: changes when an answer already listed gains visible text
↓ changes when an entry moves or a thread merges, though the chat did not grow
↓ keeps the counts of two orchestrators apart
↓ is no answer: not an entry, and the thread stays unanswered
↓ still routes the answers that follow it into the thread
↓ an answer with text behind its tag is an answer

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

FAIL test/orchestratorThreads.test.js > threads with nothing in them > AC-6: start tabs (only the start message of a started agent) > closes a start tab whose agents no longer run, once the grace is over; data stays
AssertionError: expected false to be true // Object.is equality

- Expected

* Received

- true

* false

❯ test/orchestratorThreads.test.js:1059:28
1057| s.closeEmpty('lead', [], later, dead);
1058| const [after] = s.list('lead');
1059| expect(after.closed).toBe(true);
| ^
1060| // a plain close: origin and agents are still there, the owner c…
1061| expect(after.origin.text).toBe(made.origin.text);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

Test Files 1 failed (1)
Tests 1 failed | 4 passed | 82 skipped (87)
Start at 22:34:28
Duration 662ms (transform 151ms, setup 43ms, import 246ms, tests 15ms, environment 270ms)
