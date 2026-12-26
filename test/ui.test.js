import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {PACKAGE, descriptor, monitorOrigin, parseAddress} from '../src/contract.js';
import english from '../src/english.json' with {type: 'json'};

// DSH supplies React at runtime. Exercise the actual settings component and its
// handlers without a browser, an installed plugin or a live settings service.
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
  createPlugin(React, '', english).apply({effect() {}});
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
    assert.deepEqual(inputs.map(n => n.type), ['text', 'text', 'checkbox']);
    return {nodes, ip: inputs[0], port: inputs[1], toggle: inputs[2], button: nodes.find(n => n?.type === 'submit'),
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
  assert.equal(toggle.role, 'switch');
  assert.ok(nodes.includes('Auto Sync Models'));
  assert.ok(nodes.includes(english.autoSyncHint));
  assert.match(english.autoSyncHint, /replace.*DSH.*radiance.*(delet|remov)/i);
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, false);
  assert.equal(button.disabled, true);
  toggle.onChange({target: {checked: true}});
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
  render().toggle.onChange({target: {checked: true}});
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

test('draft positions keep the header outside the focusable overflow body and retain every row', () => {
  const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
  let Monitor;
  const view = {id: 'test', service: {}, model: {draft: [], rows: []}};
  const createPlugin = runInNewContext(client + '\ncreatePlugin', {
    PACKAGE, descriptor, monitorOrigin, RANGES: [300], registerSettings() {},
    mountMonitor(ctx, pkg, desc, mount) { mount({locale: {bind: () => key => english[key]}}); },
    registerPanel(ctx, panel, t, icon, components) { Monitor = components(ctx, t); },
    panelDisplay: () => ({view, displayedRange: 300}),
  });
  const React = {
    useState: value => [value, () => {}], useEffect() {},
    createElement(tag, props, ...children) {
      if (typeof tag === 'function' && ['Dashboard', 'Speculation', 'Card'].includes(tag.name)) {
        return tag({...props, children});
      }
      return {tag, ...props, children};
    },
  };
  createPlugin(React, '', english).apply({effect() {}});
  function find(node, tag) {
    if (node?.tag === tag) return node;
    for (const child of node?.children?.flat() ?? []) {
      const match = find(child, tag);
      if (match) return match;
    }
  }
  for (const n of [0, 1, 6, 7, 15]) {
    view.model.draft = Array.from({length: n}, () => ({accepted: 1, reached: 2, rate: 0.5}));
    const table = find(Monitor({usePanelInfo: () => true, useMonitorIp: () => '192.168.1.1', useMonitorPort: () => 8080}), 'table');
    assert.equal(Boolean(table), n > 0);
    if (!n) continue;
    const [head, body] = table.children;
    assert.equal(head.tag, 'thead');
    assert.equal(body.tag, 'tbody');
    assert.equal(body.children.length, n);
    assert.equal(body.tabIndex, n > 6 ? 0 : undefined, `keyboard scroll for ${n} positions`);
  }
});
