import { API_BASE_URL } from './apiConfig';

const STYLE_ID = 'module-styles';
let loading: { gen: number; done: Promise<void> } | null = null;

async function load(gen: number) {
  // fetch, not <link>: a paired client's requests get their token there (remoteClient)
  const res = await fetch(`${API_BASE_URL}/modules/_ui.css${gen ? `?v=${gen}` : ''}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const css = await res.text();
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.append(style); // after the host's CSS, which it contains in the right order
  }
  style.textContent = css;
}

/**
 * Loads the stylesheet of all module UIs, once per module generation. Never rejects: a module
 * without styles is better than none (an older remote instance has no such route).
 */
export function loadModuleStyles(gen: number): Promise<void> {
  if (loading?.gen !== gen) {
    const entry = {
      gen,
      done: load(gen).catch((error) => {
        console.error('[Modules] Styles failed to load:', error);
        if (loading === entry) loading = null; // the next mount tries again
      }),
    };
    loading = entry;
  }
  return loading.done;
}
