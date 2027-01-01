import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, stat, readdir} from 'node:fs/promises';
import {SaxesParser} from 'saxes';
import {runInNewContext} from 'node:vm';
import {registerPanel, mountMonitor} from '../src/lifecycle.js';
import {PACKAGE, SERVICE, descriptor} from '../dist/contract.js';

test('public package, standalone lazy Client, safe exported icon and metadata', async () => {
  const read = file => readFile(file, 'utf8');
  const manifest = JSON.parse(await read('package.json'));
  assert.equal(PACKAGE, 'dsh-radiance-monitor');
  assert.equal(SERVICE, 'radianceMonitor');
  assert.equal(manifest.name, PACKAGE);
  assert.ok(!manifest.private);
  assert.equal(manifest.publishConfig.access, 'public');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.deepEqual(JSON.parse(await read(manifest.dsh.bundle.patch)), [{insert: [{id: PACKAGE + ':radiance', name: PACKAGE}]}]);
  const client = await read(manifest.exports['./client']);
  assert.doesNotMatch(client, /RADIANCE_API_KEY|Authorization:|iframe|localStorage|sessionStorage|indexedDB|\bfetch\(/i);
  let seen;
  runInNewContext(client, {window: {__ModuleLoader__: {load(mod) { seen = mod; }}}});
  assert.equal(seen.id, PACKAGE);
  assert.equal(typeof seen.factory, 'function');
  assert.equal(typeof (await import(PACKAGE)).apply, 'function');
  for (const id of ['en', 'zh']) {
    const {meta} = JSON.parse(await read(manifest.exports['./locale/*.json'].replace('*', id)));
    assert.equal(meta.title, id === 'zh' ? 'Radiance 监控面板' : 'Radiance monitor');
    assert.ok(meta.description);
  }
  const xml = await read(manifest.exports['./icon']);
  const parser = new SaxesParser({xmlns: true});
  const tags = [];
  parser.on('opentag', tag => tags.push(tag.name));
  parser.write(xml).close();
  assert.deepEqual(tags, ['svg', 'path']);
  assert.ok((await stat(manifest.exports['./icon'])).size < 262144);
  for (const entry of await readdir('.', {withFileTypes: true})) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    assert.equal(entry.isSymbolicLink(), false);
    if (!entry.isDirectory()) continue;
    for (const item of await readdir(entry.name, {withFileTypes: true, recursive: true})) assert.equal(item.isSymbolicLink(), false);
  }
});

test('the packed backend includes the subagent policy and binds it to the host', async () => {
  const host = await readFile('dist/host.js', 'utf8');
  assert.match(host, /import \{installSubagentLimit\} from '\.\/subagents\.js'/);
  assert.equal(typeof (await import('../dist/subagents.js')).installSubagentLimit, 'function');
});

test('launcher uses target key and teardown never closes a different panel', () => {
  const panel = PACKAGE + ':radiance';
  for (const selected of [panel, 'miniflux-reader', null]) {
    const navigation = [];
    const layout = {panelInfo: {getSnapshot: () => ({activePanelId: selected})}, selectPanel(id) { navigation.push(id); }};
    const entries = new Map();
    const slots = {
      inject(name, create) {
        const installed = create();
        return typeof installed === 'function' ? installed : [...installed].reverse().reduce((prev, fn) => () => { prev(); fn(); }, () => {});
      },
      register(options) {
        entries.set(options.name, options);
        return () => entries.delete(options.name);
      },
    };
    let lifetime;
    const config = {ipAddress: {getSnapshot: () => '192.168.1.77'}, port: {getSnapshot: () => 8080}};
    const release = registerPanel({slots, get: key => key === 'layout' ? layout : null}, panel, () => 'Radiance',
      () => {}, (_ctx, _t, signal) => {lifetime = signal; return () => {};}, config);
    assert.equal(entries.get('main').key, panel);
    const {hooks} = entries.get('main').inject();
    assert.equal(hooks.monitorIp, config.ipAddress);
    assert.equal(hooks.monitorPort, config.port);
    assert.equal(entries.get('sidebar.panellist').id, panel);
    assert.equal(entries.get('sidebar.panellist').order, 26);
    release();
    assert.equal(lifetime.aborted, true);
    assert.equal(entries.size, 0);
    assert.deepEqual(navigation, selected === panel ? [null] : []);
  }
});

test('mountMonitor injects the canonical 0.4 remote namespace key', async () => {
  const injected = [];
  let unmounted = 0, disposed = 0;
  const ctx = {
    remote: {async $mount() { return async () => { unmounted++; }; }},
    inject(deps, ready) {
      injected.push(deps);
      ready(ctx);
      return Object.assign(Promise.resolve(), {async dispose() { disposed++; }});
    },
  };
  const release = await mountMonitor(ctx, PACKAGE, [descriptor], () => {});
  assert.deepEqual(injected, [[`remote:${SERVICE}`]]);
  await release();
  assert.equal(disposed, 1);
  assert.equal(unmounted, 1);
});
