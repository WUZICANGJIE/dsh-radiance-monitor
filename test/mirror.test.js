import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Context} from '@deepseek-ai/cordis';
import {TypertRegistry} from '@deepseek-ai/dsh-typert-registry';

const id = 'example-vision';
const ipAddress = '192.168.1.60';
const model = {id, max_model_len: 1048576, state: 'resident', capabilities: {
  chat: true, tools: true, image: true, reasoning: true, reasoning_efforts: ['none','minimal','low','high','xhigh'],
}};
const secret = 'private-fixture-marker';
async function tick(t, models, fleet, key = secret, autoSync = true) {
  const ctx = new Context();
  new TypertRegistry(ctx);
  ctx.provide('credentials', {resolve: async ref => ref === 'RADIANCE_API_KEY' ? {value: key} : undefined});
  const writes = [], reads = [], timers = [];
  t.mock.method(globalThis, 'setTimeout', (cb, ms) => {timers.push({cb,ms});return {unref(){return this;}};});
  const value = {providers:{radiance:{baseURL:'http://192.168.1.60:18089/v1',apiKeyEnv:'RADIANCE_API_KEY',models:[{id:'old'}]}}};
  ctx.provide('settings', {describe: () => [{ns:'llm-pi-ai',revision:11,value}]});
  ctx.provide('configEditor', {
    entries: () => [{options:{id:'llm-pi-ai'}}],
    edit: (target,change) => writes.push(change(structuredClone(value), {})),
  });
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    reads.push([url.origin, url.pathname, opts.method, opts.redirect, opts.headers.Authorization === 'Bearer '+secret]);
    if (url.pathname === '/v1/models') return models;
    if (url.pathname === '/admin/fleet') return fleet;
    throw new Error('unexpected request');
  });
  const fiber = ctx.plugin(await import('../dist/host.js'), {ipAddress, autoSync});
  try {
    await fiber;
    if (autoSync) {
      const first = timers.find(timer => timer.ms === 0);
      assert.ok(first, 'sync must start without a panel');
      await first.cb();
    }
    return {reads,writes};
  } finally {await fiber.dispose();}
}

test('opt-in Host mirror uses a bounded authenticated listing, without a panel or chat', async t => {
  const {reads,writes} = await tick(t, Response.json({data:[model]}), Response.json({models:[model]}));
  assert.deepEqual(reads[0], ['http://'+ipAddress+':18089','/v1/models','GET','error',true]);
  assert.equal(reads.length, 1);
  assert.equal(writes.length, 1);
  const value = writes[0].providers.radiance.models;
  assert.equal(JSON.stringify(writes).includes(secret),false);
  const [entry] = value;
  assert.equal(entry.contextWindow,1048576);
  assert.equal(entry.maxTokens,256000);
  assert.deepEqual(entry.input,['text','image']);
  assert.deepEqual(entry.reasoningEfforts,{off:'none',minimal:'minimal',low:'low',high:'high',xhigh:'xhigh'});
});

test('cold capabilities are enriched from Fleet without loading the model', async t => {
  const {reads,writes} = await tick(t, Response.json({data:[{id, state:'cold',max_model_len:1048576}]}),
    Response.json({models:[{...model,state:'cold'}]}));
  assert.deepEqual(reads.map(r => r[1]), ['/v1/models','/admin/fleet']);
  assert.deepEqual(writes[0].providers.radiance.models[0].input, ['text','image']);
});

test('a missing Fleet classification cannot promote a cold vector model into chat', async t => {
  const {writes,reads} = await tick(t, Response.json({data:[model, {id:'vector',state:'cold',max_model_len:8192}]}),
    new Response(null, {status:503}));
  assert.deepEqual(reads.map(r=>r[1]), ['/v1/models','/admin/fleet']);
  assert.deepEqual(writes, []);
});

test('an authoritative chat card can still update without optional Fleet metadata', async t => {
  const {writes} = await tick(t, Response.json({data:[{...model,state:'cold'}]}), new Response(null, {status:503}));
  assert.equal(writes.length, 1);
});

test('mixed catalogs retain Fleet limits and capabilities for resident chat models', async t => {
  const chat = {id, state:'resident', max_model_len:32768, capabilities:{chat:true}};
  const listing = Response.json({data:[chat, {id:'embedding', state:'cold', capabilities:{chat:false}}]});
  const fleet = Response.json({models:[{...model, max_output_tokens:512}]});
  const {reads, writes} = await tick(t, listing, fleet);
  assert.deepEqual(reads.map(r => r[1]), ['/v1/models', '/admin/fleet']);
  const [entry] = writes[0].providers.radiance.models;
  assert.equal(entry.maxTokens, 512);
  assert.deepEqual(entry.input, ['text', 'image']);
  assert.equal(entry.reasoningEfforts.high, 'high');
});

for (const [label, args] of [
  ['unclassified Fleet row', [Response.json({data:[{id,state:'cold',max_model_len:8192}]}),
    Response.json({models:[{id}]})]],
  ['opt-out', [null,null,secret,false]],
  ['missing key', [null,null,'']],
  ['unauthorized', [new Response(null,{status:401})]],
  ['invalid JSON', [new Response('{')]],
  ['partial listing', [new Response('{"data":[]}',{status:206})]],
  ['oversize', [new Response('{}',{headers:{'content-length':'50000000'}})]],
  ['reflected credential', [Response.json({data:[{...model,id:'unsafe-'+secret}]})]],
]) {
  test(`no writes on ${label}`, async t => {
    const {reads,writes} = await tick(t,...args);
    if (label === 'opt-out' || label === 'missing key') assert.equal(reads.length,0);
    assert.equal(writes.length,0);
  });
}
