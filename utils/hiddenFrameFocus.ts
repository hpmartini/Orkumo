/* global Document, FocusEvent */
/**
 * A frame that is kept mounted while another view is shown (VS Code in Code mode, a module's page)
 * can still call `window.focus()`, and VS Code does when it finishes loading: what the user types
 * then goes into a page nobody sees. `inert` does not stop that, so the focus is handed back.
 * @returns stops watching
 */
export function keepFocusFromHiddenFrames(doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win) return () => {};
  let last: HTMLElement | null = null;
  const onOut = (e: FocusEvent) => {
    last = e.target instanceof HTMLElement ? e.target : null;
  };
  const onBlur = () => {
    const taker = doc.activeElement;
    if (taker?.tagName !== 'IFRAME' || taker.checkVisibility()) return;
    const back = last;
    // After this event: the browser completes the frame's focus first, an answer inside the event
    // shows the field as active while the keys still go to the frame
    setTimeout(() => {
      (taker as HTMLElement).blur();
      win.focus();
      if (back?.isConnected) back.focus({ preventScroll: true });
    });
  };
  doc.addEventListener('focusout', onOut, true);
  win.addEventListener('blur', onBlur);
  return () => {
    doc.removeEventListener('focusout', onOut, true);
    win.removeEventListener('blur', onBlur);
  };
}
