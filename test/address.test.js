import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempDisposableSync, realpathSync, mkdirSync, writeFileSync, copyFileSync, symlinkSync} from 'node:fs';
import {Context} from '@deepseek-ai/cordis';
import {Loader} from '@deepseek-ai/cordis-plugin-loader';
import {mountRootInclude, readProfilePatches, composeEntries} from '@deepseek-ai/dsh-app-boot';
import {ConfigEditor} from '@deepseek-ai/dsh-config-editor';
import {SettingsForms} from '@deepseek-ai/dsh-settings';
import {TypertRegistry} from '@deepseek-ai/dsh-typert-registry';
import {TypertGatewayService} from '@deepseek-ai/dsh-api-gateway';
import {PACKAGE, SERVICE, parseAddress, monitorOrigin} from '../dist/contract.js';
import {saveAddress} from '../src/lifecycle.js';
import {Config} from '../dist/host.js';

test('subagent limit is opt-in, zero disables, only nonnegative safe integers are allowed', () => {
  const defaults = Config({});
  assert.equal(defaults.limitSubagents?.get(), false);
  assert.equal(defaults.subagentLimit.get(), 1);
  for (const subagentLimit of [0, 1, 9, Number.MAX_SAFE_INTEGER]) {
    assert.equal(Config({subagentLimit}).subagentLimit.get(), subagentLimit);
  }
  for (const subagentLimit of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => Config({subagentLimit}));
});

test('shared address restrictions: canonical RFC 1918, decimal port and no URL syntax', () => {
  const defaults = Config({});
  assert.equal(defaults.ipAddress.get(), '');
  assert.equal(defaults.port.get(), 18089);
  assert.equal(defaults.autoSync.get(), false);
  assert.equal(Config({ipAddress: ''}).ipAddress.get(), '');
  assert.equal(monitorOrigin(defaults.ipAddress.get(), defaults.port.get()), null);
  assert.equal(parseAddress('', '18089').error, 'invalidIp');
  for (const ipAddress of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.0.9']) {
    for (const port of [1, 18089, 65535]) {
      assert.deepEqual(parseAddress(' ' + ipAddress, String(port)), {ipAddress, port});
      assert.equal(Config({ipAddress, port}).port.get(), port);
      assert.equal(monitorOrigin(ipAddress, port), `http://${ipAddress}:${port}`);
    }
  }
  for (const ipAddress of ['8.8.8.8','169.254.169.254','127.0.0.1','172.15.0.1','172.32.0.1','192.169.0.1',
    '10.0.256.0','10.0.000.1','10.1','0xa.1.1.1','::1','localhost','10.1.1.1:8080','10.1.1.1@localhost',
    'http://10.0.0.1','10.0.0.1/path','10.0.0.1?x']) {
    assert.equal(parseAddress(ipAddress, '8080').error, 'invalidIp');
    assert.equal(monitorOrigin(ipAddress, 8080), null);
    assert.throws(() => Config({ipAddress}));
  }
  for (const port of [0, -1, 65536, .5, 1.1]) {
    assert.equal(monitorOrigin('10.0.0.1', port), null);
    assert.throws(() => Config({port}));
  }
  for (const p of ['', '0', '0001', '65536', '0x50', '-1', '1e2', '3.5', '42/']) {
    assert.equal(parseAddress('10.0.0.1', p).error, 'invalidPort');
  }
});

test('saving requires write access, revision match and confirmed effective values', async () => {
  const source = {revision: 4, writable: false, status: 'ready', value: {ipAddress: '', port: 18089}};
  const draft = parseAddress('192.168.1.20', '8081');
  let writes = 0;
  const form = {getSnapshot: () => source, mutate: async () => { writes++; return true; }};
  assert.equal(await saveAddress(form, 4, draft), 'notSaved');
  source.writable = true;
  assert.equal(await saveAddress(form, 3, draft), 'addressConflict');
  assert.equal(writes, 0);
  assert.equal(await saveAddress(form, 4, draft), 'notSaved');
  form.mutate = async () => {throw Error('offline');};
  assert.equal(await saveAddress(form, 4, draft), 'notSaved');
  form.mutate = async () => false;
  assert.equal(await saveAddress(form, 4, draft), 'notSaved');
});

test('auto sync and address share one revision, including when only the switch changes', async () => {
  const address = parseAddress('192.168.1.20', '8081');
  const source = {revision: 4, writable: true, status: 'ready', value: address};
  const writes = [];
  const form = {getSnapshot: () => source, async mutate(ops, revision) {
    writes.push({ops, revision});
    source.value = Object.fromEntries(ops.map(op => [op.path[0], op.value]));
    source.revision++;
    return true;
  }};
  for (const autoSync of [true, false]) {
    const revision = source.revision;
    assert.equal(await saveAddress(form, revision, {...address, autoSync}), 'saved');
    assert.deepEqual(writes.splice(0), [{revision, ops: [
      {op: 'set', path: ['ipAddress'], value: address.ipAddress},
      {op: 'set', path: ['port'], value: address.port},
      {op: 'set', path: ['autoSync'], value: autoSync},
    ]}]);
  }
});

test('saving verifies the effective switch value and detects a competing revision', async () => {
  const address = parseAddress('192.168.1.20', '8081');
  const source = {revision: 4, writable: true, status: 'ready', value: address};
  const draft = {...address, autoSync: true};
  const form = {getSnapshot: () => source, mutate: async () => true};
  assert.equal(await saveAddress(form, 4, draft), 'notSaved');
  form.mutate = async () => { source.revision++; source.value = {...address, autoSync: false}; return true; };
  assert.equal(await saveAddress(form, 4, draft), 'addressConflict');
});

test('saving cannot opt in without an address or with a non-boolean flag', async () => {
  let writes = 0;
  const form = {getSnapshot: () => ({revision: 4, writable: true, status: 'ready'}),
    mutate: async () => { writes++; return true; }};
  for (const ipAddress of ['', '   ', undefined]) {
    assert.equal(await saveAddress(form, 4, {ipAddress, port: 8081, autoSync: true}), 'notSaved');
  }
  assert.equal(await saveAddress(form, 4, {ipAddress: '10.0.0.1', port: 8081, autoSync: 'false'}), 'notSaved');
  assert.equal(writes, 0);
});

test('limit changes never report success on a mismatched readback or submit invalid data', async () => {
  const source = {revision: 1, writable: true, status: 'ready', value: {limitSubagents: true, subagentLimit: 1}};
  let writes = 0;
  const form = {getSnapshot: () => source, mutate: async () => { ++writes; return true; }};
  for (const subagentLimit of [undefined, 0.5, -2, '0', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(await saveAddress(form, 1, {limitSubagents: true, subagentLimit}), 'notSaved');
  }
  assert.equal(writes, 0);
  assert.equal(await saveAddress(form, 1, {limitSubagents: true, subagentLimit: 0}), 'notSaved');
  assert.equal(writes, 1);
});

test('native Config Editor round-trip in an isolated profile, no remount or live network', async t => {
  const anchor = fileURLToPath(new URL('../package.json', import.meta.url));
  const root = realpathSync(tmpdir());
  const temp = mkdtempDisposableSync(join(root, 'radiance-test-'));
  const home = temp.path, dir = join(home, 'profiles', 'test');
  const dest = join(dir, 'node_modules', PACKAGE);
  const ns = PACKAGE + ':radiance';
  const ctx = new Context();
  try {
    mkdirSync(join(dest, 'dist'), {recursive: true});
    // Let the profile copy resolve its runtime dependency from this project's npm ci.
    const scope = join(dir, 'node_modules', '@deepseek-ai');
    mkdirSync(scope);
    symlinkSync(join(dirname(anchor), 'node_modules', '@deepseek-ai', 'schemastery'), join(scope, 'schemastery'), 'junction');
    for (const f of ['package.json', 'cordis.patch.yml', 'dist/host.js', 'dist/contract.js', 'dist/catalog.js', 'dist/sync.js', 'dist/subagents.js']) {
      copyFileSync(f, join(dest, f));
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify({private: true, dsh: {profile: {bundles: [PACKAGE]}}}));
    const profile = {dir, home, cwd: dir, name: 'test', installAnchor: anchor, overlayPaths: [], startedBundles: [PACKAGE],
      patchPath: join(dir, 'cordis.patch.yml')};
    ctx.provide('profileContext', profile);
    ctx.provide('credentials', {resolve: () => ({value: 'fixture'})});
    ctx.provide('remoteAccess', {decide: () => ({kind: 'allow'})});
    await ctx.plugin(Loader);
    new TypertRegistry(ctx);
    new TypertGatewayService(ctx, {});
    new ConfigEditor(ctx);
    const calls = [];
    t.mock.method(globalThis, 'fetch', url => {calls.push(url.href);return Response.json({live: {models: []}});});
    const patches = () => readProfilePatches('dsh', profile);
    writeFileSync(join(dir, 'cordis.yml'), '[]\n');
    await mountRootInclude(ctx, join(dir, 'cordis.yml'), patches());
    await ctx.loader.await();
    const settings = new SettingsForms(ctx);
    const read = () => settings.describe().find(row => row.ns === ns);
    const entry = ctx.configEditor.entries().find(e => e.options.id === ns);
    assert.ok(entry?.fiber, JSON.stringify({patches: patches(), internal: !!ctx.loader.internal,
      states: [...ctx.loader.entries()].map(e => [e.id, e.fiber?.state, e.fiber?.error?.message, e.error?.message])}));
    const initialUid = entry.fiber.uid;
    const defaults = {limitSubagents: false, subagentLimit: 1};
    assert.deepEqual(read().value, {ipAddress: '', port: 18089, autoSync: false, ...defaults});
    const form = {getSnapshot: () => ({...read(), status: 'ready', writable: true}),
      async mutate(ops, revision) {await settings.mutate(ns, ops, revision);return true;}};
    const policy = {limitSubagents: true, subagentLimit: 0};
    assert.equal(await saveAddress(form, read().revision, policy), 'saved');
    assert.deepEqual(read().value, {ipAddress: '', port: 18089, autoSync: false, ...policy});
    assert.deepEqual(composeEntries([patches()]).find(row => row.id === ns).config, policy);
    await assert.rejects(settings.mutate(ns, [{op: 'set', path: ['subagentLimit'], value: -1}], read().revision));
    const next = {...parseAddress('192.168.8.23', '8345'), autoSync: false, ...policy, subagentLimit: 3};
    assert.equal(await saveAddress(form, read().revision, next), 'saved');
    assert.deepEqual(read().value, next);
    assert.deepEqual(composeEntries([patches()]).find(row => row.id === ns).config, next);
    assert.equal(entry.fiber.uid, initialUid);
    await assert.rejects(settings.mutate(ns, [{op: 'set', path: ['ipAddress'], value: '127.0.0.1'}], read().revision));
    assert.deepEqual(read().value, next);
    assert.deepEqual(calls, []);
    const signal = AbortSignal.timeout(2000);
    const result = await ctx.typertGateway.invoke({namespace: SERVICE, method: 'history', signal,
      args: {query: {model: null, range: 60, serviceSince: null, modelSince: null}}, peer: {principal: {kind: 'owner'}, signal}});
    assert.equal(result.origin, 'http://192.168.8.23:8345');
    assert.equal(calls.length, 1);
    assert.match(calls[0], /^http:\/\/192\.168\.8\.23:8345\/history\?since=/);
    for (const autoSync of [true, false]) {
      const edited = {...next, autoSync};
      assert.equal(await saveAddress(form, read().revision, edited), 'saved');
      assert.deepEqual(read().value, edited);
      assert.deepEqual(composeEntries([patches()]).find(row => row.id === ns).config, edited);
      assert.equal(entry.fiber.uid, initialUid);
    }
  } finally {
    try { await ctx.loader?.store.include?.fiber?.dispose(); } finally {
      assert.equal(realpathSync(home), home);
      assert.equal(dirname(home), root);
      assert.ok(home.startsWith(join(root, 'radiance-test-')));
      temp.remove();
    }
  }
});
