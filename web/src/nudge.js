// Small, dismissible one-line prompts ("snack bar") for the moments an account or a share actually
// helps: never a modal, at most one on screen, at most once per page load per key, and capped per
// key across visits (localStorage `fpvspots:nudge:<key>`).
import { el } from './util.js';

const shownThisLoad = new Set();
let current = null;

export function nudge({ key, max = 2, text, action, onAction, ms = 9000 }) {
  if (shownThisLoad.has(key)) return false;
  const k = `fpvspots:nudge:${key}`;
  let n = 0;
  try { n = Number(localStorage.getItem(k) || 0); } catch { return false; }
  if (n >= max) return false;
  shownThisLoad.add(key);
  try { localStorage.setItem(k, String(n + 1)); } catch { /* private mode */ }

  current?.remove();
  const done = (forever) => {
    bar.classList.add('out');
    setTimeout(() => bar.remove(), 220);
    if (current === bar) current = null;
    if (forever) try { localStorage.setItem(k, '99'); } catch { /* ignore */ }
  };
  const go = el('button', { class: 'nudge-go', type: 'button' }, action);
  go.addEventListener('click', () => { done(true); onAction?.(); });
  const x = el('button', { class: 'nudge-x', type: 'button', 'aria-label': 'Dismiss' }, '×');
  x.addEventListener('click', () => done(true));
  const bar = el('div', { class: 'nudge', role: 'status' }, el('span', { class: 'nudge-txt' }, text), go, x);
  document.body.append(bar);
  current = bar;
  setTimeout(() => bar.isConnected && done(false), ms);
  return true;
}
