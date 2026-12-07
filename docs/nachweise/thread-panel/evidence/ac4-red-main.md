Error: Not implemented: HTMLCanvasElement.prototype.getContext (without installing the canvas npm package)
stderr | src/test/noAutoSwitch.test.tsx > no automatic switch to the tab of a question > a pane opened while a thread asks stays on Main and hints
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act

stderr | src/test/noAutoSwitch.test.tsx > no automatic switch to the tab of a question > a pane opened while a thread asks stays on Main and hints
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act

stderr | src/test/noAutoSwitch.test.tsx > no automatic switch to the tab of a question > a pane opened while a thread asks stays on Main and hints
An update to ChatPane inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
/_ fire events that update state _/
});
/_ assert on the output _/

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act

❯ src/test/noAutoSwitch.test.tsx (3 tests | 2 failed) 10073ms
× typing in Main: a question of a thread leaves tab, draft, caret and focus alone 5004ms
× a pane opened while a thread asks stays on Main and hints 5002ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

FAIL src/test/noAutoSwitch.test.tsx > no automatic switch to the tab of a question > typing in Main: a question of a thread leaves tab, draft, caret and focus alone
Error: Test timed out in 5000ms.
If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
❯ src/test/noAutoSwitch.test.tsx:144:3
142|
143| describe('no automatic switch to the tab of a question', () => {
144| it('typing in Main: a question of a thread leaves tab, draft, caret …
| ^
145| const { update } = mount();
146| await waitFor(() => expect(tabOf('t1')).toBeTruthy());

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

FAIL src/test/noAutoSwitch.test.tsx > no automatic switch to the tab of a question > a pane opened while a thread asks stays on Main and hints
Error: Test timed out in 5000ms.
If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
❯ src/test/noAutoSwitch.test.tsx:161:3
159| });
160|
161| it('a pane opened while a thread asks stays on Main and hints', asyn…
| ^
162| mount({ agent: { question: prose('Ship it?') } });
163| await waitFor(() => expect(screen.getByText(/Waiting for you in th…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯

Test Files 1 failed (1)
Tests 2 failed | 1 passed (3)
Start at 22:28:34
Duration 11.04s (transform 389ms, setup 47ms, import 626ms, tests 10.07s, environment 208ms)
