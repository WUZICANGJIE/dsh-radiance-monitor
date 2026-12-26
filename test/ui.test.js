import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {PACKAGE, descriptor, monitorOrigin, parseAddress} from '../src/contract.js';
import english from '../src/english.json' with {type: 'json'};
import * as graphs from '../src/plot.js';

// DSH supplies React at runtime. Exercise the actual settings component and its
// handlers without a browser, an installed plugin or a live settings service.
const Switch = Symbol('DSH Switch');
function settings(source, save) {
  const state = [];
  let cursor, Settings;
  const React = {
    createElement: (tag, props, ...children) => ({tag, ...props, children}),
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = initial;
      return [state[i], value => { state[i] = value; }];
    },
    useRef: initial => React.useState({current: initial})[0],
    useId: () => `id-${cursor++}`,
  };
  const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
  const createPlugin = runInNewContext(client + '\ncreatePlugin', {
    PACKAGE, descriptor, monitorOrigin, parseAddress, mountMonitor() {},
    registerSettings(ctx, pkg, panel, component) { Settings = component; },
  });
  createPlugin(React, '', english, Switch).apply({effect() {}});
  return () => {
    cursor = 0;
    const form = Settings({view: 'page', useRadianceConfig: select => select(source),
      useRemoteAccess: () => true, save, t: key => english[key]});
    const nodes = [];
    function visit(node) {
      nodes.push(node);
      node?.children?.forEach(visit);
    }
    visit(form);
    const inputs = nodes.filter(n => n?.tag === 'input');
    const toggles = nodes.filter(n => n?.tag === Switch);
    assert.equal(toggles.length, 1, 'use the host Switch');
    assert.deepEqual(inputs.map(n => n.type), ['text', 'text']);
    return {nodes, ip: inputs[0], port: inputs[1], toggle: toggles[0], button: nodes.find(n => n?.type === 'submit'),
      submit: () => form.onSubmit({preventDefault() {}})};
  };
}

test('legacy settings default off and a switch-only edit uses the existing Save action', async () => {
  const source = {status: 'ready', writable: true, revision: 7, value: {ipAddress: '10.1.2.3', port: 8081}};
  const writes = [];
  const render = settings(source, async (revision, value) => {
    writes.push({revision, ...value});
    source.value = value;
    return 'saved';
  });
  const {nodes, toggle, button} = render();
  assert.equal(toggle.label, english.autoSync);
  assert.ok(toggle.describedBy && nodes.some(n => n?.id === toggle.describedBy && n.children.includes(english.autoSyncHint)));
  assert.ok(nodes.includes('Auto Sync Models'));
  assert.ok(nodes.includes(english.autoSyncHint));
  assert.match(english.autoSyncHint, /replace.*DSH.*radiance.*(delet|remov)/i);
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, false);
  assert.equal(button.disabled, true);
  toggle.onChange(true);
  assert.equal(writes.length, 0);
  assert.equal(render().button.disabled, false);
  const saving = render().submit();
  assert.equal(render().toggle.disabled, true);
  await saving;
  assert.deepEqual(writes, [{revision: 7, ipAddress: '10.1.2.3', port: 8081, autoSync: true}]);
  assert.equal(render().toggle.checked, true);
  assert.equal(render().button.disabled, true);
});

test('sync requires a valid private address, a valid port and write access', async () => {
  const source = {status: 'ready', writable: true, revision: 1, value: {ipAddress: '', port: 18089, autoSync: false}};
  const writes = [];
  const render = settings(source, async (revision, value) => { writes.push({revision, ...value}); return 'saved'; });
  assert.equal(render().toggle.disabled, true);
  render().ip.onChange({target: {value: '127.0.0.1'}});
  assert.equal(render().toggle.disabled, true);
  render().ip.onChange({target: {value: ' 192.168.1.2 '}});
  assert.equal(render().toggle.disabled, false);
  render().toggle.onChange(true);
  render().port.onChange({target: {value: '0'}});
  assert.equal(render().toggle.disabled, true);
  await render().submit();
  assert.equal(writes.length, 0);
  render().port.onChange({target: {value: '8080'}});
  source.writable = false;
  assert.equal(render().toggle.disabled, true);
  await render().submit();
  assert.equal(writes.length, 0);
  source.writable = true;
  await render().submit();
  assert.deepEqual(writes, [{revision: 1, ipAddress: '192.168.1.2', port: 8080, autoSync: true}]);
});

function renderMonitor(view, components) {
  const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
  let Monitor;
  const createPlugin = runInNewContext(client + '\ncreatePlugin', {
    ...graphs, PACKAGE, descriptor, monitorOrigin, RANGES: [300], registerSettings() {},
    mountMonitor(ctx, pkg, desc, mount) { mount({locale: {bind: () => key => english[key]}}); },
    registerPanel(ctx, panel, t, icon, components) { Monitor = components(ctx, t); },
    panelDisplay: () => ({view, displayedRange: 300}),
  });
  const React = {
    useState: value => [value, () => {}], useEffect() {}, useMemo: make => make(),
    createElement(tag, props, ...children) {
      if (typeof tag === 'function' && components.includes(tag.name)) return tag({...props, children});
      return {tag, ...props, children};
    },
  };
  createPlugin(React, '', english, Switch).apply({effect() {}});
  return Monitor({usePanelInfo: () => true, useMonitorIp: () => '192.168.1.1', useMonitorPort: () => 8080});
}

test('model sparklines share one history scan but keep independent scales and gaps', () => {
  const rows = [[0, 0, 0, 1, 3, 10, .1, null, 1], [1, 0, 0, null, 4, 5, .2, .6, 2], [2, 0, 0, 2, 4, 15, .8, .9, 0]];
  let scans = 0;
  const tracked = new Proxy(rows, {get(target, key) {
    if (key === '0') scans++;
    return target[key];
  }});
  const view = {id: 'test', start: 0, end: 300, service: {}, model: {draft: [], rows: tracked, kv_bytes_total: 20}};
  const tree = renderMonitor(view, ['Dashboard', 'Workload', 'Speculation', 'Card', 'Stat', 'Meter', 'Spark']);
  const paths = [];
  function visit(node) {
    if (node?.className === 'rd-spark') paths.push(node.children[0].d);
    node?.children?.flat().forEach(visit);
  }
  visit(tree);
  assert.deepEqual(paths, [0, 0, 20, 1, 1, 0].map((max, i) => graphs.plot(rows, i + 3, 0, 300, 60, max).line));
  assert.equal(scans, 1);
});

test('draft positions keep the header outside the focusable overflow body and retain every row', () => {
  const view = {id: 'test', service: {}, model: {draft: [], rows: []}};
  function find(node, tag) {
    if (node?.tag === tag) return node;
    for (const child of node?.children?.flat() ?? []) {
      const match = find(child, tag);
      if (match) return match;
    }
  }
  for (const n of [0, 1, 6, 7, 15]) {
    view.model.draft = Array.from({length: n}, () => ({accepted: 1, reached: 2, rate: 0.5}));
    const table = find(renderMonitor(view, ['Dashboard', 'Speculation', 'Card']), 'table');
    assert.equal(Boolean(table), n > 0);
    if (!n) continue;
    const [head, body] = table.children;
    assert.equal(head.tag, 'thead');
    assert.equal(body.tag, 'tbody');
    assert.equal(body.children.length, n);
    assert.equal(body.tabIndex, n > 6 ? 0 : undefined, `keyboard scroll for ${n} positions`);
  }
});
