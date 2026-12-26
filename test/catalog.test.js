import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mapModels} from '../src/catalog.js';

const chat = {id: 'lab/chat:v1', state: 'resident', max_model_len: 32771, capabilities: {
  chat: true, image: true, video: true, reasoning: true,
  reasoning_efforts: ['xhigh', 'none', 'low', 'minimal', 'future', 'high', 'low'],
}};
const profile = {id: chat.id, name: chat.id, contextWindow: 32771, maxTokens: 8192,
  input: ['text', 'image'], reasoningEfforts: {off: 'none', minimal: 'minimal', low: 'low', high: 'high', xhigh: 'xhigh'}};

test('explicit pagination is not authoritative; stale manual entries never block removal', () => {
  for (const partial of [{has_more:true}, {next_cursor:'cursor'}, {total:2}]) {
    assert.throws(() => mapModels({...partial, data:[]}), TypeError);
  }
  const previous = [{id:'deleted model'}, {id:'deleted model'}];
  assert.deepEqual(mapModels({data:[]}, null, previous), []);
  assert.deepEqual(mapModels({data:[chat]}, null, previous), [profile]);
});

test('maps only pi-ai modalities and declared efforts in canonical order', () => {
  const [model] = mapModels({data: [chat]}, null);
  assert.deepEqual(model, profile);
  assert.deepEqual(Object.keys(model.reasoningEfforts), Object.keys(profile.reasoningEfforts));
});

test('pi-ai rejects empty and off-only maps; disabled reasoning overrides stale levels', () => {
  for (const capabilities of [
    {reasoning: false, reasoning_efforts: ['high']}, {reasoning: true},
    {reasoning: true, reasoning_efforts: null}, {reasoning_efforts: []},
    {reasoning_efforts: ['none', 'unknown']},
  ]) {
    const [model] = mapModels({data: [{...chat, capabilities: {chat: true, ...capabilities}}]});
    assert.equal(model.reasoningEfforts, false);
    assert.deepEqual(model.input, ['text']);
  }
  const capabilities = {chat: true, reasoning: true, reasoning_efforts: ['max', 'medium']};
  assert.deepEqual(mapModels({data: [{...chat, capabilities}]})[0].reasoningEfforts,
    {medium: 'medium', max: 'max'});
});

test('bounds output by every declared cap, a quarter window and the global limit', () => {
  const data = [
    {...chat, id: 'a', max_model_len: 2000000},
    {...chat, id: 'b', max_completion_tokens: 512, max_output_tokens: 1024},
    {...chat, id: 'c', max_output_tokens: 256, capabilities: {chat: true, max_completion_tokens: 128}},
    {...chat, id: 'd', capabilities: {chat: true, max_output_tokens: 64}},
    {...chat, id: 'e', max_model_len: 1027},
  ];
  assert.deepEqual(mapModels({data}).map(m => m.maxTokens), [256000, 512, 128, 64, 256]);
});

test('only the listing controls membership, including removals and an explicit empty list', () => {
  const fleet = {models: [{...chat, id: 'fleet-only'}]};
  assert.deepEqual(mapModels({object: 'list', data: []}, fleet, [profile]), []);
  const data = [{...chat, id: 'z'}, {...chat, id: 'A'}, {...chat, id: 'b'}];
  const original = structuredClone(data);
  assert.deepEqual(mapModels({data}, fleet, [profile]).map(m => m.id), ['A', 'b', 'z']);
  assert.deepEqual(data, original);
});

test('bad responses, malformed rows and duplicate or unsafe IDs never become a replacement', () => {
  for (const listing of [null, [], {}, {data: null}, {data: {}}, {data: [], error: 'unavailable'},
    {data: [], object: 'error'}, {data: [chat, null]}, {data: [chat, []]}, {data: [chat, chat]},
    {data: [chat, {...chat, capabilities: {chat: false}}]}]) {
    assert.throws(() => mapModels(listing, null, [profile]), TypeError);
  }
  for (const id of [undefined, 1, '', ' ', ' padded', 'two words', 'line\n', 'nul\0', 'a\\b',
    '..', 'a/../b', '/root', 'a//b', '${variable}', 'a#b', 'a?b', '__proto__', 'constructor',
    'prototype', 'a'.repeat(257)]) {
    assert.throws(() => mapModels({data: [{...chat, id}]}), TypeError);
  }
  for (const fleet of [{}, {models: {}}, {models: [null]}, {models: [chat, chat]}]) {
    assert.throws(() => mapModels({data: [chat]}, fleet), TypeError);
  }
});

test('unresolved or malformed chat capacity aborts the whole listing, including cold rows', () => {
  for (const max_model_len of [undefined, null, 0, -1, 3, 1.5, '4096', NaN, Infinity, 2 ** 53]) {
    const cold = {id: 'cold', state: 'cold', max_model_len};
    assert.throws(() => mapModels({data: [chat, cold]}, null, [profile]), TypeError);
  }
  for (const fields of [{max_model_len: '8192'}, {max_output_tokens: '512'}, {max_completion_tokens: -1},
    {capabilities: []}, {capabilities: {chat: 'false'}}, {capabilities: {image: 1}},
    {capabilities: {reasoning: 'yes'}}, {capabilities: {reasoning_efforts: 'low'}}]) {
    assert.throws(() => mapModels({data: [{...chat, ...fields}]}, null, [profile]), TypeError);
  }
});

test('transcription models may advertise chat; audio input alone is not a reason to hide a model', () => {
  const asr = {id: 'qwen3-asr', max_model_len: 4096,
    capabilities: {chat: true, audio: true, tools: false, reasoning: false}};
  const omni = {...chat, id: 'asr/omni', capabilities: {...chat.capabilities, audio: true}};
  const audio = {...asr, id: 'atlasr-audio'};
  for (const state of ['resident', 'parked', 'cold']) {
    const data = [chat, {...asr, state}, omni, audio];
    const before = structuredClone(data);
    assert.deepEqual(mapModels({data, total: data.length}, null, [{id: asr.id}]).map(m => m.id),
      [omni.id, audio.id, chat.id]);
    assert.deepEqual(data, before);
  }
});

test('dedicated tasks stay out of chat even with generic chat support or sparse cold cards', () => {
  const ids = ['Qwen/Qwen3-ASR-1.7B', 'qwen3_tts', 'cohere-transcribe-2', 'qwen3-forcedaligner',
    'lab/Qwen3-Embedding-8B', 'bge-reranker:v2', 'image-generation', 'speech-to-text'];
  const data = ids.map(id => ({...chat, id, capabilities: {chat: true}}));
  data.push({id: 'transcriber', kind: 'asr', capabilities: {chat: true}},
    {id: 'voice', kind: 'tts'}, {id: 'search', kind: 'embedding', capabilities: {chat: true}},
    {id: 'cold-asr', state: 'cold'}, {id: 'alias', state: 'cold'});
  const fleet = {models: [{id: 'alias', kind: 'rerank', capabilities: {chat: true}}]};
  assert.deepEqual(mapModels({data}, fleet), []);
  for (const id of ['embedding/vision', 'image-chat', 'ttsplus', 'assert', 'speech-assistant']) {
    assert.equal(mapModels({data: [{...chat, id}]})[0].id, id);
  }
});

test('a generic modality kind is not a dedicated task when chat is explicitly supported', () => {
  for (const kind of ['audio', 'image', 'video', 'speech']) {
    const row = {...chat, kind, capabilities: {...chat.capabilities, audio: true}};
    assert.deepEqual(mapModels({data: [row]}), [profile]);
  }
});

test('exclude known non-chat models, not cold models with unknown capabilities', () => {
  const data = [
    {id: 'cold', state: 'cold', max_model_len: 8192, capabilities: null},
    {id: 'vector', capabilities: {chat: false}},
    {id: 'not-chat', state: 'cold', kind: 'embedding'},
    {id: 'draw', capabilities: {image_generation: true}},
    {id: 'rank', capabilities: {rerank: true}},
    {id: 'dual', max_model_len: 4096, capabilities: {chat: true, embedding: true}},
    {id: 'fleet-known', state: 'cold'},
  ];
  const fleet = {models: [{id: 'fleet-known', capabilities: {chat: false}}]};
  assert.deepEqual(mapModels({data}, fleet), [
    {id: 'cold', name: 'cold', contextWindow: 8192, maxTokens: 2048, input: ['text'], reasoningEfforts: false},
    {id: 'dual', name: 'dual', contextWindow: 4096, maxTokens: 1024, input: ['text'], reasoningEfforts: false},
  ]);
  assert.deepEqual(mapModels({data: [{id: chat.id, capabilities: {chat: false}}]}, null, [profile]), []);
});

test('fill sparse cold cards from Fleet by ID, falling back to the last profile per field', () => {
  const cold = {id: chat.id, state: 'cold'};
  const listing = {data: [cold]};
  const fleet = {models: [{...chat, max_model_len: 65536, max_completion_tokens: 3072,
    capabilities: {chat: true, image: false}}]};
  assert.deepEqual(mapModels(listing, fleet, [profile]), [
    {...profile, contextWindow: 65536, maxTokens: 3072, input: ['text']},
  ]);
  assert.deepEqual(mapModels(listing, {models: [chat]}), [profile]);
  const previous = [{...profile, maxTokens: 512}];
  const mapped = mapModels(listing, null, previous);
  assert.deepEqual(mapped, previous);
  assert.notEqual(mapped[0].reasoningEfforts, previous[0].reasoningEfforts);
  assert.notEqual(mapped[0].input, previous[0].input);
  assert.deepEqual(mapModels({data: [{...cold, max_model_len: 1024}]}, null, previous),
    [{...profile, contextWindow: 1024, maxTokens: 256}]);
});

test('new limits and explicit capability changes supersede old values, even while cold', () => {
  const previous = [{...profile, maxTokens: 128}];
  const data = [{...chat, state: 'cold', max_model_len: 65536, max_output_tokens: 4096,
    capabilities: {chat: true, image: false, reasoning: false}}];
  const fleet = {models: [{...chat, max_output_tokens: 512}]};
  assert.deepEqual(mapModels({data}, fleet, previous), [{...profile, contextWindow: 65536,
    maxTokens: 4096, input: ['text'], reasoningEfforts: false}]);
  for (const reasoning_efforts of [[], ['none'], ['medium']]) {
    const row = {...data[0], capabilities: {reasoning: true, reasoning_efforts}};
    const [model] = mapModels({data: [row]}, fleet, previous);
    assert.deepEqual(model.reasoningEfforts, reasoning_efforts.includes('medium') ? {medium: 'medium'} : false);
  }
  const refreshed = {...chat, max_model_len: 65536, capabilities: {chat: true}};
  assert.deepEqual(mapModels({data: [refreshed]}, null, previous), [{...profile,
    contextWindow: 65536, maxTokens: 16384, input: ['text'], reasoningEfforts: false}]);
  const larger = {...chat, state: 'cold', max_model_len: 65536};
  assert.equal(mapModels({data: [larger]}, null, [profile])[0].maxTokens, 16384);
});

test('a fresh effort declaration is authoritative, not supplemented by stale levels', () => {
  const fleet = {models: [{...chat, capabilities: {chat: true, reasoning: false}}]};
  const row = {id: chat.id, state: 'cold', capabilities: {reasoning_efforts: ['low']}};
  assert.deepEqual(mapModels({data: [row]}, fleet, [profile])[0].reasoningEfforts, {low: 'low'});
  const unavailable = {...chat, capabilities: {chat: true, reasoning: true, reasoning_efforts: null}};
  assert.equal(mapModels({data: [unavailable]}, {models: [chat]}, [profile])[0].reasoningEfforts, false);
});

test('malformed Fleet and malformed capability declarations fail closed', () => {
  const listing = {data: [chat]};
  assert.throws(() => mapModels(listing, {error: 'unavailable', models: []}), TypeError);
  for (const capabilities of [{reasoning_efforts: ['low', {}]}, {embedding: 'false'}]) {
    assert.throws(() => mapModels({data: [{...chat, capabilities}]}), TypeError);
  }
});
