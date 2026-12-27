import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Context} from '@deepseek-ai/cordis';
import {TypertRegistry} from '@deepseek-ai/dsh-typert-registry';
import {TypertGatewayService} from '@deepseek-ai/dsh-api-gateway';
import * as clientGateway from '@deepseek-ai/dsh-api-gateway/client';
import {SERVICE, PACKAGE, descriptor, keyDescriptors} from '../dist/contract.js';
import {mountMonitor} from '../src/lifecycle.js';
import {apply, Config} from '../dist/host.js';

// Standalone test contexts only; no profile, real credentials, or network.
const query = {range: 60, model: null, serviceSince: null, modelSince: null};
const fixtureKey = 'unit-test-marker';

function gateway(t, fetcher, credential = fixtureKey, config = Config({ipAddress: '192.168.1.50'})) {
  const host = new Context();
  new TypertRegistry(host);
  new TypertGatewayService(host, {});
  host.provide('remoteAccess', {decide: () => ({kind: 'allow'})});
  const keys = [];
  host.provide('credentials', {resolve(ref) { keys.push(ref); return {value: credential}; }});
  t.mock.method(globalThis, 'fetch', fetcher);
  apply(host, config);
  const invoke = (q = query, kind = 'owner', signal = new AbortController().signal) => host.typertGateway.invoke({
    namespace: SERVICE, method: 'history', args: {query: q}, signal, peer: {principal: {kind}, signal},
  });
  return {invoke, keys, host};
}

test('monitor reads through real plugin contexts and releases its namespace on unload', async t => {
  const host = new Context(), client = new Context();
  new TypertRegistry(host);
  new TypertRegistry(client);
  new TypertGatewayService(host, {});
  host.provide('remoteAccess', {decide: () => ({kind: 'deny'})});
  host.provide('credentials', {resolve: () => ({value: fixtureKey})});
  t.mock.method(globalThis, 'fetch', () => Response.json({live: {models: [], version: '2.11.0'}}));
  const server = host.plugin(await import('../dist/host.js'), {ipAddress: '192.168.1.50'});
  await server;
  t.after(() => server.dispose());
  let sent = 0;
  client.provide('connection', {interactions: 'none', rpc: {open() {}, async call(path, endpoint, payload, signal) {
    sent++;
    assert.equal(path + '/' + endpoint, '/api/' + SERVICE + '/history');
    const {args} = JSON.parse(JSON.stringify(payload));
    const value = await host.typertGateway.invoke({namespace: SERVICE, method: 'history', args, signal,
      peer: {principal: {kind: 'owner'}, signal}});
    return {ok: true, value: JSON.parse(JSON.stringify(value))};
  }}});
  clientGateway.apply(client);
  client.provide('layout', {active: true});
  let panelCtx;
  const plugin = client.plugin({inject: ['remote', 'typert', 'layout'], apply(ctx) {
    return mountMonitor(ctx, PACKAGE, [descriptor, ...keyDescriptors], child => {panelCtx = child;});
  }});
  await plugin;
  try {
    assert.equal(panelCtx.layout.active, true);
    const reply = await panelCtx.remote[SERVICE].history(query, new AbortController().signal);
    assert.equal(sent, 1);
    assert.equal(reply.ok, true);
    assert.equal(reply.value.service.version, '2.11.0');
    assert.equal(fetch.mock.callCount(), 1);
  } finally { await plugin.dispose(); }
  assert.equal(client.remote[SERVICE], undefined);
});

test('actual Client and Host gateways: strict request, current resident only, numeric allowlist', async t => {
  const now = Date.now() / 1000;
  const calls = [];
  const {invoke, keys} = gateway(t, async (url, options) => {
    calls.push({url, options});
    return Response.json(!url.searchParams.has('model') ? {
      t: [now], live: {version: '2.11.0', models: [
        {id: 'not-loaded', state: 'parked'}, {id: 'active/model?x=1', state: 'resident', file: '/private/model'},
      ], cards: [{name: fixtureKey, busy: 0, card: 0}]},
    } : {
      t: [now - 1, now], c: {decode: [0, null], prefill: [null, 50], secret: [1, 2]},
      live: {running: 0, draft_accept: null, decode_tps: 0, requests: [{id: 12, state: 'decode', prompt: 'private text', tps: 123}]},
      requests: [{id: '11', at: now * 1000, tps: 4, prompt: fixtureKey}],
    });
  });
  const client = new Context();
  new TypertRegistry(client);
  client.provide('connection', {interactions: 'none', rpc: {open() {}, async call(path, endpoint, {args}, signal) {
    assert.equal(path, '/api');
    assert.equal(endpoint, SERVICE + '/history');
    return {ok: true, value: await invoke(args.query, 'owner', signal)};
  }}});
  clientGateway.apply(client);
  const release = await client.remote.$mount({package: PACKAGE, descriptors: [descriptor]});
  const reply = await client.remote[SERVICE].history({...query, model: 'not-loaded', modelSince: now});
  assert.equal(reply.ok, true);
  const {service, model} = reply.value;
  assert.equal(calls.length, 2);
  for (const {url, options} of calls) {
    assert.equal(url.origin + url.pathname, 'http://192.168.1.50:18089/history');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + fixtureKey);
    assert.equal(url.href.includes(fixtureKey), false);
  }
  assert.equal(calls[1].url.searchParams.get('model'), 'active/model?x=1');
  assert.equal(calls[1].url.searchParams.has('x'), false);
  assert.deepEqual(keys, ['RADIANCE_API_KEY']);
  assert.doesNotMatch(JSON.stringify(reply), /unit-test-marker|private|prompt|secret/);
  assert.equal(service.cards[0].busy, 0);
  assert.equal(service.cards[0].temp_c, null);
  assert.equal(model.running, 0);
  assert.equal(model.waiting, null);
  assert.deepEqual(model.rows.map(r => r.slice(1, 3)), [[0, null], [null, 50]]);
  assert.equal(model.requests[0].tps, 123);
  assert.equal(model.recent[0].at, now);
  await release();
  assert.equal(client.remote[SERVICE], undefined);
});

test('long windows keep the last 20,000 positions aligned across sparse and invalid columns', async t => {
  const end = Math.floor(Date.now() / 1000);
  const times = Array.from({length: 20001}, (_, i) => end - 50 + i / 400);
  const {invoke} = gateway(t, () => Response.json({
    t: times, c: {busy0: [0, 0.3, -1], busy1: [0, 'bad', 0.6]},
    live: {models: [], cards: [{card: 1}, {card: 0}]},
  }));
  const {service} = await invoke();
  assert.equal(service.rows.length, 20000);
  assert.deepEqual(service.rows[0], [times[1], null, 0.3]);
  assert.deepEqual(service.rows[1], [times[2], 0.6, null]);
  assert.deepEqual(service.rows.at(-1), [end, null, null]);
});

test('only the ten newest in-range completions are projected, with stable ties and private fields stripped', async t => {
  const now = Math.floor(Date.now() / 1000);
  const requests = [null, [], {at: 'invalid'}, {at: (now + 32) * 1000}, {at: (now - 61) * 1000},
    ...Array.from({length: 100}, (_, i) => ({id: i, at: (now - (i % 31)) * 1000, prompt: fixtureKey})),
    {id: fixtureKey, at: now * 1000, tps: 0}];
  const {invoke} = gateway(t, url => Response.json(url.searchParams.has('model') ? {live: {}, requests} :
    {live: {models: [{id: 'm', state: 'resident'}]}}));
  const {model} = await invoke();
  assert.deepEqual(model.recent.map(r => r.id), ['0', '31', '62', '93', null, '1', '32', '63', '94', '2']);
  assert.deepEqual(model.recent[4], {id: null, tps: 0, at: now, state: 'done'});
  assert.ok(!JSON.stringify(model).includes(fixtureKey));
});

test('non-owner, unrecognized options, and unsupported ranges fail closed', async t => {
  const {invoke, keys} = gateway(t, () => assert.fail('Unexpected request'));
  assert.deepEqual(await invoke(query, 'guest'), {error: 'denied'});
  for (const q of [{...query, range: 123}, {...query, url: 'https://example.invalid/'}, {...query, modelSince: '0'}]) {
    await assert.rejects(invoke(q), {code: 'gateway/input-invalid'});
  }
  assert.deepEqual(keys, []);
});

test('both GETs use only the configured IP and port; no address override on the RPC', async t => {
  const seen = [];
  const {invoke} = gateway(t, (url, options) => {
    seen.push(url.origin);
    assert.equal(options.redirect, 'error');
    return Response.json({live: {models: [{id: 'm', state: 'resident'}]}});
  }, fixtureKey, Config({ipAddress: '172.22.10.15', port: 8081}));
  await assert.rejects(invoke({...query, port: 8080}), {code: 'gateway/input-invalid'});
  const next = await invoke();
  assert.equal(next.origin, 'http://172.22.10.15:8081');
  assert.deepEqual(seen, [next.origin, next.origin]);
});

test('a live config change stops an in-flight lookup and a bad target cannot resolve credentials', async t => {
  let ip = '192.168.2.5';
  const {invoke, keys, host} = gateway(t, (url, {signal}) => {
    host.emit('loader/volatile-update', [['ipAddress']]);
    assert.ok(signal.aborted);
    signal.throwIfAborted();
  }, fixtureKey, {ipAddress: {get: () => ip}, port: {get: () => 18089}});
  assert.deepEqual(await invoke(), {error: 'timeout'});
  ip = '127.0.0.1';
  assert.deepEqual(await invoke(), {error: 'endpoint'});
  assert.equal(keys.length, 1);
  assert.equal(fetch.mock.callCount(), 1);
});

test('history without the live snapshot is an error, not an empty model list', async t => {
  const {invoke} = gateway(t, () => Response.json({t: [1], c: {}}));
  assert.deepEqual(await invoke(), {error: 'invalid'});
});

test('unconfigured IP never looks up credentials or sends a request', async t => {
  const {invoke, keys} = gateway(t, () => assert.fail('Unexpected request'), fixtureKey, Config({}));
  assert.deepEqual(await invoke(), {error: 'endpoint'});
  assert.deepEqual(keys, []);
  assert.equal(fetch.mock.callCount(), 0);
});

test('no credential means no network', async t => {
  const {invoke} = gateway(t, () => assert.fail('Unexpected request'), '');
  assert.deepEqual(await invoke(), {error: 'credential'});
  assert.equal(fetch.mock.callCount(), 0);
});

test('401, malformed, and offline failures never return upstream details', async t => {
  const failures = [() => new Response(fixtureKey, {status: 401}), () => new Response('{'), () => { throw Error(fixtureKey); }];
  const {invoke, keys} = gateway(t, () => failures.shift()());
  for (const error of ['unauthorized', 'invalid', 'offline']) assert.deepEqual(await invoke(), {error});
  assert.equal(keys.length, 3);
});

test('no model load or arbitrary model reads, and root survives partial failure', async t => {
  const samples = [Response.json({live: {models: [{state: 'cold', id: 'x'}]}}),
    Response.json({live: {version: '2.11', models: [{state: 'resident', id: 'y'}]}}),
    new Response('', {status: 503})];
  const {invoke} = gateway(t, () => samples.shift());
  assert.equal((await invoke({...query, model: 'x'})).model, null);
  assert.equal(fetch.mock.callCount(), 1);
  const next = await invoke();
  assert.equal(next.service.version, '2.11');
  assert.equal(next.modelError, 'unavailable');
  assert.equal(fetch.mock.callCount(), 3);
});
