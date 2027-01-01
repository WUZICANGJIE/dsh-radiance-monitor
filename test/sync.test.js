import {test} from 'node:test';
import {AsyncLocalStorage, AsyncResource} from 'node:async_hooks';
import assert from 'node:assert/strict';
import {PACKAGE} from '../src/contract.js';
import {syncOnce, watchModels} from '../src/sync.js';

const base = 'http://192.168.1.10';
const entry = {options: {id: 'llm-pi-ai'}};
const models = [{id: 'tiny', input: ['text'], contextWindow: 65536, maxTokens: 16384}];
const oldRoute = {apiKeyEnv: 'RADIANCE_API_KEY', baseURL: base + '/v1', models: [{id: 'old'}]};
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

for (const mode of ['install', 'upgrade']) {
  test(`hot ${mode} writes models outside the transaction that first imported the plugin`, async t => {
    const catalogs = [models, [{...models[0], id: 'next'}]];
    let reads = 0;
    const watch = await hotWatcher(t, async () => catalogs[reads++], mode);
    watch.changed();
    if (mode === 'install') watch.hmr.run('save', () => watch.set(base));
    await watch.tick(0);
    await watch.tick(30000);
    watch.dispose();
    assert.deepEqual(watch.seen, [undefined, undefined]);
    assert.deepEqual(watch.writes.map(row => row.providers.radiance.models), catalogs);
    assert.deepEqual(watch.notices, []);
  });
}

test('first enable after disabled startup matches the full Loader entry ID', async t => {
  const watch = await hotWatcher(t, async () => models, 'enable');
  watch.changed(`include:${PACKAGE}:radiance`, 'plugin');
  await watch.tick(0);
  watch.dispose();
  assert.deepEqual(watch.seen, [undefined]);
  assert.deepEqual(watch.writes.map(row => row.providers.radiance.models), [models]);
});

for (const mode of ['cold', 'hot']) {
  test(`${mode} module reactivation by the file watcher needs no manager event`, async t => {
    const hmr = new AsyncLocalStorage();
    const profile = {};
    const {watchModels} = await hmr.run(mode === 'hot' ? 'install' : undefined,
      () => import(`../src/sync.js?reactivate-${mode}`));
    const activate = () => watcher(t, async () => models, watchModels, oldRoute, profile);
    const first = hmr.run(mode === 'hot' ? 'install' : undefined, activate);
    if (mode === 'hot') first.changed();
    first.dispose();
    const next = hmr.run('file reload', activate);
    rejectNested(next, hmr);
    await next.tick(0);
    next.dispose();
    assert.deepEqual(next.writes.map(row => row.providers.radiance.models), [models]);
    assert.deepEqual(next.notices, []);
  });
}

function rejectNested(watch, hmr) {
  const seen = [];
  const {edit} = watch.editor;
  watch.editor.edit = (...args) => {
    seen.push(hmr.getStore());
    if (hmr.getStore()) throw new Error('HMR transactions cannot be nested');
    return edit(...args);
  };
  return seen;
}

test('reactivation scopes do not leak between profiles using the same module', async t => {
  const host = new AsyncLocalStorage();
  const {watchModels} = await host.run('first', () => import('../src/sync.js?profiles'));
  const seen = [];
  const activate = profile => watcher(t, async () => {
    seen.push(host.getStore());
    return models;
  }, watchModels, oldRoute, profile);
  const profile = {};
  const first = host.run('first', () => activate(profile));
  first.dispose();
  const second = host.run('second', () => activate({}));
  await second.tick(0);
  second.dispose();
  const again = host.run('reload', () => activate(profile));
  await again.tick(0);
  again.dispose();
  assert.deepEqual(seen, ['second', 'first']);
});

async function hotWatcher(t, load, mode = 'upgrade') {
  const hmr = new AsyncLocalStorage();
  const watch = await hmr.run(mode, async () => {
    // Bypass the cold ESM cache: DSH imports and activates inside runExclusive.
    const {watchModels} = await import(`../src/sync.js?${encodeURIComponent(t.name)}`);
    return watcher(t, load, watchModels, mode === 'install' ? undefined : oldRoute);
  });
  return {...watch, hmr, seen: rejectNested(watch, hmr)};
}

test('late manager completion during a read publishes the result without fetching twice', async t => {
  let reads = 0;
  const {promise, resolve} = Promise.withResolvers();
  const watch = await hotWatcher(t, () => {reads++; return promise;});
  const pending = watch.tick(0);
  watch.changed();
  resolve(models);
  await pending;
  assert.deepEqual(watch.seen, [undefined]);
  assert.deepEqual(watch.writes.map(row => row.providers.radiance.models), [models]);
  assert.equal(reads, 1);
  assert.deepEqual([...watch.timers.values()].map(row => row.delay), [30000]);
  watch.dispose();
});

test('late completion rescues a rejected hot write immediately, not on unrelated installs', async t => {
  const watch = await hotWatcher(t, async () => models);
  await watch.tick(0);
  assert.deepEqual(watch.seen, ['upgrade']);
  assert.equal(watch.writes.length, 0);
  watch.changed('another-plugin');
  assert.deepEqual([...watch.timers.values()].map(row => row.delay), [30000]);
  watch.changed();
  await watch.tick(0);
  assert.deepEqual(watch.seen, ['upgrade', undefined]);
  assert.deepEqual(watch.writes.map(row => row.providers.radiance.models), [models]);
  assert.deepEqual([...watch.timers.values()].map(row => row.delay), [30000]);
  watch.dispose();
});

test('late completion between editor rejection and catch leaves one immediate retry', async t => {
  const watch = await hotWatcher(t, async () => models);
  const {edit} = watch.editor;
  watch.editor.edit = async (...args) => {
    try { return await edit(...args); }
    finally { watch.hmr.exit(() => watch.changed()); }
  };
  await watch.tick(0);
  await watch.tick(0);
  assert.deepEqual(watch.seen, ['upgrade', undefined]);
  assert.equal(watch.writes.length, 1);
  watch.dispose();
});

test('late completion never retries a failed read', async t => {
  const offline = await hotWatcher(t, async () => {throw new Error('offline');});
  await offline.tick(0);
  offline.changed();
  assert.deepEqual([...offline.timers.values()].map(row => row.delay), [30000]);
  offline.dispose();
});

test('late completion never replays an admitted write after an uncertain result', async t => {
  const watch = watcher(t, async () => models, watchModels, oldRoute);
  const {edit} = watch.editor;
  watch.editor.edit = async (...args) => {
    await edit(...args);
    throw new Error('readback failed');
  };
  await watch.tick(0);
  watch.changed();
  assert.equal(watch.writes.length, 1);
  assert.deepEqual([...watch.timers.values()].map(row => row.delay), [30000]);
  watch.dispose();
});

test('late completion cannot publish after disable', async t => {
  const watch = await hotWatcher(t, async () => models);
  await watch.tick(0);
  watch.set(null);
  watch.changed();
  assert.equal(watch.timers.size, 0);
  assert.equal(watch.writes.length, 0);
  watch.dispose();
});

function watcher(t, load, start = watchModels, previous, profileContext = {}) {
  const f = fixture(previous);
  const notices = [], events = [], writes = f.calls;
  let origin = previous ? base : null, change, dispose, operation;
  const ctx = {
    emit(...args) {events.push(args);},
    fiber: {entry: {id: `include:${PACKAGE}:radiance`}},
    on(event, cb) {
      if (event === 'plugin-manager/operation') {
        operation = cb;
        return () => {operation = undefined;};
      }
      assert.equal(event, 'loader/volatile-update');change = cb;
    },
    effect(cb) {dispose = cb();},
    get(name) {return {settings:f.settings, configEditor:f.editor, profileContext}[name];},
    logger:{warn(message){notices.push(message);}},
  };
  const timers = new Map();
  t.mock.method(globalThis, 'setTimeout', (cb, delay) => {
    const handle = {unref(){return this;}};
    timers.set(handle, {cb: AsyncResource.bind(cb), delay});return handle;
  });
  t.mock.method(globalThis, 'clearTimeout', h => timers.delete(h));
  start(ctx, () => origin, load);
  const tick = async delay => {
    assert.equal(timers.size, 1);
    const [handle, timer] = timers.entries().next().value;
    assert.equal(timer.delay, delay);
    timers.delete(handle);
    await timer.cb();
  };
  return {tick, timers, notices, events, writes, dispose, editor: f.editor,
    changed(target = PACKAGE, reason = 'install') {
      operation?.({reason, target, phase: 'settled', application: 'applied', stage: 'enable'});
    },
    update: paths => change(paths),
    set(value) {origin = value;change();}};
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

test('editing only the subagent policy does not restart model sync', async t => {
  const watch = watcher(t, async () => models);
  watch.set(base);
  await watch.tick(0);
  watch.update([['limitSubagents'], ['subagentLimit']]);
  await watch.tick(30000);
  watch.update([['autoSync'], ['subagentLimit']]);
  await watch.tick(0);
  watch.dispose();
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
