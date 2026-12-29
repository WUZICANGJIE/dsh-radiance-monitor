import {test} from 'node:test';
import {AsyncLocalStorage, AsyncResource} from 'node:async_hooks';
import assert from 'node:assert/strict';
import {syncOnce, watchModels} from '../src/sync.js';

const base = 'http://192.168.1.10';
const entry = {options: {id: 'llm-pi-ai'}};
const models = [{id: 'tiny', input: ['text'], contextWindow: 65536, maxTokens: 16384}];
function fixture(existing, next = models) {
  const calls = [];
  const providers = {untouched: {models: [{id: 'unrelated'}]}};
  if (existing) providers.radiance = existing;
  const doc = {ns: 'llm-pi-ai', value: {providers}, user: {providers}, revision: 14};
  const settings = {describe: () => [doc]};
  const editor = {entries: () => [entry], async edit(target, change) {
    assert.equal(target, entry);
    const next = change(structuredClone(doc.user), doc.base ?? {});
    assert.deepEqual(next.providers.untouched, providers.untouched);
    calls.push(next);
  }};
  const controller = new AbortController();
  return {calls, doc, controller, settings, editor,
    run: (get = async () => next) => syncOnce(settings, base, controller.signal, get, undefined, editor)};
}

test('full mirror replaces even manual rows; only the models field is touched and identical results are a no-op', async () => {
  const existing = {apiKeyEnv: 'RADIANCE_API_KEY', baseURL: base + '/v1', models: [{id: 'old'}], timeoutMs: 42};
  const f = fixture(existing);
  await f.run(async previous => {assert.deepEqual(previous, existing.models); return models;});
  assert.deepEqual(f.calls.map(c => c.providers.radiance), [{...existing, models}]);
  const same = fixture({...existing, models});
  assert.equal(await same.run(), false);
  assert.deepEqual(same.calls, []);
});

test('empty removes the route, including its last model; first nonempty response recreates it', async () => {
  const first = fixture(undefined);
  await first.run();
  const value = first.calls[0].providers.radiance;
  assert.equal(value.apiKeyEnv, 'RADIANCE_API_KEY');
  assert.equal(value.api, 'openai-completions');
  assert.equal(value.baseURL, base + '/v1');
  assert.equal(value.compat.maxTokensField, 'max_tokens');
  assert.deepEqual(value.models, models);
  const last = fixture(value, []);
  await last.run();
  assert.equal(Object.hasOwn(last.calls[0].providers, 'radiance'), false);
  const stillEmpty = fixture(undefined, []);
  await stillEmpty.run();
  assert.deepEqual(stillEmpty.calls, []);
});

test('abort, errors, and a missing settings document never publish a stale result', async () => {
  const f = fixture(undefined);
  await assert.rejects(f.run(async () => {throw new Error('offline');}));
  await assert.rejects(f.run(async () => {f.controller.abort();return models;}));
  await assert.rejects(syncOnce({describe: () => []}, base, new AbortController().signal, assert.fail));
  assert.deepEqual(f.calls, []);
});

test('schema expansion does not rewrite every tick, and changing server never carries headers or cached metadata', async () => {
  const old = {apiKeyEnv:'RADIANCE_API_KEY', baseURL:base + '/v1/', models, headers:{custom:'fixture'}};
  const f = fixture(old);
  f.doc.value = {providers:{radiance:{...old,models:models.map(m=>({...m,compat:{}}))}}};
  await f.run();
  assert.deepEqual(f.calls, []);
  const g = fixture({...old,baseURL:'http://192.168.1.12/v1'});
  await g.run(async previous => {assert.deepEqual(previous, []);return models;});
  assert.equal(g.calls[0].providers.radiance.headers, undefined);
});

test('volatile Save must not propagate the active HMR transaction into any tick', async t => {
  const hmr = new AsyncLocalStorage(), seen = [];
  const watch = watcher(t, async () => {seen.push(hmr.getStore());return models;});
  hmr.run('active', () => watch.set(base));
  await watch.tick(0);
  await watch.tick(30000);
  watch.dispose();
  assert.deepEqual(seen, [undefined, undefined]);
});

test('do not shadow an independent provider or delete an inherited route', async () => {
  const f = fixture(undefined);
  const {settings, editor} = f;
  for (const rows of [[], [{provider:'radiance', settingsNs:'separate', settingsPath:[]}]]) {
    let loads = 0;
    const llm = {listConfigurableProviders: () => rows, listProviders: () => [{id:'radiance'}]};
    await assert.rejects(syncOnce(settings,base,f.controller.signal,async () => {loads++;return models;},llm,editor), /conflicting provider/);
    assert.equal(loads, 0);
  }
  f.doc.base = f.doc.value;
  f.doc.value.providers.radiance = {models};
  let inheritedLoads = 0;
  await assert.rejects(f.run(async () => {inheritedLoads++;return [];}));
  assert.equal(inheritedLoads, 0);
  assert.deepEqual(f.calls, []);
});

test('queued writes recheck cancellation and revision when the editor actually grants its lock', async () => {
  for (const action of ['create', 'replace', 'remove']) {
    for (const invalidate of ['abort', 'revision']) {
      const controller = new AbortController();
      const prior = {apiKeyEnv:'RADIANCE_API_KEY', baseURL:base+'/v1', models:[{id:'prior'}]};
      const raw = {providers: action === 'create' ? {} : {radiance: prior}};
      const entry = {options: {id:'llm-pi-ai'}};
      let revision = 1, writes = 0, entered = false;
      const settings = {describe: () => [{ns:'llm-pi-ai', revision, value:raw}], mutate: () => {writes++;}};
      const editor = {entries: () => [entry], async edit(target, change) {
        assert.equal(target, entry);
        entered = true;
        await Promise.resolve();
        if (invalidate === 'abort') controller.abort(); else revision++;
        change(structuredClone(raw), {});
        writes++;
      }};
      await assert.rejects(syncOnce(settings, base, controller.signal,
        async () => action === 'remove' ? [] : models, undefined, editor));
      assert.equal(entered, true);
      assert.equal(writes, 0);
    }
  }
});

function watcher(t, load) {
  const f = fixture(undefined);
  const notices = [], events = [], writes = f.calls;
  let origin = null, change, dispose;
  const ctx = {
    emit(...args) {events.push(args);},
    on(event, cb) {assert.equal(event, 'loader/volatile-update');change = cb;},
    effect(cb) {dispose = cb();},
    get(name) {return {settings:f.settings, configEditor:f.editor}[name];},
    logger:{warn(message){notices.push(message);}},
  };
  const timers = new Map();
  t.mock.method(globalThis, 'setTimeout', (cb, delay) => {
    const handle = {unref(){return this;}};
    timers.set(handle, {cb: AsyncResource.bind(cb), delay});return handle;
  });
  t.mock.method(globalThis, 'clearTimeout', h => timers.delete(h));
  watchModels(ctx, () => origin, load);
  const tick = async delay => {
    assert.equal(timers.size, 1);
    const [handle, timer] = timers.entries().next().value;
    assert.equal(timer.delay, delay);
    timers.delete(handle);
    await timer.cb();
  };
  return {tick, timers, notices, events, writes, dispose, set(value) {origin = value;change();}};
}

test('no hidden timer while disabled; enable immediately, retry in 30s without leaking details, teardown stops it', async t => {
  let calls = 0;
  const watch = watcher(t, async origin => {
    assert.equal(origin, base);
    if (++calls < 3) throw new Error('private error');
    return models;
  });
  assert.equal(watch.timers.size, 0);
  watch.set(base);
  await watch.tick(0);
  await watch.tick(30000);
  assert.equal(watch.notices.length, 1);
  assert.doesNotMatch(String(watch.notices), /private error/);
  await watch.tick(30000);
  assert.equal(watch.writes.length, 1);
  assert.deepEqual(watch.events, [['llm/models-updated','radiance']]);
  watch.set(null);
  assert.equal(watch.timers.size, 0);
  watch.set(base);
  watch.dispose();
  assert.equal(watch.timers.size, 0);
});

test('change during a read cancels the old response and leaves one new schedule', async t => {
  let release;
  const watch = watcher(t, async (origin, signal) => {
    if (origin === base) {
      await new Promise(resolve => {release = resolve;});
      assert.ok(signal.aborted);
    }
    return models;
  });
  watch.set(base);
  const pending = watch.tick(0);
  assert.equal(watch.timers.size, 0);
  watch.set('http://192.168.1.22');
  release();await pending;
  assert.equal(watch.writes.length, 0);
  assert.equal(watch.notices.length, 0);
  await watch.tick(0);
  assert.equal(watch.writes.length, 1);
  watch.dispose();
  assert.equal(watch.timers.size, 0);
});
