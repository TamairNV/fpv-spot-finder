// Spotter design system SVG shapes, quad mark, cover race-gates, and OSD battery cells.
import { el } from './util.js';
import { words } from './country.js';

export const LEGAL_LABEL = {
  get clear() { return words().label.clear; },
  get partly() { return words().label.partly; },
  get sub250() { return words().label.sub250; },
  get nofly() { return words().label.nofly; },
};

/**
 * Determine legal status key from spot properties and whether the active profile is A3.
 * @returns {'clear' | 'partly' | 'sub250' | 'nofly'}
 */
export function legalStatusOf(p, a3) {
  const L = p?.legal;
  if (!L) return 'clear';
  if (!a3) return (L.flags || []).length ? 'partly' : 'clear';
  const pct = L.a3_clear_pct ?? 0;
  if (pct >= 90) return 'clear';
  if (pct >= 30) return 'partly';
  return 'sub250';
}

/**
 * Inline SVG shape for legal status or bando diamond so meaning never relies on colour alone.
 * @param {'clear' | 'partly' | 'sub250' | 'nofly' | 'bando'} status
 * @param {number} [size=12]
 */
export function legalShapeSvg(status = 'clear', size = 12) {
  const cls = `sp-shape sp-shape-${status}`;
  let inner = '';
  if (status === 'clear') {
    inner = '<circle cx="6" cy="6" r="5" class="sp-fill"/>';
  } else if (status === 'partly') {
    inner = '<circle cx="6" cy="6" r="4.5" class="sp-stroke"/><path d="M6 1.5 A4.5 4.5 0 0 0 6 10.5 Z" class="sp-fill"/>';
  } else if (status === 'sub250') {
    inner = '<circle cx="6" cy="6" r="4.25" class="sp-stroke"/>';
  } else if (status === 'bando') {
    inner = '<path d="M6 0.8 L11.2 6 L6 11.2 L0.8 6 Z" class="sp-fill"/>';
  } else {
    inner = '<rect x="1" y="1" width="10" height="10" rx="1.5" class="sp-stroke"/><path d="M1.5 7.5 L7.5 1.5 M4.5 10.5 L10.5 4.5" class="sp-stroke"/>';
  }
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 12 12" aria-hidden="true" focusable="false">${inner}</svg>`;
}

/** Inline Spotter quad logo mark using CSS token classes (.q-arm, .q-ring, .q-body). */
export function quadMarkSvg(cls = 'ms-mark') {
  return `<svg class="${cls}" viewBox="0 0 40 40" aria-hidden="true" focusable="false"><path class="q-arm" d="M11 11 L29 29 M29 11 L11 29"/><circle class="q-ring" cx="9" cy="9" r="6.5"/><circle class="q-ring" cx="31" cy="9" r="6.5"/><circle class="q-ring" cx="9" cy="31" r="6.5"/><circle class="q-ring" cx="31" cy="31" r="6.5"/><rect class="q-body" x="14" y="14" width="12" height="12" rx="3.5"/></svg>`;
}

/** Cover race-gates illustration from the Spotter design system, token-driven. */
export function raceGatesSvg() {
  return `<svg class="sp-gates-art" viewBox="0 0 480 288" aria-hidden="true" focusable="false">
  <rect class="rg-sig" x="16" y="16" width="216" height="232" rx="12"/>
  <path class="rg-osd" d="M4 20 V4 H20 M228 4 H244 V20 M244 244 V260 H228 M20 260 H4 V244"/>
  <path class="rg-gate" stroke-width="7" d="M40 248 V96 A16 16 0 0 1 56 80 H192 A16 16 0 0 1 208 96 V248"/>
  <path class="rg-gate" stroke-width="5" d="M70 196 V100 A11 11 0 0 1 81 89 H167 A11 11 0 0 1 178 100 V196"/>
  <path class="rg-gate" stroke-width="3.5" d="M91 160 V103 A7 7 0 0 1 98 96 H150 A7 7 0 0 1 157 103 V160"/>
  <path class="rg-gate" stroke-width="2.5" d="M105 136 V105 A4 4 0 0 1 109 101 H139 A4 4 0 0 1 143 105 V136"/>
  <path class="rg-gate" stroke-width="2" d="M114 120 V106 A2 2 0 0 1 116 104 H132 A2 2 0 0 1 134 106 V120"/>
  <path class="rg-path" d="M28 236 C70 214 150 210 138 168 C130 140 118 132 124 112"/>
  <rect class="rg-pop" x="264" y="16" width="136" height="112" rx="12"/>
  <rect class="rg-ink" x="264" y="144" width="136" height="104" rx="12"/>
  <rect class="rg-clr" x="416" y="120" width="48" height="48" rx="12"/>
  <rect class="rg-stop" x="416" y="184" width="48" height="64" rx="12"/>
  <rect class="rg-h2" x="416" y="16" width="18" height="18" rx="3"/>
  <rect class="rg-h1" x="438" y="16" width="18" height="18" rx="3"/>
  <rect class="rg-h1" x="416" y="38" width="18" height="18" rx="3"/>
  <rect class="rg-h2" x="438" y="38" width="18" height="18" rx="3"/>
  <rect class="rg-h1" x="460" y="38" width="18" height="18" rx="3"/>
  <rect class="rg-h2" x="438" y="60" width="18" height="18" rx="3"/>
</svg>`;
}

/** OSD 10-cell battery gauge bar for scores out of 100. */
export function batteryCellsEl(value) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const lit = Math.round(v / 10);
  const cells = [];
  for (let i = 0; i < 10; i++) {
    cells.push(el('span', { class: `sp-cell${i < lit ? ' is-on' : ''}` }));
  }
  return el('span', {
    class: 'sp-cells',
    role: 'img',
    'aria-label': `${Math.round(v)} out of 100`,
  }, ...cells);
}
