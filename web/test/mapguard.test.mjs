import test from 'node:test';
import assert from 'node:assert/strict';
import { guardRenderQueue } from '../src/mapguard.js';

// Same logic as MapLibre 4.7.1 src/util/task_queue.ts
class TaskQueue {
  constructor() { this._queue = []; this._id = 0; this._cleared = false; this._currentlyRunning = false; }
  add(callback) { const id = ++this._id; this._queue.push({ callback, id, cancelled: false }); return id; }
  run(ts = 0) {
    if (this._currentlyRunning) throw new Error('Attempting to run(), but is already running.');
    const queue = this._currentlyRunning = this._queue;
    this._queue = [];
    for (const t of queue) { if (t.cancelled) continue; t.callback(ts); if (this._cleared) break; }
    this._cleared = false;
    this._currentlyRunning = false;
  }
}

test('unguarded: one throwing task jams the queue for good (the bug)', () => {
  const q = new TaskQueue();
  q.add(() => { throw new Error('boom'); });
  assert.throws(() => q.run());
  q.add(() => {});
  assert.throws(() => q.run(), /already running/);
});

test('guarded: a throwing task is reported, later tasks still run, the queue keeps working', () => {
  const q = new TaskQueue();
  const reported = [];
  guardRenderQueue({ _renderTaskQueue: q }, (err, where) => reported.push([err.message, where]));
  const ran = [];
  q.add(() => { throw new Error('boom'); });
  q.add(() => ran.push('after'));
  q.run();
  assert.deepEqual(reported, [['boom', 'map frame']]);
  assert.deepEqual(ran, ['after']);
  assert.equal(q._currentlyRunning, false);
  q.add(() => ran.push('next frame'));
  q.run();
  assert.deepEqual(ran, ['after', 'next frame']);
});

test('guarded twice is a no-op', () => {
  const q = new TaskQueue();
  const m = { _renderTaskQueue: q };
  guardRenderQueue(m); const add = q.add; guardRenderQueue(m);
  assert.equal(q.add, add);
});
