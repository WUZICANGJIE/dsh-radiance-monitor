import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Context} from '@deepseek-ai/cordis';
import {TypertRegistry} from '@deepseek-ai/dsh-typert-registry';
import {TypertGatewayService} from '@deepseek-ai/dsh-api-gateway';
import {PACKAGE, SERVICE} from '../src/contract.js';
import {apply, Config} from '../src/host.js';

const ref = 'RADIANCE_API_KEY';
const origin = 'http://192.168.1.2:8080';
const request = {origin, revision: 4, generation: 0, value: 'new-fixture'};
function fixture(autoSync = false) {
  const ctx = new Context();
  new TypertRegistry(ctx);
  new TypertGatewayService(ctx, {});
  ctx.provide('remoteAccess', {decide: () => ({kind: 'allow'})});
  const target = {ns: PACKAGE + ':radiance', revision: 4, value: {ipAddress: '192.168.1.2', port: 8080}};
  const providers = {};
  const rows = [target, {ns: 'llm-pi-ai', revision: 2, value: {providers}}];
  const settings = {writable: true, describe: () => rows};
  const llm = {listProviders: () => [], listConfigurableProviders: () => []};
  const queue = {runExclusive: task => task()};
  const calls = [];
  let stored;
  const credentials = {
    describe(name) {
      calls.push(['describe', name]);
      return {configured: true, writable: true, source: stored ? 'file' : 'env', masked: 'never-return'};
    },
    set(name, value) { calls.push(['set', name]); stored = value; },
    resolve(name) { calls.push(['resolve', name]); return {value: stored, source: 'file'}; },
  };
  for (const [name, service] of Object.entries({settings, llm, credentials, hmr: queue})) ctx.provide(name, service);
  apply(ctx, Config({...target.value, autoSync}));
  function invoke(method, args, kind = 'owner') {
    const signal = new AbortController().signal;
    return ctx.typertGateway.invoke({namespace: SERVICE, method, args, signal, peer: {principal: {kind}, signal}});
  }
  const status = kind => invoke('keyStatus', {}, kind);
  const save = (input = request, kind) => invoke('saveKey', {input}, kind);
  return {status, save, calls, target, settings, providers, llm, queue, rows, credentials, stored: () => stored};
}

test('only the owner can check or replace the fixed credential, even with a permissive gateway', async () => {
  const f = fixture();
  assert.deepEqual(await f.status('reader'), {error: 'denied'});
  assert.deepEqual(await f.save(request, 'reader'), {error: 'denied'});
  assert.deepEqual(f.calls, []);
  assert.deepEqual(await f.status(), {state: 'keyEnvironment', generation: 0});
  assert.deepEqual(f.calls, [['describe', ref]]);
  assert.deepEqual(await f.save(), {state: 'keySaved', generation: 1});
  assert.equal(f.stored(), request.value);
  assert.deepEqual(f.calls.slice(1), [['describe', ref], ['set', ref], ['resolve', ref]]);
  assert.deepEqual(await f.status(), {state: 'keyStored', generation: 1});
  assert.deepEqual(await f.save(), {error: 'keyConflict'});
  assert.equal(f.calls.filter(([op]) => op === 'set').length, 1);
});

test('malformed, empty and caller-selected references cannot reach the credential service', async () => {
  const f = fixture();
  for (const value of ['', '   ', 'unsafe\r\nvalue', 'a b', '非 ASCII', null]) {
    await assert.rejects(f.save({...request, value}), {code: 'gateway/input-invalid'});
  }
  await assert.rejects(f.save({...request, ref: 'OTHER_KEY'}), {code: 'gateway/input-invalid'});
  assert.deepEqual(f.calls, []);
});

test('recheck the address under the hot-reload lock before any credential operation', async () => {
  const f = fixture();
  assert.deepEqual(await f.save({...request, origin: 'http://10.1.2.3:8080'}), {error: 'keyConflict'});
  f.queue.runExclusive = task => { f.target.revision++; return task(); };
  assert.deepEqual(await f.save(), {error: 'keyConflict'});
  f.settings.writable = false;
  assert.deepEqual(await f.save(), {error: 'keyReadOnly'});
  assert.deepEqual(f.calls, []);
});

test('stale, inherited, shared and independently owned provider targets block key rotation', async () => {
  const route = {apiKeyEnv: ref, baseURL: origin + '/v1'};
  for (const conflict of [
    f => { f.providers.radiance = {...route, baseURL: 'http://192.168.1.9:8080/v1'}; },
    f => { f.providers.radiance = {...route, apiKeyEnv: 'OTHER_KEY'}; },
    f => { f.rows[1].base = {providers: {radiance: route}}; },
    f => { f.providers.other = route; },
    f => { f.rows.push({ns: 'standalone', value: route}); },
    f => { f.llm.listConfigurableProviders = () => [{provider: 'radiance', settingsNs: 'other'}]; },
  ]) {
    const f = fixture();
    f.providers.radiance = route;
    f.llm.listProviders = () => [{id: 'radiance'}];
    f.llm.listConfigurableProviders = () => [{provider: 'radiance', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'radiance']}];
    conflict(f);
    assert.deepEqual(await f.save(), {error: 'keyRouteConflict'});
    assert.deepEqual(f.calls, []);
  }
});

test('rotation cancels the old catalog read and leaves one immediate sync with the new key', async t => {
  const timers = new Map();
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    const handle = {unref() { return this; }};
    timers.set(handle, {fn, ms});
    return handle;
  });
  t.mock.method(globalThis, 'clearTimeout', handle => timers.delete(handle));
  const observed = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    observed.push(options.headers.Authorization === 'Bearer ' + request.value);
    if (observed.length === 1) return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('cancelled')), {once: true});
    });
    return Response.json({data: []});
  });
  const f = fixture(true);
  f.credentials.resolve = () => f.stored() ? {source: 'file', value: f.stored()} : {source: 'env', value: 'old'};
  function tick() {
    assert.deepEqual([...timers.values()].map(row => row.ms), [0]);
    const [handle, row] = timers.entries().next().value;
    timers.delete(handle);
    return row.fn();
  }
  const pending = tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(observed, [false]);
  assert.equal((await f.save()).state, 'keySaved');
  await tick();
  await pending;
  assert.deepEqual(observed, [false, true]);
  assert.deepEqual([...timers.values()].map(row => row.ms), [30000]);
});

test('reject unknown sources, suppress provider exceptions and confirm effective readback', async () => {
  for (const info of [{writable: false}, {configured: true, source: 'vault', writable: true}]) {
    const f = fixture();
    f.credentials.describe = () => info;
    assert.deepEqual(await f.save(), {error: 'keyReadOnly'});
    assert.equal(f.stored(), undefined);
  }
  for (const op of ['describe', 'set', 'resolve']) {
    const f = fixture();
    f.credentials[op] = () => { throw new Error('sensitive fixture'); };
    assert.deepEqual(await f.save(), {error: 'keyUnconfirmed'});
  }
  const f = fixture();
  f.credentials.resolve = () => ({source: 'env', value: request.value});
  assert.deepEqual(await f.save(), {error: 'keyUnconfirmed'});
  f.credentials.resolve = () => ({source: 'file', value: 'previous'});
  assert.deepEqual(await f.save({...request, generation: 1}), {error: 'keyUnconfirmed'});
});
