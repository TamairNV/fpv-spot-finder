// Crisp inline SVG icon helpers (no emoji drift across platforms).
import { el } from './util.js';

export const SVG_PATHS = {
  crosshair: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  quad: '<path d="M5 5l4 4m6 0l4-4M5 19l4-4m6 0l4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="5" cy="5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="19" cy="5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="5" cy="19" r="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="19" cy="19" r="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="9.5" y="9" width="5" height="6" rx="1.5" fill="currentColor"/>',
  bando: '<path d="M3 21V9l5-4 4 3 4-4 5 5v12H3Zm3-2h3v-4H6v4Zm5 0h2v-5h-2v5Zm4 0h3v-3h-3v3ZM6 12h2V9H6v3Zm9 1h2v-2h-2v2Z"/>',
  back: '<path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/>',
  step: '<path d="M8.6 16.6 13.2 12 8.6 7.4 10 6l6 6-6 6z"/>',
  close: '<path d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7 4.3 4.3l6.3 6.3 6.3-6.3z"/>',
  expand: '<path d="M15 3h6v6h-2V5h-4V3ZM9 3v2H5v4H3V3h6Zm6 18v-2h4v-4h2v6h-6ZM3 15h2v4h4v2H3v-6Z"/>',
  play: '<path d="M8 5v14l11-7-11-7Z"/>',
  pause: '<path d="M6 5h4v14H6V5Zm8 0h4v14h-4V5Z"/>',
  stop: '<path d="M6 6h12v12H6z"/>',
  film: '<path d="M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 2v2h2V6H5Zm0 5v2h2v-2H5Zm0 5v2h2v-2H5ZM17 6v2h2V6h-2Zm0 5v2h2v-2h-2Zm0 5v2h2v-2h-2ZM9 6v5h6V6H9Zm0 7v5h6v-5H9Z" fill-rule="evenodd"/>',
  record: '<circle cx="12" cy="12" r="7"/>',
  fly: '<path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5Z"/>',
  spark: '<path d="m12 2 2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4L12 2Z"/>',
  vtx: '<path d="M12 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm-4.2-2.8a6 6 0 0 1 8.4 0l1.4-1.4a8 8 0 0 0-11.2 0l1.4 1.4Zm-2.9-2.8a10 10 0 0 1 14.2 0l1.4-1.4a12 12 0 0 0-17 0l1.4 1.4Z"/>',
  move: '<path d="M12 2l3 3h-2v4h4V7l3 3-3 3v-2h-4v4h2l-3 3-3-3h2v-4H7v2l-3-3 3-3v2h4V5H9l3-3Z"/>',
  layers: '<path d="M12 3 2 8l10 5 10-5-10-5Zm-7.6 8.8L2 13l10 5 10-5-2.4-1.2L12 15.6l-7.6-3.8Zm0 4.4L2 17.4l10 5 10-5-2.4-1.2L12 20l-7.6-3.8Z"/>',
  list: '<path d="M4 6h16v2H4V6Zm0 5h16v2H4v-2Zm0 5h16v2H4v-2Z"/>',
  note: '<path d="M4 4h12l4 4v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm11 1.5V9h3.5L15 5.5ZM7 12v2h10v-2H7Zm0 4v2h7v-2H7Z"/>',
  sun: '<path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm0-5 1.2 3h-2.4L12 2Zm0 20-1.2-3h2.4L12 22ZM2 12l3-1.2v2.4L2 12Zm20 0-3 1.2v-2.4L22 12ZM4.9 4.9l3 1.3-1.7 1.7-1.3-3Zm14.2 14.2-3-1.3 1.7-1.7 1.3 3Zm0-14.2-1.3 3-1.7-1.7 3-1.3ZM4.9 19.1l1.3-3 1.7 1.7-3 1.3Z"/>',
  wind: '<path d="M3 8h11.5a2.5 2.5 0 1 0-2.45-3h2.06a.5.5 0 1 1 .39.8H3V8Zm0 4h15.5a2.5 2.5 0 1 1-2.45 3h2.06a.5.5 0 1 0 .39-.8H3V12Zm0 4h8.5a2.5 2.5 0 1 1-2.45 3h2.06a.5.5 0 1 0 .39-.8H3V16Z"/>',
  camera: '<path d="M9 4 7.2 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.2L15 4H9Zm3 13a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-2a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/>',
  cloud: '<path d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.3 4.5 4.5 0 0 0 6.5 19Z"/>',
  warn: '<path d="M1 21h22L12 2 1 21Zm12-3h-2v-2h2v2Zm0-4h-2v-4h2v4Z"/>',
  bell: '<path d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2Zm6-6v-5a6 6 0 1 0-12 0v5l-2 2v1h16v-1l-2-2Z"/>',
  bellOff: '<path d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2Zm6-6v-5a6 6 0 0 0-8.6-5.4l8.6 8.6V16Zm3.4 5.4-1.4 1.4-2.8-2.8H4v-1l2-2v-5c0-1.1.3-2.2.8-3.1L2.6 4.7 4 3.3l17.4 17.4v.7Z"/>',
  chart: '<path d="M4 19h16v2H2V3h2v16Zm3-3V9h3v7H7Zm4.5 0V5h3v11h-3Zm4.5 0v-4h3v4h-3Z"/>',
  user: '<path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-4.4 0-8 2.2-8 5v2h16v-2c0-2.8-3.6-5-8-5Z"/>',
  locate: '<path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm8.9 3A9 9 0 0 0 13 3.1V1h-2v2.1A9 9 0 0 0 3.1 11H1v2h2.1A9 9 0 0 0 11 20.9V23h2v-2.1A9 9 0 0 0 20.9 13H23v-2h-2.1ZM12 19a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z"/>',
  share: '<path d="M14 4h6v6h-2V7.4l-7.3 7.3-1.4-1.4L16.6 6H14V4ZM5 6h6v2H6v10h10v-5h2v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z"/>',
  up: '<path d="M2 21h4V9H2v12Zm20-11a2 2 0 0 0-2-2h-6.3l1-4.6v-.3c0-.4-.2-.8-.4-1.1L13.2 1 6.6 7.6c-.4.4-.6.9-.6 1.4v10a2 2 0 0 0 2 2h9c.8 0 1.5-.5 1.8-1.2l3-7.1c.1-.2.2-.5.2-.7v-2Z"/>',
  down: '<path d="M22 3h-4v12h4V3ZM2 14a2 2 0 0 0 2 2h6.3l-1 4.6v.3c0 .4.2.8.4 1.1l1.1 1 6.6-6.6c.4-.4.6-.9.6-1.4V5a2 2 0 0 0-2-2H7c-.8 0-1.5.5-1.8 1.2l-3 7.1c-.1.2-.2.5-.2.7v2Z"/>',
  similar: '<path d="M7 4a5 5 0 1 0 0 10A5 5 0 0 0 7 4Zm0 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm10 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z"/>',
  go: '<path d="M21.7 11.3 12.7 2.3a1 1 0 0 0-1.4 0l-9 9a1 1 0 0 0 0 1.4l9 9a1 1 0 0 0 1.4 0l9-9a1 1 0 0 0 0-1.4ZM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5Z"/>',
  street: '<path d="M12 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm-2 7h4a2 2 0 0 1 2 2v5h-2v6h-4v-6H8v-5a2 2 0 0 1 2-2Z"/>',
  osm: '<path d="M15 4 9 2 3 4v18l6-2 6 2 6-2V2l-6 2Zm-1 15.4-4-1.3V4.6l4 1.3v13.5Z"/>',
  want: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/>',
  been: '<path d="m9.5 16.2-4.2-4.2-1.4 1.4 5.6 5.6 11-11-1.4-1.4z"/>',
  fav: '<path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.2 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.1-2.4 4.3-2.4 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21Z"/>',
  clock: '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 11h4v-2h-3V7h-2v6Z"/>',
  sat: '<path d="M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z"/>',
  rotl: '<path d="M7.1 7.1A7 7 0 1 1 5 12H3a9 9 0 1 0 2.6-6.4L3 3v6h6L7.1 7.1Z"/>',
  rotr: '<path d="M16.9 7.1A7 7 0 1 0 19 12h2a9 9 0 1 1-2.6-6.4L21 3v6h-6l1.9-1.9Z"/>',
  pin: '<path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"/>',
  home: '<path d="M12 3 2 12h3v8h5v-6h4v6h5v-8h3L12 3Z"/>',
};

export function svgIcon(name, cls = 'svg-ico') {
  const s = el('span', { class: cls, 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${SVG_PATHS[name] || ''}</svg>`;
  return s;
}

export function svgMarkup(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${SVG_PATHS[name] || ''}</svg>`;
}
