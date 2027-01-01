export function mount(el) {
  el.textContent = 'ruhig läuft';
  return () => el.replaceChildren();
}
