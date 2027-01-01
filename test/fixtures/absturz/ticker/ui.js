// Dies as a module with its own React does: the error goes to the window, the div is empty after it
export function mount(el) {
  el.innerHTML = '<button type="button">Crash</button>';
  el.querySelector('button').onclick = () => {
    el.replaceChildren();
    throw new Error('ticker view failed');
  };
  return () => el.replaceChildren();
}
