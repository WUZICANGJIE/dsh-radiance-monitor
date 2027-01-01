import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {PACKAGE, RANGES, SERVICE, descriptor, keyDescriptors, monitorOrigin, parseAddress} from '../src/contract.js';
import english from '../src/english.json' with {type: 'json'};
import * as graphs from '../src/plot.js';
import {panelResult, requestRows, watchHistory} from '../src/history.js';

// DSH supplies React at runtime. Exercise the actual settings component and its
// handlers without a browser, an installed plugin or a live settings service.
const Switch = Symbol('DSH Switch');
const ui = {
  Switch, Input: Symbol('Input'), Button: Symbol('Button'), Pill: Symbol('Pill'),
  Menu: Symbol('Menu'), IconCheckOutlineRegular: Symbol('check'),
  Tooltip: Symbol('Tooltip'), StateDot: Symbol('StateDot'), Tag: Symbol('Tag'),
  IconChevronLeftOutlineRegular: Symbol('back'), IconChevronDownOutlineRegular: Symbol('down'),
  IconRightUpOutlineRegular: Symbol('open'), IconWarningOutlineRegular: Symbol('warning'),
};
// Use the dictionaries the built module actually registers. Like DSH, keep
// the bound translator stable when the slot re-renders in another language.
async function locale() {
  let factory, labels, language = 'en';
  const window = {__ModuleLoader__: {load(module) { factory = module.factory; }}};
  runInNewContext(readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8'), {window});
  await factory(() => ({})).apply({
    effect: fn => fn(), inject() {}, remote: {async $mount() {}},
    locale: {register(namespace, dictionaries) {
      assert.equal(namespace, PACKAGE + ':radiance');
      labels = dictionaries;
      assert.deepEqual(Object.keys(labels.zh).sort(), Object.keys(labels.en).sort());
      for (const [key, text] of Object.entries(labels.en)) {
        assert.ok(labels.zh[key].trim(), key);
        assert.deepEqual(labels.zh[key].match(/\{\w+\}/g)?.sort(), text.match(/\{\w+\}/g)?.sort(), key);
      }
    }},
  });
  return {
    select(id) { language = id; },
    t(key, params) {
      const text = labels[language]?.[key] ?? labels.en[key];
      assert.ok(text, `missing label: ${key}`);
      return text.replace(/\{(\w+)\}/g, (_, name) => params[name]);
    },
  };
}

function settings(source, save, t = key => english[key], access = () => true) {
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
    PACKAGE, SERVICE, descriptor, keyDescriptors, monitorOrigin, parseAddress, registerPanel() {},
    mountMonitor(ctx, pkg, desc, mount) { mount({remote: {}, locale: {bind() {}}}); },
    registerSettings(ctx, pkg, panel, component) { Settings = component; },
  });
  createPlugin(React, '', {en: english}, ui).apply({effect() {}});
  return () => {
    cursor = 0;
    const form = Settings({view: 'page', useRadianceConfig: select => select(source),
      useRemoteAccess: access, save, t});
    const nodes = contents(form);
    if (form.role === 'status') return {nodes, form};
    const inputs = nodes.filter(n => n?.tag === ui.Input);
    const toggles = nodes.filter(n => n?.tag === Switch);
    assert.deepEqual(inputs.map(n => n.type), ['text', 'text', 'text'], 'use host Inputs for IP, port and limit');
    assert.equal(toggles.length, 2, 'use native switches');
    return {nodes, form, limit: inputs[2], policy: toggles[1], ip: inputs[0], port: inputs[1], toggle: toggles[0], button: nodes.find(n => n?.type === 'submit'),
      submit: () => nodes.find(n => n?.className === 'rd24-fields').onSubmit({preventDefault() {}})};
  };
}

test('only authorized settings pages expose a separate write-only key form for a saved address', () => {
  const source = {status: 'ready', writable: true, revision: 7, value: {ipAddress: '10.1.2.3', port: 8080}};
  const render = settings(source, () => assert.fail('no address write'));
  const keyForm = () => render().nodes.find(n => n?.tag?.name === 'KeyForm');
  assert.equal(keyForm()?.origin, 'http://10.1.2.3:8080');
  assert.equal(keyForm().revision, 7);
  render().ip.onChange({target: {value: '10.1.2.4'}});
  assert.equal(keyForm().origin, null);
  source.writable = false;
  assert.equal(keyForm(), undefined);
  source.writable = true;
  for (const denied of ['credentials/describe', 'credentials/set', 'radianceMonitor/keyStatus', 'radianceMonitor/saveKey']) {
    for (const decision of [false, undefined, 'unknown']) {
      const blocked = settings(source, () => {}, undefined, action => action !== denied || decision);
      assert.ok(!blocked().nodes.some(n => n?.tag?.name === 'KeyForm'));
    }
  }
});

test('settings follow DSH while preserving a draft, validation, and pending Save feedback', async () => {
  const lang = await locale();
  const source = {status: 'ready', writable: true, revision: 2, value: {ipAddress: '', port: 8080}};
  const render = settings(source, async () => 'saved', lang.t);
  assert.equal(render().toggle.label, 'Auto Sync Models');
  assert.equal(render().button.tag, ui.Button);
  assert.equal(render().ip.inputMode, 'decimal');
  assert.equal(render().port.inputMode, 'numeric');
  render().ip.onChange({target: {value: '127.0.0.1'}});
  await render().submit();
  assert.ok(render().nodes.includes(english.invalidIp));
  assert.equal(render().ip['aria-invalid'], true);
  assert.equal(render().ip['aria-describedby'], render().nodes.find(n => n?.role === 'alert').id);
  assert.equal(render().port['aria-invalid'], false);
  lang.select('zh');
  const {form, ip, nodes, toggle} = render();
  assert.equal(toggle.label, '自动同步模型');
  assert.equal(form.lang, 'zh-CN');
  assert.equal(ip.value, '127.0.0.1');
  for (const label of ['IP 地址', '端口', '保存', '请输入私网 IPv4 地址。']) assert.ok(nodes.includes(label), label);
  assert.match(nodes.find(n => n?.id === toggle.describedBy).children[0], /替换.*radiance.*移除/);
  ip.onChange({target: {value: '10.1.2.3'}});
  render().port.onChange({target: {value: '0'}});
  await render().submit();
  assert.match(render().nodes.find(n => n?.role === 'alert').children[0], /端口.*1.*65535/);
  render().port.onChange({target: {value: '8081'}});
  const saving = render().submit();
  assert.ok(render().nodes.includes('正在保存…'));
  lang.select('en');
  assert.ok(render().nodes.includes('Saving…'));
  await saving;
  lang.select('zh');
  assert.ok(render().nodes.includes('已保存'));
  source.writable = false;
  assert.ok(render().nodes.includes('只读'));
  source.status = 'unavailable';
  assert.match(render().form.children[0], /重启 DSH/);
  lang.select('fr');
  assert.equal(render().form.lang, 'en');
  assert.ok(render().nodes.includes(english.settingsUnavailable));
});

test('Radiance limit works without a server address and validates before saving', async () => {
  const source = {status: 'ready', writable: true, revision: 2, value: {ipAddress: '', port: 18089}};
  const writes = [];
  const render = settings(source, async (revision, value) => {
    writes.push({revision, ...value});
    Object.assign(source.value, value);
    source.revision++;
    return 'saved';
  });
  assert.equal(render().policy.checked, false);
  assert.equal(render().policy.label, 'Custom subagent concurrency limit');
  assert.equal(render().limit.disabled, true);
  assert.equal(render().limit.value, '1');
  const {nodes, limit} = render();
  const note = nodes.find(n => n?.id === limit['aria-describedby']);
  assert.ok(note && nodes.indexOf(note) > nodes.indexOf(limit));
  assert.match(note.children[0], /0.*disable subagents/i);
  const scope = nodes.find(n => n?.id === render().policy.describedBy);
  assert.match(scope.children[0], /Radiance.*depth.*DSH/i);
  assert.doesNotMatch(scope.children[0], /0/);
  render().policy.onChange(true);
  assert.equal(render().limit.disabled, false);
  for (const value of ['', '-1', '1.2', '1e2', '9007199254740992']) {
    render().limit.onChange({target: {value}});
    await render().submit();
    assert.equal(render().limit['aria-invalid'], true);
  }
  assert.equal(writes.length, 0);
  render().limit.onChange({target: {value: '0'}});
  await render().submit();
  assert.deepEqual(writes[0], {revision: 2, limitSubagents: true, subagentLimit: 0});
  render().policy.onChange(false);
  await render().submit();
  assert.deepEqual(writes[1], {revision: 3, limitSubagents: false, subagentLimit: 0});
  source.writable = false;
  assert.equal(render().policy.disabled, true);
});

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
  return monitor({view}, key => english[key], components)();
}

function monitor(display, translate, components, history) {
  const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
  let Monitor;
  const createPlugin = runInNewContext(client + '\ncreatePlugin', {
    SERVICE, panelResult, watchHistory, document: Object.assign(new EventTarget(), {visibilityState: 'visible'}),
    window: Object.assign(new EventTarget(), {setInterval() {}, clearInterval() {}}),
    ...graphs, PACKAGE, SERVICE, descriptor, keyDescriptors, monitorOrigin, RANGES, requestRows, registerSettings() {},
    mountMonitor(ctx, pkg, desc, mount) { mount({remote: {}, locale: {bind: () => translate}}); },
    registerPanel(ctx, panel, t, icon, components) {
      Monitor = components({...ctx, remote: {[SERVICE]: {history}}}, t, new AbortController().signal);
    },
    panelDisplay: () => ({displayedRange: 300, ...display}),
  });
  // Preserve chart memo entries when only the locale (not the data) changes.
  const memo = [], state = [], layout = [];
  let cursor;
  const React = {
    useState(value) {
      const i = cursor++;
      if (!(i in state)) state[i] = value;
      return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
    },
    useRef: current => React.useMemo(() => ({current}), []),
    useLayoutEffect(run, deps) { React.useMemo(() => layout.push(run), deps); },
    useEffect(run, deps) {
      if (history) React.useMemo(run, deps);
    },
    useId: () => `id-${cursor++}`,
    useMemo(make, deps) {
      const i = cursor++;
      if (!memo[i] || deps.some((dep, j) => !Object.is(dep, memo[i].deps[j]))) memo[i] = {deps, value: make()};
      return memo[i].value;
    },
    createElement(tag, props, ...children) {
      if (typeof tag === 'function' && (!components || components.includes(tag.name))) return tag({...props, children});
      return {tag, ...props, children};
    },
  };
  createPlugin(React, '', {en: english}, ui).apply({effect() {}});
  return (ip = '192.168.1.1', attachRefs) => {
    cursor = 0;
    const tree = Monitor({usePanelInfo: () => true, useMonitorIp: () => ip, useMonitorPort: () => 8080});
    attachRefs?.(tree);
    for (const effect of layout.splice(0)) effect();
    return tree;
  };
}

function contents(tree) {
  const nodes = [];
  function visit(node) {
    nodes.push(node);
    if (node?.tag === ui.Menu) visit(node.anchor);
    node?.children?.flat(Infinity).forEach(visit);
  }
  visit(tree);
  return nodes;
}

function picker(render) {
  const menu = contents(render()).find(n => n?.tag === ui.Menu);
  assert.ok(menu?.portal, 'the dashboard uses the DSH portal Menu');
  const trigger = contents(menu.anchor).find(n => n?.tag === ui.Button);
  assert.equal(trigger?.['aria-haspopup'], 'menu');
  assert.equal(trigger.type, 'button');
  assert.equal(trigger['aria-expanded'], menu.open);
  const rows = contents(menu).filter(n => n?.role === 'menuitemradio');
  return {trigger, rows};
}

function openPicker(render) {
  const {trigger} = picker(render);
  if (!trigger['aria-expanded']) trigger.onClick();
  const {rows} = picker(render);
  assert.ok(rows.length > 1);
  return rows;
}

function modelMonitor() {
  const models = ['a', 'b'].map(id => ({id, state: 'resident'}));
  const view = {id: 'a', now: 60, start: 0, end: 60, service: {host: {}, models}, model: {rows: [], draft: []}};
  const requests = [];
  const render = monitor({view}, key => english[key], undefined, query => {
    requests.push(query.model);
    return {ok: false};
  });
  return {view, models, requests, render};
}

test('confirming the automatic model does not start another history request', () => {
  const {requests, render} = modelMonitor();
  const choose = value => openPicker(render).find(row => contents(row).includes(value)).onClick();
  choose('a');
  render();
  assert.deepEqual(requests, [null], 'preserve the automatic selection and polling cursors');
  choose('b');
  render();
  assert.deepEqual(requests, [null, 'b']);
});

test('polls reveal a moved focus without undoing manual scrolling or selecting it', () => {
  const {models, requests, render} = modelMonitor();
  const resident = id => ({id, state: 'resident'});
  models.push(...['c', 'd', 'e', 'f', 'g', 'h'].map(resident));
  const reveals = [];
  let active = 'g';
  function refresh() {
    render(undefined, tree => {
      for (const row of contents(tree).filter(n => n?.role === 'menuitemradio')) {
        row.ref({
          matches: selector => selector === ':focus' && active === row.key,
          scrollIntoView: options => reveals.push([row.key, options.block]),
        });
      }
    });
  }
  openPicker(render)[6].onFocus();
  refresh();
  assert.deepEqual(reveals, [], 'normal navigation already scrolls on focus');
  models.pop();
  models.splice(1, 0, resident('delta'));
  refresh();
  assert.deepEqual(reveals, [['g', 'nearest']], 'same length, focus moved below the fold');
  refresh();
  models[1] = resident('other');
  refresh();
  assert.equal(reveals.length, 1, 'leave manual scrolling alone at the same position');
  models.unshift(models.pop());
  refresh();
  assert.deepEqual(reveals, [['g', 'nearest'], ['g', 'nearest']], 'pure reorder to the top');
  active = null;
  models.push(models.shift());
  refresh();
  assert.equal(reveals.length, 2, 'do not scroll after DOM focus left the row');
  assert.deepEqual(requests, [null]);
});

test('a poll replacing the focused resident closes safely without changing history', () => {
  const {models, requests, render} = modelMonitor();
  let restores = 0;
  picker(render).trigger.ref.current = {focus() { restores++; }};
  const rows = openPicker(render);
  rows[1].onFocus();
  models[1] = {id: 'c', state: 'resident'};
  render();
  assert.equal(picker(render).trigger['aria-expanded'], false);
  assert.equal(restores, 1);
  models[1] = {id: 'd', state: 'resident'};
  render();
  assert.equal(restores, 1, 'a closed picker must not steal focus');
  assert.deepEqual(requests, [null]);
});

test('an explicitly selected resident can be chosen again after a poll has fallen back', () => {
  const {view, models, requests, render} = modelMonitor();
  openPicker(render)[1].onClick();
  view.id = 'b';
  openPicker(render);
  models[1] = {id: 'c', state: 'resident'};
  view.id = 'a';
  render();
  assert.equal(picker(render).trigger['aria-expanded'], false);
  models[1] = {id: 'b', state: 'resident'};
  const rows = openPicker(render);
  assert.deepEqual(rows.map(row => row['aria-checked']), [true, false]);
  assert.deepEqual(requests, [null, 'b']);
  rows[1].onClick();
  render();
  assert.deepEqual(requests, [null, 'b', 'b']);
});

test('arrows move focus, but Tab leaves via the trigger without activating a row', () => {
  const {requests, render} = modelMonitor();
  const moves = [];
  const press = (node, key) => node.onKeyDown({key, nativeEvent: {},
    preventDefault: () => moves.push('prevent'), stopPropagation: () => moves.push('stop')});
  const {trigger} = picker(render);
  trigger.ref.current = {focus: () => moves.push('trigger')};
  assert.equal(typeof trigger.onKeyDown, 'function');
  press(trigger, 'ArrowDown');
  const {rows} = picker(render);
  assert.equal(rows.length, 2);
  rows[1].ref({focus: () => moves.push('b')});
  press(rows[0], 'ArrowDown');
  assert.equal(moves.at(-1), 'b');
  moves.length = 0;
  press(rows[1], 'Tab');
  assert.deepEqual(moves, ['stop', 'trigger'], 'allow native Tab traversal, not DSH settlement');
  assert.equal(picker(render).trigger['aria-expanded'], false);
  assert.deepEqual(requests, [null]);
});

test('only a multi-model menu shows the DSH dropdown chevron', () => {
  const models = [{id: 'a', state: 'resident'}];
  const view = {id: 'a', now: 60, start: 0, end: 60, service: {host: {}, models}, model: {rows: [], draft: []}};
  const render = monitor({view}, key => english[key]);
  const modelRow = () => contents(contents(render()).find(n => n?.className === 'rd-model'));
  const chevrons = () => modelRow().filter(n => n?.tag === ui.IconChevronDownOutlineRegular);
  assert.equal(chevrons().length, 0);
  models.push({id: 'a', state: 'resident'});
  assert.equal(chevrons().length, 0, 'duplicate ids are not distinct choices');
  models.push({id: 'b', state: 'resident'});
  assert.equal(modelRow().filter(n => n?.tag === ui.Menu).length, 1);
  assert.deepEqual(chevrons().map(n => [n.size, n['aria-hidden']]), [[16, true]]);
});

test('the model menu tracks resident choices and selection without relabelling stale readings', () => {
  const models = [{id: 'a', state: 'resident', pinned: true}, {id: 'b', state: 'resident'}, {id: 'c', state: 'cold'}];
  const view = {id: 'a', now: 60, start: 0, end: 60, service: {host: {}, models}, model: {rows: [], draft: []}};
  const display = {view};
  const render = monitor(display, key => english[key]);
  const label = () => picker(render).trigger['aria-label'];
  const options = () => openPicker(render).map(row => {
    assert.equal(row.tag, ui.Button);
    assert.equal(row.type, 'button');
    assert.equal(row.tabIndex, -1);
    assert.equal(row.variant, 'ghost');
    return [contents(row).find(n => typeof n === 'string'), row['aria-checked']];
  });
  assert.equal(label(), `${english.model}: a`);
  assert.deepEqual(options(), [['a', true], ['b', false]]);
  const checks = contents(render()).filter(n => n?.tag === ui.IconCheckOutlineRegular);
  assert.deepEqual(checks.map(n => n.size), [14]);
  models[1] = {id: 'd', state: 'resident'};
  assert.deepEqual(options(), [['a', true], ['d', false]]);
  assert.equal(label(), `${english.model}: a`);
  models.push({id: 'b', state: 'resident'});
  assert.deepEqual(options(), [['a', true], ['d', false], ['b', false]]);
  picker(render).rows[2].onClick();
  display.switching = display.loading = display.showLoading = true;
  assert.equal(label(), `${english.model}: b`);
  const nodes = contents(render());
  assert.ok(nodes.some(n => n?.tag === ui.Tooltip && n.label === 'b' && n.children[0].tag === ui.Button));
  assert.ok(nodes.some(n => n?.className?.includes('rd-pending-model')));
  assert.ok(!nodes.some(n => n?.tag === ui.Tag && n.children.includes(english.pinned)));
});

test('a locale change refreshes the same dashboard, including memoized charts and accessible labels', async () => {
  const lang = await locale();
  const view = {id: 'demo/model', now: 300, start: 0, end: 300,
    service: {uptime: 93780, host: {}, cards: [{card: 0, name: 'GPU-A', temp_c: 55, power_w: 40}],
      models: [{id: 'demo/model', state: 'resident', pinned: true}, {id: 'second', state: 'resident'}]},
    model: {rows: [[299, 25, null]], decode_tps: 25, draft: [{accepted: 1, reached: 2, rate: .5}], requests: [], recent: []}};
  const render = monitor({view}, lang.t);
  const before = contents(render());
  for (const s of ['Decode', 'Avg', 'Now', '−2m30s', 'N/A', 'No current requests']) assert.ok(before.includes(s), s);
  lang.select('zh');
  const tree = render();
  assert.equal(tree.lang, 'zh-CN');
  const nodes = contents(tree);
  for (const s of ['解码', '预填充', '平均', '峰值', '现在', '−2分30秒', '1天 2时 3分', '5 分钟', '1 小时', '暂无数据',
    'GPU 与内存', '请求与缓存', '模型状态', '投机解码', '位置', '接受 / 到达', '完成时间', '状态', '暂无请求',
    '此时间段内没有采样数据', 'demo/model', 'GPU-A', 'tok/s', '°C', 'W']) assert.ok(nodes.includes(s), s);
  const tips = nodes.filter(n => n?.tag === ui.Tooltip);
  assert.ok(tips.some(n => n.label.startsWith('上次更新 ')));
  for (const [label, tag] of [['返回对话', ui.Button], ['打开仪表盘', 'a']]) {
    const control = tips.find(n => n.label === label).children[0];
    assert.equal(control.tag, tag);
    assert.equal(control['aria-label'], label);
  }
  assert.ok(nodes.some(n => n?.tag === ui.StateDot && n.state === 'done'));
  for (const key of ['resident', 'pinned']) assert.ok(nodes.some(n => n?.tag === ui.Tag && n.children.includes(lang.t(key))));
  assert.ok(nodes.some(n => n?.['aria-label'] === '时间范围'));
  assert.ok(nodes.some(n => n?.['aria-label'] === '模型: demo/model'));
  openPicker(render);
  assert.ok(contents(render()).some(n => n?.role === 'group' && n['aria-label'] === '模型'));
  assert.ok(nodes.some(n => n?.role === 'img' && /解码.*25 tok\/s.*方向键/.test(n['aria-label'])));
  assert.ok(nodes.some(n => n?.role === 'region' && n['aria-label'] === '投机解码'));
  for (const s of ['Decode', 'Avg', 'Now', '−2m30s', 'N/A', 'No current requests']) assert.ok(!nodes.includes(s), s);
  lang.select('en');
  assert.ok(contents(render()).includes('−2m30s'));
});

test('translate runtime states, not model names, request IDs or unknown server codes', async () => {
  const lang = await locale();
  const states = ['resident', 'parked', 'cold', 'loading', 'closing', 'waiting', 'failed', 'partial', 'new-code', null];
  const models = states.map((state, i) => ({id: `lab/${i}`, state, pinned: i === 0}));
  const requests = ['waiting', 'queued', 'running', 'decode', 'prefill', null].map((state, i) => ({id: String(i), state}));
  const view = {id: 'lab/0', now: 300, start: 0, end: 300, service: {host: {}, models},
    model: {rows: [], requests, draft: []}};
  const render = monitor({view}, lang.t);
  function cells() {
    return contents(render()).filter(n => n?.tag === 'td').map(cell => cell.children[0]);
  }
  lang.select('zh');
  const translated = cells();
  for (const s of ['常驻', '已停放', '未加载', '加载中', '关闭中', '等待中', '失败', '部分加载', 'new-code', '暂无数据',
    '排队中', '运行中', '解码', '预填充', 'lab/0', '#3']) assert.ok(translated.includes(s), s);
  assert.ok(contents(render()).includes(' · 已固定'));
  lang.select('en');
  const original = cells();
  for (const s of [...states.slice(0, -1), 'queued', 'running', 'prefill', 'decode', 'N/A']) assert.ok(original.includes(s), s);
});

test('range pills keep the displayed series active while another range loads or fails', () => {
  const display = {view: {now: 123, service: {models: [], host: {}}}};
  const render = monitor(display, key => english[key]);
  const pills = () => contents(render()).filter(n => n?.tag === ui.Pill);
  assert.deepEqual(pills().map(n => n.key), RANGES);
  pills()[2].onClick();
  display.loading = display.showLoading = true;
  const pending = pills();
  assert.deepEqual(pending.map(n => n.active), [false, true, false, false]);
  assert.deepEqual(pending.map(n => n['aria-pressed']), pending.map(n => n.active));
  assert.deepEqual(pending.map(n => n['aria-busy']), [false, false, true, false]);
  assert.ok(contents(render()).some(n => n?.tag === 'progress'));
  display.loading = display.showLoading = false;
  display.failure = 'timeout';
  assert.ok(!pills().some(n => n['aria-busy']));
  assert.equal(pills()[1].active, true);
  const stale = contents(render());
  assert.ok(stale.some(n => n?.tag === ui.StateDot && n.state === 'warning'));
  assert.ok(stale.some(n => n?.tag === ui.IconWarningOutlineRegular));
  display.displayedRange = 900;
  display.failure = null;
  assert.equal(pills()[2].active, true);
});

function assertRetryNotice(nodes, message) {
  assert.equal(nodes.filter(n => n === message).length, 1, message);
  const notices = nodes.filter(n => n?.role === 'status');
  assert.equal(notices.length, 1);
  const notice = notices[0];
  assert.equal(notice.tag, 'div');
  const parts = contents(notice);
  assert.ok(parts.includes(message));
  const icons = parts.filter(n => n?.tag === ui.IconWarningOutlineRegular);
  assert.deepEqual(icons.map(n => [n.size, n['aria-hidden']]), [[16, true]]);
  for (const part of parts.filter(n => n?.tag)) {
    assert.ok(['div', 'span', ui.IconWarningOutlineRegular].includes(part.tag));
    assert.ok(!Object.keys(part).some(key => /^(on[A-Z]|tabIndex|aria-expanded)/.test(key)));
  }
}

test('an outage shows one noninteractive warning until the dashboard reconnects', async () => {
  const lang = await locale();
  const display = {failure: 'offline'};
  const render = monitor(display, lang.t);
  lang.select('zh');
  assertRetryNotice(contents(render()), '无法连接到 Radiance。每 2 秒重试一次。');
  lang.select('en');
  assertRetryNotice(contents(render()), 'Cannot reach Radiance. Retrying every 2s.');
  display.failure = null;
  display.view = {now: 300, service: {host: {}, models: []}};
  const recovered = contents(render());
  assert.ok(!recovered.some(n => n?.role === 'status' || n?.tag === ui.IconWarningOutlineRegular));
  assert.ok(recovered.includes(english.live));
});

test('empty, loading and retry states follow DSH, including the last good time range', async () => {
  const lang = await locale();
  const display = {showLoading: true};
  const render = monitor(display, lang.t);
  lang.select('zh');
  assert.ok(contents(render('')).includes('请在「插件 → Radiance 监控面板」中检查地址。'));
  assert.ok(contents(render()).includes('正在连接 Radiance…'));
  display.view = {now: 300, service: {host: {}, models: [], cards: []}};
  display.displayedRange = 60;
  assert.ok(contents(render()).includes('正在加载 5 分钟…'));
  display.showLoading = false;
  display.partial = true;
  display.failure = 'timeout';
  const nodes = contents(render());
  assert.ok(nodes.includes('没有常驻模型'));
  assert.ok(nodes.includes('未上报 GPU 信息'));
  assert.ok(nodes.some(n => n?.['aria-pressed'] && n.children[0] === '1 分钟'));
  assertRetryNotice(nodes, '5 分钟 · 模型历史数据：Radiance 响应超时。每 2 秒重试一次。');
  lang.select('en');
  assertRetryNotice(contents(render()), '5m · Model history: Radiance took too long to respond. Retrying every 2s.');
});

test('model sparklines share one history scan but keep independent scales and gaps', () => {
  const rows = [[0, 0, 0, 1, 3, 10, .1, null, 1], [1, 0, 0, null, 4, 5, .2, .6, 2], [2, 0, 0, 2, 4, 15, .8, .9, 0]];
  let scans = 0;
  const tracked = new Proxy(rows, {get(target, key) {
    if (key === '0') scans++;
    return target[key];
  }});
  const view = {id: 'test', start: 0, end: 300, service: {}, model: {draft: [], rows: tracked, kv_bytes_total: 20}};
  const tree = renderMonitor(view, ['Dashboard', 'Workload', 'Speculation', 'Card', 'Stat', 'Meter', 'Spark']);
  const paths = contents(tree).filter(n => n?.className === 'rd-spark').map(n => n.children[0].d);
  assert.deepEqual(paths, [0, 0, 20, 1, 1, 0].map((max, i) => graphs.plot(rows, i + 3, 0, 300, 60, max).line));
  assert.equal(scans, 1);
});

test('dashboard charts and sparklines share one model history scan', () => {
  const rows = [
    [0, 12, 40, 1, 3, 10, .1, null, 1],
    [1, 24, null, null, 4, 5, .2, .6, 2],
    [2, 18, 90, 2, 4, 15, .8, .9, 0],
  ];
  let scans = 0;
  const tracked = new Proxy(rows, {get(target, key) {
    if (key === '0') scans++;
    return target[key];
  }});
  const view = {id: 'test', start: 0, end: 300, service: {}, model: {draft: [], rows: tracked, kv_bytes_total: 20}};
  const tree = renderMonitor(view, ['Dashboard', 'Chart', 'Workload', 'Speculation', 'Card', 'Stat', 'Meter', 'Spark']);
  const nodes = contents(tree);
  const sparkPaths = nodes.filter(n => n?.className === 'rd-spark').map(n => n.children[0].d);
  const chartLines = nodes.filter(n => n?.tag === 'path' && n.stroke === 'currentColor' && n.strokeWidth === 1.7).map(n => n.d);
  assert.deepEqual(chartLines, [1, 2].map(col => graphs.plot(rows, col, 0, 300, 360).line));
  assert.deepEqual(sparkPaths, [0, 0, 20, 1, 1, 0].map((max, i) => graphs.plot(rows, i + 3, 0, 300, 60, max).line));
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