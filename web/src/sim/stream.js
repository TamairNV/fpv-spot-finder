// Include the body in the deadline. A late decode must leave the canvas alone.
export async function within(stop, ms, work) {
  const a = new AbortController(), abort = () => a.abort();
  if (stop.aborted) throw new Error('stopped');
  stop.addEventListener('abort', abort);
  const timer = setTimeout(abort, ms);
  try {
    const ended = new Promise((_, no) => a.signal.addEventListener('abort', () => no(new Error('stopped'))));
    return await Promise.race([ended, work(a.signal)]);
  } finally {
    clearTimeout(timer);
    stop.removeEventListener('abort', abort);
  }
}

export async function json(url, signal, cache) {
  const r = await fetch(url, { signal, cache });
  if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
  return r.json();
}

// A first rough picture can have gaps. Never cover a good one with them.
export const usable = (whole, zoom, first) => whole || (first && zoom === 17);

const waits = [1000, 3000, 9000, 27000];

export function failed(t, status, now) {
  const wait = waits[t.failures || 0];
  t.failures = (t.failures || 0) + 1;
  t.retry = wait ? now + wait : Infinity;
  t.bad = status === 404 || now >= t.until;
  t.state = t.bad ? 'bad' : 'wait';
}

// Each worker owns its replies. Leave an idle failure until the next job
// so a missing script cannot start a loop of its own. All requests are copied, so they can go twice.
export class Pool {
  constructor(size, make) {
    this.size = size; this.make = make; this.next = 0;
    this.slots = Array.from({ length: size }, () => new Map());
  }

  start(slot) {
    const w = slot.worker = this.make();
    w.onmessage = ({ data }) => {
      const j = slot.get(data.id);
      if (!j || slot.worker !== w) return;
      slot.delete(data.id);
      if (data.err) j.no(Object.assign(new Error(data.err), { status: data.status }));
      else j.ok(data.out);
    };
    w.onerror = w.onmessageerror = () => {
      if (slot.worker !== w) return;
      slot.worker = null; w.terminate();
      const lost = [...slot.values()]; slot.clear();
      if (lost.length && this.size > 1) {
        try { this.start(slot); } catch { /* try again on demand */ }
      }
      for (const j of lost) j.no(Object.assign(new Error('worker failed'), { lost: slot }));
    };
    return w;
  }

  ask(msg) {
    let slot, id, stopped = false;
    const send = (avoid) => new Promise((ok, no) => {
      if (this.dead || stopped) return no(new Error('stopped'));
      const choices = this.slots.filter((s) => s !== avoid || this.size === 1);
      slot = choices.reduce((a, b) => b.size < a.size ? b : a);
      id = ++this.next;
      let w;
      try { w = slot.worker || this.start(slot); }
      catch (e) { return no(Object.assign(new Error(e.message), { lost: slot })); }
      slot.set(id, { ok, no });
      try { w.postMessage({ ...msg, id }); }
      catch (e) { slot.delete(id); no(e); }
    });
    const done = send().catch((e) => {
      if (!e.lost) throw e;
      return send(e.lost);
    });
    done.stop = () => {
      stopped = true;
      const j = slot?.get(id);
      if (!j) return;
      slot.delete(id); j.no(new Error('stopped'));
      slot.worker.postMessage({ id, job: 'stop' });
    };
    return done;
  }

  dispose() {
    this.dead = true;
    for (const slot of this.slots) {
      slot.worker?.terminate(); slot.worker = null;
      for (const j of slot.values()) j.no(new Error('closed'));
      slot.clear();
    }
  }
}

/** take(what get() brought, or null). A connection that drops out gets more chances; the flight goes on without it meanwhile. get(why): why(error) */
export async function persist(get, take, dead, waits = [2000, 8000, 30000, 120000]) {
  for (let i = 0; ; i++) {
    let missing = false;
    const data = await get((e) => { missing = e.status === 404; });
    if (dead()) return;
    take(data);
    if (data || missing || i === waits.length) return;
    await new Promise((r) => setTimeout(r, waits[i]));
    if (dead()) return;
  }
}
