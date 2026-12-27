import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeHistory, panelDisplay, panelResult, readSample, requestRows, watchHistory} from '../src/history.js';
import {nearest, plot} from '../src/plot.js';

function sample(now, id = 'm') {
  return {now, id, service: {rows: [[now - .1, 0]], uptime: now}, model: {rows: [[now, 1]], recent: []}};
}

test('time deduplication, window clipping, request de-duplication, model and service restart', () => {
  const a = sample(200);
  a.model.rows = [[132, 1], [159, 1], [200, 2]];
  const b = sample(201);
  b.model.rows = [[200, null], [201, 3]];
  const merged = mergeHistory(a, b, 60);
  assert.deepEqual(merged.model.rows, [[159, 1], [200, null], [201, 3]]);
  const switched = mergeHistory(merged, sample(202, 'other'), 60);
  assert.deepEqual(switched.model.rows, [[202, 1]]);
  const restart = sample(203, 'other');
  restart.service.uptime = 1;
  assert.deepEqual(mergeHistory(switched, restart, 60).model.rows, [[203, 1]]);
  const requests = requestRows({requests: [{id: '1', state: 'decode', tps: null}, {id: '2', state: 'done', tps: 3.1}],
    recent: [{id: '2', at: 10, tps: 3}, {id: '3', at: 9, tps: 4}]});
  assert.deepEqual(requests.active, [{id: '1', state: 'decode', tps: null}]);
  assert.deepEqual(requests.completed.map(r => [r.id, r.at, r.tps]), [['2', 10, 3.1], ['3', 9, 4]]);
});

test('rolling updates clip and replace the cursor without re-processing old timestamps', () => {
  let reads = 0;
  const previous = sample(300);
  previous.model.rows = Array.from({length: 301}, (_, i) => {
    const row = [i, 1];
    Object.defineProperty(row, 0, {get() { reads++; return i; }});
    return row;
  });
  const next = sample(302);
  next.model.rows = [[300, null], [301, 2], [301, 3], [302, 4]];
  const {rows} = mergeHistory(previous, next, 300).model;
  assert.ok(reads <= previous.model.rows.length + 2, `${reads} timestamp reads`);
  assert.deepEqual(rows, [...previous.model.rows.slice(2, -1), [300, null], [301, 3], [302, 4]]);
  assert.deepEqual(previous.model.rows.at(-1), [300, 1]);
});

test('late samples keep the last correction and the same 20000-row cap as ordered polls', () => {
  const previous = sample(2000);
  previous.model.rows = Array.from({length: 20000}, (_, i) => [i / 10, 1]);
  const ordered = sample(2001), late = sample(2001);
  ordered.model.rows = [[1999.9, null], [2000, 2], [2001, 3]];
  late.model.rows = [[2000, 0], [1999.9, null], [2001, 3], [2000, 2]];
  for (const next of [ordered, late]) {
    const {rows} = mergeHistory(previous, next, 3600).model;
    assert.equal(rows.length, 20000);
    assert.deepEqual(rows[0], [.2, 1]);
    assert.deepEqual(rows.slice(-3), ordered.model.rows);
  }
});

test('range selection waits for matching data; failure and retry keep the last frame', () => {
  const view = sample(200);
  const initial = panelResult({}, {view}, 300, null);
  const pending = panelDisplay(initial, 3600, null);
  assert.equal(pending.loading, true);
  assert.equal(pending.view, view);
  assert.equal(pending.displayedRange, 300);
  const failed = panelResult(initial, {view: null, error: 'offline'}, 3600, null);
  const after = panelDisplay(failed, 3600, null);
  assert.equal(after.view, view);
  assert.equal(after.failure, 'offline');
  assert.equal(after.displayedRange, 300);
  const recovered = panelDisplay(panelResult(failed, {view: sample(205)}, 3600, null), 3600, null);
  assert.equal(recovered.displayedRange, 3600);
  assert.equal(recovered.view.now, 205);
  assert.equal(recovered.failure, null);
});

test('returning to the automatic model immediately restores its own range and sample', () => {
  const first = panelResult({}, {view: sample(100, 'a')}, 60, null);
  const failed = panelResult(first, {error: 'offline'}, 300, 'b');
  assert.equal(panelDisplay(failed, 300, 'b').switching, true);
  const back = panelDisplay(failed, 300, 'a');
  assert.equal(back.loading, true);
  assert.equal(back.switching, false);
  assert.equal(back.displayedRange, 60);
  const partial = panelResult(failed, {view: {...sample(110, 'a'), model: null, modelError: 'timeout'}}, 300, 'a');
  assert.equal(panelDisplay(partial, 300, 'a').view.now, 100);
  assert.equal(panelDisplay(partial, 300, 'a').displayedRange, 60);
});

test('a new selection of a returning model waits for its own history, not the fallback frame', () => {
  const last = {id: 'b'};
  const fallback = panelResult({}, {view: sample(100, 'a')}, 300, last);
  assert.equal(panelDisplay(fallback, 300, last).switching, false);
  const retry = panelDisplay(fallback, 300, {id: 'b'});
  assert.ok(retry.switching && retry.loading);
  assert.equal(panelDisplay(fallback, 300, {id: 'a'}).switching, false);
});

test('model failures preserve a coherent snapshot but never substitute a different model or uptime', () => {
  const initial = panelResult({}, {view: sample(100)}, 300, 'm');
  const broken = {...sample(102), model: null, modelError: 'timeout'};
  const state = panelResult(initial, {view: broken}, 300, 'm');
  const display = panelDisplay(state, 300, 'm');
  assert.equal(display.view.now, 100);
  assert.equal(display.partial, true);
  assert.equal(display.failure, 'timeout');
  assert.equal(panelDisplay(state, 300, 'other').switching, true);
  const failed = panelResult(state, {error: 'connection'}, 300, 'other');
  assert.equal(panelDisplay(failed, 300, 'other').switching, true);
  const next = panelResult(state, {view: {...broken, id: 'other'}}, 300, 'other');
  assert.equal(panelDisplay(next, 300, 'other').view.model, null);
  const reset = panelResult(state, {view: {...broken, service: {uptime: 1}}}, 300, 'm');
  assert.equal(panelDisplay(reset, 300, 'm').view.model, null);
});

test('local setup, gateway, access and upstream errors stay distinct and private', async () => {
  const failure = code => () => ({ok: false, error: {code, message: 'private'}});
  assert.deepEqual(await readSample(() => {throw Error('private');}), {error: 'client'});
  assert.deepEqual(await readSample(failure('remote-access/denied')), {error: 'denied'});
  assert.deepEqual(await readSample(failure('gateway/invocation-unavailable')), {error: 'endpoint'});
  assert.deepEqual(await readSample(failure('gateway/internal')), {error: 'connection'});
  assert.deepEqual(await readSample(() => ({ok: true, value: {error: 'unauthorized'}})), {error: 'unauthorized'});
});

test('visible-only two-second refresh, independent cursors, cancellation and cleanup', async () => {
  const life = new AbortController();
  const doc = Object.assign(new EventTarget(), {visibilityState: 'hidden'});
  const timers = new Set(), calls = [], results = [];
  const win = Object.assign(new EventTarget(), {
    setInterval(fn, ms) {assert.equal(ms, 2000); timers.add(fn); return fn;},
    clearInterval(fn) {timers.delete(fn);},
  });
  const pending = Promise.withResolvers();
  function visible(state) {doc.visibilityState = state; doc.dispatchEvent(new Event('visibilitychange'));}
  const origin = 'http://192.168.1.50:18089';
  const dispose = watchHistory({doc, win, model: null, range: 60, origin, lifetime: life.signal,
    request(q, signal) {calls.push({q, signal}); return calls.length === 2 ? pending.promise : {ok: true, value: {...sample(200), origin}};},
    publish(v) {results.push(v);}});
  assert.equal(calls.length, 0);
  visible('visible'); await new Promise(setImmediate);
  assert.equal(timers.size, 1);
  const [tick] = timers;
  const inflight = tick();
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].q, {model: 'm', range: 60, serviceSince: 199.9, modelSince: 200});
  visible('hidden');
  assert.equal(calls[1].signal.aborted, true);
  assert.equal(timers.size, 0);
  pending.resolve({ok: true, value: {...sample(201), origin}});
  await inflight;
  assert.equal(results.length, 1);
  visible('visible'); await new Promise(setImmediate);
  assert.equal(calls[2].q.modelSince, null);
  life.abort(); dispose();
  visible('hidden'); visible('visible');
  assert.equal(calls.length, 3);
  assert.equal(timers.size, 0);
});

test('no RPC or polling while an address is missing or invalid', () => {
  for (const origin of [undefined, null]) {
    const doc = Object.assign(new EventTarget(), {visibilityState: 'visible'});
    const win = Object.assign(new EventTarget(), {setInterval: () => assert.fail('Unexpected polling')});
    const dispose = watchHistory({doc, win, range: 60, model: null, origin, lifetime: new AbortController().signal,
      request: () => assert.fail('Unexpected RPC'), publish: () => assert.fail('Unexpected result')});
    dispose();
  }
});

test('a pending Host update never mixes snapshots from a different or unknown origin', async () => {
  const origin = 'http://192.168.1.50:18089', other = 'http://192.168.1.50:18090';
  for (const [responseOrigin, expected] of [[origin, null], [undefined, 'endpoint'], [other, 'endpoint']]) {
    const doc = Object.assign(new EventTarget(), {visibilityState: 'visible'});
    const win = Object.assign(new EventTarget(), {setInterval: () => 1, clearInterval() {}});
    const result = Promise.withResolvers();
    const dispose = watchHistory({doc, win, model: null, range: 60, origin, lifetime: new AbortController().signal,
      request: () => ({ok: true, value: {...sample(200), origin: responseOrigin}}), publish: result.resolve});
    const reply = await result.promise;
    dispose();
    assert.equal(reply.error, expected);
    assert.equal(!!reply.view, expected === null);
  }
});

test('chart gaps, zero, peak-preserving reduction and nearest time', () => {
  const g = plot([[1, 0], [2, null], [3, 3]], 1, 0, 5, 60);
  assert.equal(g.peak, 3);
  assert.equal(g.mean, 1.5);
  assert.equal(g.line.match(/M/g).length, 2);
  const rows = Array.from({length: 18000}, (_, i) => [i / 5, i === 91 ? 732 : 1]);
  const large = plot(rows, 1, 0, 3600, 360);
  assert.equal(large.peak, 732);
  assert.ok(large.line.includes(String(large.y(732))));
  assert.ok(large.line.length < 22000);
  assert.equal(nearest(rows, 18.21), 91);
  assert.equal(plot([[1, null]], 1, 0, 5, 60).peak, null);
});

test('a single point per bucket needs only a scan and projection', () => {
  let reads = 0;
  const rows = Array.from({length: 300}, (_, i) => ({get 0() { reads++; return i; }, 1: i % 2}));
  const graph = plot(rows, 1, 0, 300, 360);
  assert.equal(graph.mean, .5);
  assert.equal(graph.line.split('L').length, rows.length);
  assert.ok(reads <= 2 * rows.length + 1, `${reads} timestamp reads`);
});

test('flat live traces do not redraw hundreds of segments when the sampling phase shifts', () => {
  const frame = delta => plot(Array.from({length: 301}, (_, i) =>
    [i === 0 || i === 300 ? i : i + delta, 0]), 1, 0, 300, 360);
  const a = frame(.1), b = frame(.2);
  assert.ok(a.line === b.line && a.area === b.area);
  assert.equal(a.line, 'M0,100L1000,100');
  const stepped = plot([[0,0],[1,0],[2,0],[3,1],[4,1],[5,1],[11,1]], 1, 0, 11, 360);
  assert.equal(stepped.line, 'M0,100L181.82,100L272.73,0L454.55,0M1000,0h0.1');
});

test('fast range changes keep the current text until a slow request actually needs feedback', () => {
  const initial = panelResult({}, {view: sample(100)}, 300, null);
  assert.equal(panelDisplay(initial, 60, null).showLoading, false);
  assert.equal(panelDisplay(initial, 60, null, true).showLoading, true);
  assert.equal(panelDisplay({}, 60, null).showLoading, true);
  assert.equal(panelDisplay(initial, 300, 'b').showLoading, true);
  assert.equal(panelDisplay(initial, 300, null, true).showLoading, false);
});
