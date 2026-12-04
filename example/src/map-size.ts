import type { Map as MaplibreMap } from 'maplibre-gl';

/**
 * Re-measure the map once the layout is final, and whenever the visible viewport
 * changes.
 *
 * MapLibre sizes its canvas once, at construction, from the container's box, and
 * re-measures only when that box changes. The demo's `#map` is `inset: 0`, so as
 * soon as the stylesheet applies its box is already the correct one and the
 * container never "changes" again — a measurement taken before the CSS arrived
 * is therefore permanent. On a slow link a 393 px phone measures 377 px wide
 * (the body's default margin) and 304 px tall, and the globe is left in a band
 * at the top of a quarter-size canvas with black underneath. Re-measuring after
 * `load` (which fires after stylesheets) and on every visual-viewport change
 * closes that window.
 *
 * @param map - The map to keep sized.
 * @returns A function that removes the listeners.
 */
export function keepMapSized(map: MaplibreMap): () => void {
  const resize = (): void => {
    map.resize();
  };

  if (document.readyState === 'complete') resize();
  else window.addEventListener('load', resize, { once: true });

  // The iOS URL bar collapsing changes the visual viewport without changing the
  // layout viewport, so the container's ResizeObserver stays quiet.
  window.visualViewport?.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);

  return () => {
    window.removeEventListener('load', resize);
    window.visualViewport?.removeEventListener('resize', resize);
    window.removeEventListener('orientationchange', resize);
  };
}
