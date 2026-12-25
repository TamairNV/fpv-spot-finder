// The map inside the simulator: see where you are, tap anywhere, take off there. Loaded when it's opened, gone when it's closed.
import { worldsAt, notBuilt, satTiles } from '../simplaces.js';

const el = (t, a = {}, ...kids) => { const n = document.createElement(t); for (const [k, v] of Object.entries(a)) if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v); n.append(...kids.flat().filter((x) => x != null)); return n; };
const SAT = satTiles([0, 0], 1, 1, 1)[0].url.replace(/tile\/.*/, 'tile/{z}/{y}/{x}');

/** at: [lon, lat]; turned: degrees from north; trail: [[lon, lat], ...] just flown; toLonLat(e, n), toBng(lon, lat); style: { url, fix };
    verb: what the button says; go(place) with { bng, at, name, where }; closed(): after it has gone. Returns { close } */
export async function flyMap({ holder, at, turned = 0, trail = [], worlds, toLonLat, toBng, style, go, closed, verb = 'Take off here' }) {
  const { default: gl } = await import('maplibre-gl');
  const card = el('div', { class: 'sim-map-card', 'aria-live': 'polite' }), box = el('div', { class: 'sim-map-in' });
  const sat = el('button', { 'aria-pressed': 'false', onclick: () => photo() }, 'Satellite'), root = el('div', { class: 'sim-map', role: 'dialog', 'aria-label': 'Map: pick a place' }, box,
    el('div', { class: 'sim-map-bar' }, sat, el('button', { onclick: () => map.flyTo({ center: at, zoom: Math.max(map.getZoom(), 14) }) }, 'Where am I'), el('button', { onclick: () => close() }, 'Close')), card);
  let gone = false, pin = null, map = null;
  const say = (...kids) => card.replaceChildren(...kids), hint = () => say(el('p', {}, verb === 'Take off here' ? 'Tap anywhere to take off there.' : 'Tap anywhere to go there.'));
  function close() { if (gone) return; gone = true; map?.remove(); root.remove(); closed?.(); }
  // nothing of this is for the 3D view under it (Escape and M: key_() in flysim.js)
  for (const k of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'keyup']) root.addEventListener(k, (e) => e.stopPropagation());
  holder.append(root); hint();
  map = new gl.Map({ container: box, center: at, zoom: 14, maxZoom: 18, minZoom: 8, pitchWithRotate: false, dragRotate: false, attributionControl: false, fadeDuration: 100 });
  map.touchZoomRotate.disableRotation();
  map.setStyle(style.url, { transformStyle: (_was, next) => style.fix(next) });
  map.addControl(new gl.AttributionControl({ compact: true }), 'bottom-right');
  map.addControl(new gl.NavigationControl({ showCompass: false }), 'top-right');
  map.on('error', () => {});          // a tile that doesn't come is no news
  const me = el('div', { class: 'sim-map-me', title: 'You are here' }); me.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 20 21 12 16.6 4 21Z"/></svg>';
  new gl.Marker({ element: me, rotation: turned, rotationAlignment: 'map' }).setLngLat(at).addTo(map);
  const line = (c) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } });
  map.on('style.load', () => {
    const label = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
    map.addSource('photo', { type: 'raster', tiles: [SAT], tileSize: 256, maxzoom: 19, attribution: 'Satellite \u00a9 Esri, Maxar, Earthstar Geographics' });
    map.addLayer({ id: 'photo', type: 'raster', source: 'photo', layout: { visibility: 'none' } }, label);
    map.addSource('unbuilt', { type: 'geojson', data: { type: 'FeatureCollection', features: notBuilt(worlds?.regions, toLonLat).map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [c] } })) } });
    map.addLayer({ id: 'unbuilt', type: 'fill', source: 'unbuilt', paint: { 'fill-color': '#201d1a', 'fill-opacity': 0.55, 'fill-antialias': false } });
    if (trail.length > 1) { map.addSource('trail', { type: 'geojson', data: line(trail) }); map.addLayer({ id: 'trail', type: 'line', source: 'trail', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#d9480f', 'line-width': 3 } }); }
  });
  function photo() { const on = sat.getAttribute('aria-pressed') !== 'true'; if (!map.getLayer('photo')) return; map.setLayoutProperty('photo', 'visibility', on ? 'visible' : 'none'); sat.setAttribute('aria-pressed', String(on)); }
  // what the map calls the place: the nearest name drawn round the tap
  const named = ({ x, y }) => { const near = map.queryRenderedFeatures([[x - 46, y - 46], [x + 46, y + 46]]).find((f) => f.layer.type === 'symbol' && (f.properties.name || f.properties['name:latin'])); return near ? near.properties['name:latin'] || near.properties.name : ''; };
  map.on('click', (e) => {
    const ll = [e.lngLat.lng, e.lngLat.lat], bng = toBng(...ll), name = named(e.point);
    pin ||= new gl.Marker({ color: '#4d7c0f' }); pin.setLngLat(ll).addTo(map);
    if (!worldsAt(worlds, bng).length) { say(el('p', {}, 'You can\u2019t fly here yet. The bright part of the map is ready.')); return; }
    const b = el('button', { class: 'sim-go', onclick: () => { close(); go({ bng, at: ll, name, where: '' }); } }, verb);
    say(...(name ? [el('b', {}, name)] : []), b); b.focus({ preventScroll: true });
  });
  box.querySelector('canvas')?.focus({ preventScroll: true });
  return { close, map };
}
