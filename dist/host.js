import Schema from '@deepseek-ai/schemastery';
import {installSubagentLimit} from './subagents.js';
import {chatSupport, mapModels} from './catalog.js';
import {KEY_REF, canShareKey, watchModels} from './sync.js';
import {PACKAGE, SERVICE, DEFAULT_IP, DEFAULT_PORT, PRIVATE_IP, KEY_PATTERN, monitorOrigin, descriptor, keyDescriptors} from './contract.js';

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
function fields(obj, names) {
  const out = {};
  for (let i = 0; i < names.length; i++) out[names[i]] = number(obj?.[names[i]]);
  return out;
}
const failure = reason => ({error: reason});
const MAX_BODY = 32 * 1024 * 1024;
const REQUEST_ID = /^\d{1,24}$/;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const REQUEST_STATES = new Set(['waiting', 'queued', 'prefill', 'decode', 'running', 'done', 'finished', 'cancelled', 'failed']);
const ENV_KEY_SOURCES = new Set(['env', 'project-env', 'user-env']);
const MODEL_FIELDS = ['in_flight', 'waiting', 'max_num_seqs'];
const CARD_FIELDS = ['card', 'vram_bytes', 'free_bytes', 'busy', 'temp_c', 'power_w'];
const HOST_FIELDS = ['held_bytes', 'budget_bytes'];
const LIVE_FIELDS = ['started_at', 'decode_tps', 'prefill_tps', 'running', 'waiting', 'max_num_seqs',
  'kv_bytes_used', 'kv_bytes_total', 'kv_tokens_used', 'kv_tokens_total', 'kv_tokens_cached',
  'prefix_hit_rate', 'draft_accept'];
const DRAFT_FIELDS = ['accepted', 'reached', 'rate'];
const MODEL_SERIES = ['decode', 'prefill', 'running', 'waiting', 'kvUsed', 'hit', 'accept', 'tokStep'];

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
    const raw = chunks.length === 1
      ? Buffer.from(chunks[0].buffer, chunks[0].byteOffset, chunks[0].byteLength).toString('utf8')
      : Buffer.concat(chunks, bytes).toString('utf8');
    const data = JSON.parse(raw);
    return {data};
  } catch {
    return failure(signal.aborted ? 'timeout' : response ? 'invalid' : 'offline');
  }
}

// Store only numeric time series in the view. Keep each null in its original
// position; filtering a column on its own would shift the rest of the samples.
function series(data, names, since, now) {
  const t = list(data.t);
  const limit = now + 30;
  if (!t.length || since > limit) return [];
  const width = names.length;
  const columns = new Array(width);
  for (let j = 0; j < width; j++) columns[j] = list(data.c?.[names[j]]);
  const rows = [];
  for (let i = Math.max(0, t.length - 20000); i < t.length; i++) {
    const at = t[i];
    if (Number.isFinite(at) && at >= since && at <= limit) {
      const row = new Array(width + 1);
      row[0] = at;
      for (let j = 0; j < width; j++) {
        const value = columns[j][i];
        row[j + 1] = Number.isFinite(value) && value >= 0 ? value : null;
      }
      rows.push(row);
    }
  }
  return rows;
}

function serviceInfo(data, text, since, now) {
  const live = data.live;
  const models = list(live?.models).filter(record).map(m => ({
    id: text(m.id), state: text(m.state, 32), pinned: typeof m.pinned === 'boolean' ? m.pinned : null,
    ...fields(m, MODEL_FIELDS),
  }));
  const cards = list(live?.cards).filter(record).map(c => ({
    ...fields(c, CARD_FIELDS),
    name: text(c.name, 128),
  }));
  const names = cards.map(c => Number.isSafeInteger(c.card) ? 'busy' + c.card : '');
  return {
    version: text(live?.version, 40), uptime: number(live?.uptime_s),
    host: fields(live?.host, HOST_FIELDS),
    cards: Array.isArray(live?.cards) ? cards : null,
    models: Array.isArray(live?.models) ? models : null,
    rows: series(data, names, since, now),
  };
}

function requestInfo(row, live, text) {
  // Only numerical request identifiers. No prompts, file paths, job payloads,
  // or untrusted request metadata are part of this interface.
  const rawId = String(row.id);
  const id = REQUEST_ID.test(rawId) ? text(rawId, 24) : null;
  const state = REQUEST_STATES.has(row.state) ? row.state : null;
  const at = !live ? number(row.at) : null;
  return {id, tps: number(row.tps), state: live ? state : 'done',
    at: at !== null ? at / 1000 : null};
}

// Keep a stable top ten even for unordered replies. Project only the winners.
function recentRequests(rows, text, since, now) {
  const latest = [];
  const minMs = since * 1000, maxMs = (now + 30) * 1000;
  for (const row of list(rows)) {
    if (!record(row)) continue;
    const at = number(row.at);
    if (at === null || at < minMs || at > maxMs) continue;
    if (latest.length === 10 && at <= latest[9].at) continue;
    let i = latest.length;
    while (i > 0 && latest[i - 1].at < at) i--;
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
    ...fields(live, LIVE_FIELDS),
    requests: Array.isArray(live?.requests) ? requests : null,
    recent: Array.isArray(data.requests) ? recent : null,
    draft: list(live?.draft_positions).map(p => fields(p, DRAFT_FIELDS)),
    rows: series(data, MODEL_SERIES, since, now),
  };
}

async function resolveKey(credentials) {
  try {
    const key = (await credentials.resolve(KEY_REF))?.value?.trim();
    return key && KEY_PATTERN.test(key) ? key : null;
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
  const unclassified = [];
  let needFleet = false;
  for (const row of cards) {
    if (chatSupport(row) === undefined) {
      unclassified.push(row);
      needFleet = true;
    } else if (row?.state === 'cold' || !row?.max_model_len ||
        (row.capabilities?.reasoning && !Array.isArray(row.capabilities.reasoning_efforts))) {
      needFleet = true;
    }
  }
  let fleet;
  if (needFleet) {
    const result = await getJSON(new URL('/admin/fleet', origin), key, signal);
    fleet = result.data;
    // If Fleet is the only source of chat eligibility, a failed/partial
    // response must not turn a vector or audio model into a chat route.
    if (unclassified.length) {
      const known = new Set();
      for (const row of list(fleet?.models)) {
        if (chatSupport(row) !== undefined) known.add(row?.id);
      }
      if (unclassified.some(row => !known.has(row?.id))) {
        throw new Error('missing Fleet classification');
      }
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
    !CONTROL_CHARS.test(s) && !s.includes(key) ? s : null;
  const now = Date.now() / 1000;
  const from = cursor => cursor && cursor <= now + 30 ? Math.max(now - query.range, cursor) : now - query.range;
  const serviceSince = from(query.serviceSince);
  const root = await getHistory(origin, key, serviceSince, null, signal);
  if (root.error) return root;
  const service = serviceInfo(root.data, text, serviceSince, now);
  // Selection is an equality match against the CURRENT service snapshot. No
  // client-provided string is used to construct a model URL.
  let selected;
  for (const m of list(service.models)) {
    if (m.state !== 'resident' || m.id === null) continue;
    if (m.id === query.model) { selected = m; break; }
    selected ??= m;
  }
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
  return ENV_KEY_SOURCES.has(info.source) ? 'keyEnvironment' : 'keyReadOnly';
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
