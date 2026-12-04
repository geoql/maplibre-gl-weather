import type { Map as MaplibreMap, MapSourceDataEvent } from 'maplibre-gl';

const BASEMAP_SOURCE = 'satellite';

interface BasemapTiles {
  readonly requested: number;
  readonly loaded: number;
}

/**
 * Draw a live report of the numbers that decide whether this page can fill the
 * screen: viewport, pixel ratio, the canvas backing store against its CSS box,
 * the GL limits, and how much of the basemap has arrived.
 *
 * Enabled with `?debug=1`, so a phone can report its own state without a
 * desktop inspector. Demo-only: nothing here belongs in the library.
 *
 * @param map - The map the demo created.
 * @returns A function that removes the overlay and its listeners.
 */
export function installDebugOverlay(map: MaplibreMap): () => void {
  const element = document.getElementById('debug');
  if (!element) return () => undefined;
  element.hidden = false;

  const tiles = new Map<number, string>();
  const onTiles = (event: MapSourceDataEvent): void => {
    if (event.sourceId !== BASEMAP_SOURCE || !event.tile) return;
    tiles.set(event.tile.uid, event.tile.state);
  };
  map.on('sourcedata', onTiles);

  let renders = 0;
  const onRender = (): void => {
    renders += 1;
  };
  map.on('render', onRender);

  const readBasemap = (): BasemapTiles => {
    let loaded = 0;
    for (const state of tiles.values()) if (state === 'loaded') loaded += 1;
    return { requested: tiles.size, loaded };
  };

  const report = (): string => {
    const canvas = map.getCanvas();
    const gl = canvas.getContext('webgl2');
    const box = canvas.getBoundingClientRect();
    const viewport = window.visualViewport;
    const basemap = readBasemap();
    const highp = gl?.getShaderPrecisionFormat(
      gl.FRAGMENT_SHADER,
      gl.HIGH_FLOAT,
    );
    const round = (value: number | undefined | null): string =>
      typeof value === 'number' ? value.toFixed(value % 1 === 0 ? 0 : 2) : '?';

    return [
      `ua        ${navigator.userAgent}`,
      `inner     ${window.innerWidth}x${window.innerHeight}`,
      `visual    ${round(viewport?.width)}x${round(viewport?.height)} offsetTop ${round(viewport?.offsetTop)}`,
      `dpr       ${round(window.devicePixelRatio)}  map ${round(map.getPixelRatio())}`,
      `canvas    attr ${canvas.width}x${canvas.height}  client ${canvas.clientWidth}x${canvas.clientHeight}`,
      `canvas    box ${round(box.width)}x${round(box.height)} at ${round(box.top)}`,
      `gl        draw ${gl?.drawingBufferWidth ?? '?'}x${gl?.drawingBufferHeight ?? '?'}  ${gl?.getParameter(gl.VERSION) ?? '?'}`,
      `limits    tex ${gl?.getParameter(gl.MAX_TEXTURE_SIZE) ?? '?'}  rb ${gl?.getParameter(gl.MAX_RENDERBUFFER_SIZE) ?? '?'}`,
      `float     linear ${Boolean(gl?.getExtension('OES_texture_float_linear'))}  colour ${Boolean(gl?.getExtension('EXT_color_buffer_float'))}`,
      `highp     ${highp ? `precision ${highp.precision} range ${highp.rangeMin}..${highp.rangeMax}` : 'unavailable'}`,
      `basemap   ${basemap.loaded}/${basemap.requested} tiles loaded`,
      `renders   ${renders}`,
    ].join('\n');
  };

  const tick = (): void => {
    element.textContent = report();
  };
  tick();
  const timer = window.setInterval(tick, 500);

  return () => {
    window.clearInterval(timer);
    map.off('sourcedata', onTiles);
    map.off('render', onRender);
    element.hidden = true;
  };
}
