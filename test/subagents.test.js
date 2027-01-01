import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {Context} from '@deepseek-ai/cordis';
import {installSubagentLimit} from '../src/subagents.js';

const spawn = {name: 'subagent', guidance: {section: 'tool:subagent'}};
const fork = {...spawn, name: 'subagent_fork'};
const message = {name: 'send_message'};

function fixture(limit) {
  const hooks = {};
  const agents = new Map();
  agents.list = () => [...agents.values()];
  const services = {
    agents,
    subagents: {
      rootOf: agent => agent.root ?? agent,
      async resolveName(agent, name, signal) {
        signal.throwIfAborted();
        if (name === 'lead') return this.rootOf(agent).id;
        return name === 'worker' ? 'worker-id' : name;
      },
      capacityOf(agent) { return {running: this.rootOf(agent).running, limit: 8}; },
    },
  };
  const settings = {limit};
  const install = () => installSubagentLimit({
    tools: {guard(fn) { hooks.guard = fn; }},
    on(name, fn) { hooks[name] = fn; },
    get: name => services[name],
  }, () => settings.limit);
  install();
  function create(id, provider = 'radiance', root) {
    const agent = {id, provider, root, running: 0, model: {current: () => ({provider: agent.provider})}};
    agents.set(id, agent);
    return agent;
  }
  const root = create('main');
  const call = (agent, definition, args = {}) => ({
    agent, definition, name: definition.name, arguments: args, signal: new AbortController().signal,
  });
  return {hooks, settings, services, create, root, call, install, execute: hooks['tools/execute']};
}

test('zero guards native and renamed delegations by the live root model, not the child route', () => {
  const {hooks, settings, create, root, call} = fixture(0);
  const child = create('child', 'cloud', root);
  const guard = definition => hooks.guard(call(child, definition, {provider: 'cloud'}));
  const renamed = {name: 'delegate', origin: {name: 'copy', origin: {...spawn, name: 'worker'}}};
  for (const tool of [spawn, fork, renamed]) assert.match(guard(tool)?.reason ?? '', /Radiance/);
  for (const tool of [message, {name: 'list_agents'}, {name: 'subagent_notes'}]) assert.equal(guard(tool), undefined);
  root.provider = 'cloud';
  child.provider = 'radiance';
  assert.equal(guard(spawn), undefined);
  root.provider = 'radiance';
  settings.limit = null;
  assert.equal(guard(spawn), undefined);
});

const started = {isError: false, value: {kind: 'activation', name: 'worker'}, content: []};

test('concurrent native and nested PTC calls share the last slot, not a global lock', async () => {
  const {root, create, call, execute} = fixture(2);
  const child = create('child', 'cloud', root);
  root.running = 1;
  const other = create('other');
  const gate = Promise.withResolvers();
  const starts = [];
  const first = execute(call(root, spawn), async () => {
    starts.push('first');
    await gate.promise;
    root.running++;
    return started;
  });
  const nested = {...call(child, {name: 'worker', origin: fork}), parent: {token: Symbol()}};
  const second = execute(nested, async () => { starts.push('second'); return started; });
  const independent = execute(call(other, spawn), async () => { starts.push('other'); return started; });
  await setImmediate();
  assert.deepEqual(starts, ['first', 'other']);
  gate.resolve();
  assert.equal(await first, started);
  assert.equal(await independent, started);
  const result = await second;
  assert.equal(result.isError, true);
  assert.equal(result.error.info.code, 'RADIANCE_SUBAGENT_LIMIT');
  assert.match(result.content[0].text, /Radiance.*2/);
  assert.equal(root.running, 2);
  root.running--;
  assert.equal(await execute(nested, async () => started), started);
});

test('startup errors release the queue and waiters recheck the switch and main provider', async () => {
  for (const change of ['disable', 'cloud', 'raise', 'lower']) {
    const {root, call, execute, settings} = fixture(2);
    root.running = 1;
    const gate = Promise.withResolvers();
    const failure = new Error('startup failed');
    const first = execute(call(root, fork), () => gate.promise);
    const second = execute(call(root, spawn), async () => started);
    root.running = 2;
    if (change === 'disable') settings.limit = null;
    if (change === 'cloud') root.provider = 'cloud';
    if (change === 'raise') settings.limit = 3;
    if (change === 'lower') settings.limit = 0;
    gate.reject(failure);
    await assert.rejects(first, failure);
    assert.equal((await second).isError, change === 'lower', change);
    assert.equal(root.running, 2);
  }
});

test('cancelling a queued start neither dispatches it nor frees a slot early', async () => {
  const {root, call, execute} = fixture(1);
  const gate = Promise.withResolvers();
  const first = execute(call(root, spawn), () => gate.promise);
  const controller = new AbortController();
  let dispatched = false;
  const cancelled = execute({...call(root, fork), signal: controller.signal}, async () => {
    dispatched = true;
    return started;
  });
  controller.abort();
  const third = execute(call(root, spawn), async () => started);
  root.running++;
  gate.resolve(started);
  await first;
  await assert.rejects(cancelled, {name: 'AbortError'});
  assert.equal(dispatched, false);
  assert.equal((await third).isError, true);
});

test('cold send_message competes with creates; reports to lead and resident agents do not need a slot', async () => {
  const {root, create, call, execute, settings, services} = fixture(2);
  const worker = create('worker-id', 'cloud', root);
  root.running = 1;
  const gate = Promise.withResolvers();
  const sends = [];
  const send = (agent, target) => execute(call(agent, {name: 'notify', origin: message}, {agent: target}), async () => {
    sends.push(target);
    if (target === 'cold') {
      await gate.promise;
      root.running++;
    }
    return {isError: false, value: {messageId: 'sent'}, content: []};
  });
  const resume = send(worker, 'cold');
  const fresh = execute(call(root, fork), async () => started);
  gate.resolve();
  assert.equal((await resume).isError, false);
  assert.equal((await fresh).isError, true);
  assert.equal((await send(root, 'cold-again')).isError, true);
  settings.limit = 0;
  assert.equal((await send(worker, 'lead')).isError, false);
  assert.equal((await send(worker, root.id)).isError, false);
  assert.equal((await send(root, 'worker')).isError, false);
  services.agents.delete(worker.id);
  assert.equal((await send(root, 'worker')).isError, true);
  assert.deepEqual(sends, ['cold', 'lead', 'main', 'worker']);
});

test('a resident target that closes during delivery cannot turn into an over-limit cold resume', async () => {
  const {root, create, call, execute, hooks, services, settings} = fixture(1);
  const target = create('worker-id', 'cloud', root);
  target.session = {header: {origin: 'subagent', parentSession: root.id}};
  const restore = async () => hooks['agent/created']({agent: target, source: 'resume'});
  root.running = 1;
  await restore(); // DSH already reserved this activation before the event.
  settings.limit = 0;
  await assert.rejects(execute(call(root, message, {agent: 'worker'}), async () => {
    services.agents.delete(target.id);
    await restore();
    return started;
  }), /Radiance/);
  assert.equal(root.running, 1);
  root.provider = 'cloud';
  await restore();
  root.provider = 'radiance';
  settings.limit = null;
  await restore();
});

test('restoring a grandchild follows offline subagent headers, not ordinary session forks', async () => {
  const {root, create, services, hooks} = fixture(1);
  root.running = 2;
  const agent = create('grandchild', 'cloud', root);
  agent.session = {header: {origin: 'subagent', parentSession: 'offline'}};
  const signal = new AbortController().signal;
  const header = {origin: 'subagent', parentSession: root.id};
  services.sessionPersistence = {async stat(id, options) {
    assert.equal(id, 'offline');
    assert.equal(options.signal, signal);
    return {header};
  }};
  const created = async source => hooks['agent/created']({agent, source, signal});
  await assert.rejects(created('resume'), /Radiance.*1/);
  await created('compact');
  header.origin = 'fork';
  await created('resume');
});

test('a minimal Cordis host without optional tools or subagents can still load the monitor', () => {
  const ctx = new Context();
  assert.doesNotThrow(() => installSubagentLimit(ctx, () => null));
});

test('a report to lead bypasses unrelated startup work in the same tree', async () => {
  const {root, create, call, execute} = fixture(2);
  const child = create('child', 'cloud', root);
  root.running = 1;
  const gate = Promise.withResolvers();
  const first = execute(call(root, spawn), () => gate.promise);
  let sent = false;
  const report = execute(call(child, message, {agent: 'lead'}), async () => {
    sent = true;
    return {isError: false, value: {messageId: 'sent'}, content: []};
  });
  await setImmediate();
  gate.resolve(started);
  assert.equal(sent, true);
  await Promise.all([first, report]);
});

test('a name lookup must not freeze an old limit, route or occupancy', async () => {
  for (const change of ['disable', 'cloud', 'settle']) {
    const {root, call, execute, settings, services} = fixture(1);
    root.running = 1;
    services.subagents.resolveName = async () => {
      if (change === 'disable') settings.limit = null;
      if (change === 'cloud') root.provider = 'cloud';
      if (change === 'settle') root.running--;
      return 'cold';
    };
    const delivered = {isError: false, value: {messageId: 'sent'}, content: []};
    assert.equal(await execute(call(root, message, {agent: 'cold'}), async () => delivered), delivered, change);
  }
});

test('an unavailable ancestry lookup does not break unrelated sessions or leak storage details', async () => {
  const {services, hooks, settings} = fixture(1);
  const agent = {session: {header: {origin: 'subagent', parentSession: 'offline'}}};
  let reads = 0;
  services.sessionPersistence = {async stat() { reads++; throw new Error('storage unavailable'); }};
  const resume = () => hooks['agent/created']({agent, source: 'resume'});
  await assert.doesNotReject(resume);
  settings.limit = null;
  await resume();
  assert.equal(reads, 1);
});

test('the creation backstop tolerates a creator leaving the live registry during restore', async () => {
  const {services, hooks, root} = fixture(1);
  const agent = {session: {header: {origin: 'subagent', parentSession: root.id}}};
  services.subagents.rootOf = () => { throw Object.assign(new Error('not live'), {code: 'UNAUTHORIZED'}); };
  await assert.doesNotReject(() => hooks['agent/created']({agent, source: 'resume'}));
});

test('an entered but unpublished creator cannot hide a grandchild from its Radiance root', async () => {
  for (const limit of [0, 1]) {
    const {create, root, services, hooks} = fixture(limit);
    const parent = create('parent', 'cloud', root);
    parent.session = {header: {origin: 'subagent', parentSession: root.id}};
    const agent = create('leaf', 'cloud', root);
    agent.session = {header: {origin: 'subagent', parentSession: parent.id}};
    services.subagents.rootOf = member => {
      if (member === parent || member === agent) throw Object.assign(new Error('not resident'), {code: 'UNAUTHORIZED'});
      return member;
    };
    root.running = limit + 1; // A pending execution reserves a slot; maintenance does not.
    const resume = () => hooks['agent/created']({agent, source: 'resume'});
    await assert.rejects(resume, /Radiance/);
    root.provider = 'cloud';
    await resume();
  }
});

test('a published slot above a lowered cap does not block model-only maintenance or excuse another start', async () => {
  const {root, hooks, create, services, settings} = fixture(null);
  const holder = create('holder', 'cloud', root);
  const agent = create('old', 'cloud', root);
  agent.session = {header: {origin: 'subagent', parentSession: root.id}};
  const resume = () => hooks['agent/created']({agent, source: 'resume'});
  const run = {runId: 'one', id: holder.id, local: true, parentSessionId: root.id};
  root.running = 1;
  hooks['subagent/start'](run);
  settings.limit = 0;
  await assert.doesNotReject(resume);
  root.running++;
  await assert.rejects(resume, /Radiance/);
  services.agents.delete(holder.id);
  root.running--;
  await assert.rejects(resume, /Radiance/);
});

test('hot installation recognizes running local slots but not another tree, a pending creator or a reused ID', async () => {
  const {root, hooks, create, services, install} = fixture(0);
  const holder = create('holder', 'cloud', root);
  const otherRoot = create('elsewhere');
  const unrelated = create('other', 'radiance', otherRoot);
  const pending = create('pending', 'cloud', root);
  for (const member of [holder, unrelated, pending]) {
    member.session = {header: {origin: 'subagent', parentSession: member.root.id}};
    member.status = 'running';
  }
  const rootOf = services.subagents.rootOf;
  services.subagents.rootOf = member => {
    if (member === pending) throw Object.assign(new Error('not published'), {code: 'UNAUTHORIZED'});
    return rootOf(member);
  };
  root.running = 1;
  install(); // No subagent/start replay for an already running holder.
  const agent = create('old', 'cloud', root);
  agent.session = {header: {origin: 'subagent', parentSession: root.id}};
  const resume = () => hooks['agent/created']({agent, source: 'resume'});
  await assert.doesNotReject(resume);
  root.running++;
  await assert.rejects(resume, /Radiance/);
  root.running--;
  create(holder.id, 'cloud', root);
  await assert.rejects(resume, /Radiance/);
});
