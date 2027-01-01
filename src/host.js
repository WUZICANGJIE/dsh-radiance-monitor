import Schema from '@deepseek-ai/schemastery';
import {installSubagentLimit} from './subagents.js';
import {chatSupport, mapModels} from './catalog.js';
import {KEY_REF, canShareKey, watchModels} from './sync.js';
import {PACKAGE, SERVICE, DEFAULT_IP, DEFAULT_PORT, PRIVATE_IP, monitorOrigin, descriptor, keyDescriptors} from './contract.js';

export const inject = ['credentials', 'typert'];
export const Config = Schema.object({
  autoSync: Schema.boolean().default(false).volatile(),
  limitSubagents: Schema.boolean().default(false).volatile(),
  subagentLimit: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(1).default(1).volatile(),
  // Blank is the unconfigured state, never a valid request target.
  ipAddress: Schema.string().pattern(new RegExp(`^$|${PRIVATE_IP.source}`)).default(DEFAULT_IP).volatile(),
  port: Schema.number().min(1).max(65535).step(1).default(DEFAULT_PORT).volatile(),
});
const number = n => Number.isFinite(n) && n >= 0 ? n : null;
const list = value => Array.isArray(value) ? value : [];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (obj, names) => Object.fromEntries(names.map(k => [k, number(obj?.[k])]));
const failure = reason => ({error: reason});
const MAX_BODY = 32 * 1024 * 1024;

// A bounded, non-redirecting GET. Never forward provider headers, response
// bodies, exception messages, or arbitrary strings into the RPC result.
async function getHistory(origin, key, since, model, signal) {
  const url = new URL('/history', origin);
  if (model !== null) url.searchParams.set('model', model);
  url.searchParams.set('since', String(since));
  const result = await getJSON(url, key, signal);
  if (result.error) return result;
  const {data} = result;
  if (!record(data?.live) || (model === null && !Array.isArray(data.live.models))) return failure('invalid');
  return result;
}

async function getJSON(url, key, signal) {
  let response;
  try {
    signal.throwIfAborted();
    response = await fetch(url, {
      method: 'GET', signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
      headers: {Accept: 'application/json', Authorization: 'Bearer ' + key},
    });
    if (response.status !== 200 || Number(response.headers.get('content-length')) > MAX_BODY) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) return failure('unauthorized');
      return failure(response.ok ? 'invalid' : 'unavailable');
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > MAX_BODY) return failure('invalid');
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return {data};
  } catch {
    return failure(signal.aborted ? 'timeout' : response ? 'invalid' : 'offline');
  }
}

// Store only numeric time series in the view. Keep each null in its original
// position; filtering a column on its own would shift the rest of the samples.
function series(data, names, since, now) {
  const t = list(data.t);
  const columns = names.map(k => list(data.c?.[k]));
  const rows = [];
  for (let i = Math.max(0, t.length - 20000); i < t.length; i++) {
    if (Number.isFinite(t[i]) && t[i] >= since && t[i] <= now + 30) {
      const row = new Array(columns.length + 1);
      row[0] = t[i];
      for (let j = 0; j < columns.length; j++) row[j + 1] = number(columns[j][i]);
      rows.push(row);
    }
  }
  return rows;
}

function serviceInfo(data, text, since, now) {
  const live = data.live;
  const models = list(live?.models).filter(record).map(m => ({
    id: text(m.id), state: text(m.state, 32), pinned: typeof m.pinned === 'boolean' ? m.pinned : null,
    ...fields(m, ['in_flight', 'waiting', 'max_num_seqs']),
  }));
  const cards = list(live?.cards).filter(record).map(c => ({
    ...fields(c, ['card', 'vram_bytes', 'free_bytes', 'busy', 'temp_c', 'power_w']),
    name: text(c.name, 128),
  }));
  const names = cards.map(c => Number.isSafeInteger(c.card) ? 'busy' + c.card : '');
  return {
    version: text(live?.version, 40), uptime: number(live?.uptime_s),
    host: fields(live?.host, ['held_bytes', 'budget_bytes']),
    cards: Array.isArray(live?.cards) ? cards : null,
    models: Array.isArray(live?.models) ? models : null,
    rows: series(data, names, since, now),
  };
}

function requestInfo(row, live, text) {
  // Only numerical request identifiers. No prompts, file paths, job payloads,
  // or untrusted request metadata are part of this interface.
  const id = /^\d{1,24}$/.test(String(row.id)) ? text(String(row.id), 24) : null;
  const state = ['waiting', 'queued', 'prefill', 'decode', 'running', 'done', 'finished', 'cancelled', 'failed'].includes(row.state)
    ? row.state : null;
  return {id, tps: number(row.tps), state: live ? state : 'done',
    at: !live && number(row.at) !== null ? row.at / 1000 : null};
}

// Keep a stable top ten even for unordered replies. Project only the winners.
function recentRequests(rows, text, since, now) {
  const latest = [];
  for (const row of list(rows)) {
    if (!record(row) || number(row.at) === null) continue;
    const at = row.at / 1000;
    if (at < since || at > now + 30) continue;
    let i = latest.length;
    while (i > 0 && latest[i - 1].at / 1000 < at) i--;
    if (i === 10) continue;
    if (latest.length === 10) latest.pop();
    latest.splice(i, 0, row);
  }
  return latest.map(row => requestInfo(row, false, text));
}

function modelInfo(data, text, since, now) {
  const live = data.live;
  const requests = list(live?.requests).filter(record).map(r => requestInfo(r, true, text));
  const recent = recentRequests(data.requests, text, since, now);
  return {
    ...fields(live, ['started_at', 'decode_tps', 'prefill_tps', 'running', 'waiting', 'max_num_seqs',
      'kv_bytes_used', 'kv_bytes_total', 'kv_tokens_used', 'kv_tokens_total', 'kv_tokens_cached',
      'prefix_hit_rate', 'draft_accept']),
    requests: Array.isArray(live?.requests) ? requests : null,
    recent: Array.isArray(data.requests) ? recent : null,
    draft: list(live?.draft_positions).map(p => fields(p, ['accepted', 'reached', 'rate'])),
    rows: series(data, ['decode', 'prefill', 'running', 'waiting', 'kvUsed', 'hit', 'accept', 'tokStep'], since, now),
  };
}

async function resolveKey(credentials) {
  try {
    const key = (await credentials.resolve(KEY_REF))?.value?.trim();
    return key && /^[\x21-\x7e]+$/.test(key) ? key : null;
  } catch { return null; }
}

async function loadCatalog(credentials, origin, lifetime, previous) {
  const key = await resolveKey(credentials);
  if (!key) throw new Error('credential unavailable');
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(7000)]);
  const listing = await getJSON(new URL('/v1/models', origin), key, signal);
  if (listing.error) throw new Error('catalog unavailable');
  // A cold card may omit limits or supported efforts. Never probe /props:
  // that would load a model just to fill a dropdown.
  const cards = list(listing.data?.data);
  const incomplete = row => chatSupport(row) === undefined || row?.state === 'cold' ||
    !row?.max_model_len || (row.capabilities?.reasoning && !Array.isArray(row.capabilities.reasoning_efforts));
  let fleet;
  if (cards.some(incomplete)) {
    const result = await getJSON(new URL('/admin/fleet', origin), key, signal);
    fleet = result.data;
    // If Fleet is the only source of chat eligibility, a failed/partial
    // response must not turn a vector or audio model into a chat route.
    const known = new Set(list(fleet?.models).filter(row => chatSupport(row) !== undefined).map(row => row?.id));
    if (cards.some(row => chatSupport(row) === undefined && !known.has(row?.id))) {
      throw new Error('missing Fleet classification');
    }
  }
  const models = mapModels(listing.data, fleet, previous);
  if (JSON.stringify(models).includes(key)) throw new Error('unsafe catalog');
  return models;
}

async function readHistory(origin, credentials, query, signal) {
  const key = await resolveKey(credentials);
  if (!key) return failure('credential');
  const text = (s, max = 256) => typeof s === 'string' && s.length > 0 && s.length <= max &&
    !/[\x00-\x1f\x7f]/.test(s) && !s.includes(key) ? s : null;
  const now = Date.now() / 1000;
  const from = cursor => cursor && cursor <= now + 30 ? Math.max(now - query.range, cursor) : now - query.range;
  const serviceSince = from(query.serviceSince);
  const root = await getHistory(origin, key, serviceSince, null, signal);
  if (root.error) return root;
  const service = serviceInfo(root.data, text, serviceSince, now);
  const resident = list(service.models).filter(m => m.state === 'resident' && m.id !== null);
  // Selection is an equality match against the CURRENT service snapshot. No
  // client-provided string is used to construct a model URL.
  const selected = resident.find(m => m.id === query.model) ?? resident[0];
  const result = {now, origin, service, id: selected?.id ?? null, model: null};
  if (!selected || signal.aborted) return result;
  const modelSince = from(selected.id === query.model ? query.modelSince : null);
  const snapshot = await getHistory(origin, key, modelSince, selected.id, signal);
  if (snapshot.error) result.modelError = snapshot.error;
  else result.model = modelInfo(snapshot.data, text, modelSince, now);
  return result;
}

// Project presence only. Even a masked preview stays on the Host.
function keyState(info) {
  if (info?.writable !== true) return 'keyReadOnly';
  if (info.configured === false) return 'keyMissing';
  if (info.configured !== true) return 'keyReadOnly';
  if (info.source === 'file') return 'keyStored';
  return ['env', 'project-env', 'user-env'].includes(info.source) ? 'keyEnvironment' : 'keyReadOnly';
}

export function apply(ctx, config = Config({})) {
  ctx.inject(['tools'], child => {
    installSubagentLimit(child, () => config.limitSubagents?.get() === true ? config.subagentLimit.get() : null);
  });
  let generation = 0;
  const restartSync = watchModels(ctx, () => config.autoSync?.get() === true ? monitorOrigin(config.ipAddress.get(), config.port.get()) : null,
    (origin, signal, previous) => loadCatalog(ctx.credentials, origin, signal, previous));
  let lifetime = new AbortController();
  ctx.on('loader/volatile-update', () => {
    lifetime.abort();
    lifetime = new AbortController();
  });
  ctx.effect(() => () => lifetime.abort());
  const service = {
    // Use the caller context supplied by Cordis so shared/non-owner peers
    // cannot use this monitor, even if their general RPC policy allows it.
    ctx, [Symbol.for('cordis.tracker')]: {associate: SERVICE, property: 'ctx'},
    async keyStatus() {
      if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') return failure('denied');
      try {
        const state = keyState(await ctx.credentials.describe(KEY_REF));
        return {state, generation};
      } catch { return failure('keyUnavailable'); }
    },
    async saveKey(input, signal) {
      if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') return failure('denied');
      const active = lifetime.signal;
      try {
        // ConfigEditor uses this same queue for address and provider changes.
        // Check the effective target *inside* it, not just on the settings page.
        return await ctx.get('hmr').runExclusive(async () => {
          const settings = ctx.get('settings');
          if (settings?.writable !== true) return failure('keyReadOnly');
          const rows = settings.describe({redactSecrets: true});
          const target = rows.find(row => row.ns === PACKAGE + ':radiance');
          const origin = monitorOrigin(config.ipAddress.get(), config.port.get());
          if (active.aborted || signal.aborted || !origin || origin !== input.origin ||
              target?.revision !== input.revision || monitorOrigin(target.value.ipAddress, target.value.port) !== origin ||
              input.generation !== generation) return failure('keyConflict');
          if (!canShareKey(rows, ctx.get('llm'), origin)) return failure('keyRouteConflict');
          const credentials = ctx.credentials;
          if (keyState(await credentials.describe(KEY_REF)) === 'keyReadOnly') return failure('keyReadOnly');
          if (active.aborted || signal.aborted) return failure('keyConflict');
          await credentials.set(KEY_REF, input.value);
          generation++;
          // Do not let an in-flight sync publish a catalog fetched with the old key.
          if (!active.aborted) restartSync();
          const saved = await credentials.resolve(KEY_REF);
          if (saved?.source !== 'file' || saved.value !== input.value || active.aborted) return failure('keyUnconfirmed');
          return {state: 'keySaved', generation};
        });
      } catch { return failure('keyUnconfirmed'); }
    },
    async history(query, signal) {
      if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') return failure('denied');
      try {
        const origin = monitorOrigin(config.ipAddress.get(), config.port.get());
        if (!origin) return failure('endpoint');
        const combined = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(7000)]);
        return await readHistory(origin, ctx.credentials, query, combined);
      } catch { return failure('invalid'); }
    },
  };
  service.typertRemote = {service, serviceKey: SERVICE, namespace: SERVICE};
  ctx.provide(SERVICE, service);
  ctx.typert.register({package: PACKAGE, face: 'host', schemas: [],
    model: {services: [], events: [], objects: []}, invocations: [descriptor, ...keyDescriptors]});
}
