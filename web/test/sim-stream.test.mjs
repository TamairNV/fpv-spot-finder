import test from 'node:test';
import assert from 'node:assert/strict';
import { failed, Pool, within, usable } from '../src/sim/stream.js';

test('only a real 404 ends a square early', () => {
  const t = { until: 45000 };
  let now = 0;
  for (const wait of [1000, 3000, 9000, 27000, Infinity]) {
    failed(t, 503, now);
    assert.equal(t.retry, now + wait);
    assert.equal(t.bad, false);
    assert.equal(t.state, 'wait');
    now = t.retry;
  }
  failed(t, undefined, 45000);
  assert.equal(t.bad, true);
  const other = { until: 45000 };
  failed(other, '404', 0);
  assert.equal(other.bad, false);
  failed(other, 404, 1);
  assert.equal(other.bad, true);
});

test('a deadline stops the body as well as the request and leaves siblings alone', async () => {
  const a = new AbortController();
  let child;
  await assert.rejects(within(a.signal, 5, (s) => { child = s; return new Promise(() => {}); }));
  assert.ok(child.aborted && !a.signal.aborted);
  const waiting = within(a.signal, 10000, () => new Promise(() => {}));
  a.abort();
  await assert.rejects(waiting);
});

function crew(size) {
  const workers = [];
  const pool = new Pool(size, () => {
    const w = { sent: [], postMessage(msg) { this.sent.push(msg); }, terminate() { this.closed = true; } };
    workers.push(w);
    return w;
  });
  return { pool, workers };
}

test('only the broken worker loses its jobs and they get one more go elsewhere', async () => {
  const { pool, workers } = crew(2);
  const a = pool.ask({ job: 'tile' }), b = pool.ask({ job: 'picture' }), c = pool.ask({ job: 'roads' });
  const [first, second] = workers;
  first.onerror();
  await Promise.resolve();
  assert.ok(first.closed);
  assert.deepEqual(second.sent.map((m) => m.job), ['picture', 'tile', 'roads']);
  second.onmessage({ data: { id: second.sent[0].id, out: 7 } });
  assert.equal(await b, 7);
  second.onmessageerror();
  await Promise.all([assert.rejects(a), assert.rejects(c)]);
  const d = pool.ask({ job: 'tile' }), fresh = workers.find((w) => !w.closed && w.sent.length);
  assert.ok(!fresh.closed);
  fresh.onmessage({ data: { id: fresh.sent[0].id, err: '404', status: 404 } });
  await assert.rejects(d, { status: 404 });
  pool.dispose();
});

test('one worker is replaced and a cancelled retry cannot hang', async () => {
  const { pool, workers } = crew(1);
  const a = pool.ask({ job: 'tile' });
  workers[0].onmessageerror();
  await Promise.resolve();
  a.stop();
  await assert.rejects(a);
  assert.equal(workers[1].sent[1].job, 'stop');
  const b = pool.ask({ job: 'tile' });
  pool.dispose();
  await assert.rejects(b);
});

test('only the first coarse picture can have gaps', () => {
  assert.ok(usable(false, 17, true));
  assert.ok(!usable(false, 17, false));
  assert.ok(!usable(false, 18, false));
  assert.ok(!usable(false, 19, true));
  assert.ok(usable(true, 19, false));
});

test('a worker which cannot start also gets only one retry', async () => {
  let attempts = 0;
  const pool = new Pool(2, () => { attempts++; throw new Error('missing script'); });
  await assert.rejects(pool.ask({ job: 'tile' }), /missing script/);
  assert.equal(attempts, 2);
  pool.dispose();
});

test('an index that did not come is asked for again; one that is not there is not', async () => {
  const { persist } = await import('../src/sim/stream.js'), run = async (answers) => { let n = 0; const got = []; await persist(async (why) => { const a = answers[n++]; if (a?.status) { why(a); return null; } return a; }, (d) => got.push(d), () => false, [0, 0]); return [n, got]; };
  assert.deepEqual(await run([{ status: 500 }, 'here', 'no more']), [2, [null, 'here']]);
  assert.deepEqual(await run([{ status: 404 }, 'here']), [1, [null]]);
  assert.deepEqual(await run([null, null, null, 'too late']), [3, [null, null, null]]);
});
