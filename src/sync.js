import {AsyncLocalStorage} from 'node:async_hooks';
import {isDeepStrictEqual} from 'node:util';
import {PACKAGE} from './contract.js';

const path = ['providers', 'radiance'];
const ns = 'llm-pi-ai';
export const KEY_REF = 'RADIANCE_API_KEY';

// File-watcher reactivation runs inside HMR without a manager notification.
// Keep the working scope across fibers, but never share it between profiles.
const scopes = new WeakMap();
let importScope = AsyncLocalStorage.snapshot();

function document(settings) {
  return settings.describe({redactSecrets: true}).find(row => row.ns === ns);
}

function ownsRoute(llm) {
  const row = llm.listConfigurableProviders().find(r => r.provider === 'radiance');
  const active = llm.listProviders().some(r => r.id === 'radiance');
  if (row ? row.settingsNs !== ns || !isDeepStrictEqual(row.settingsPath, path) : active) {
    throw new Error('conflicting provider');
  }
  return active;
}

function matchesTarget(route, origin) {
  return route?.apiKeyEnv === KEY_REF && route.baseURL?.replace(/\/+$/, '') === origin + '/v1';
}

// Sync may be off or have failed after an address change. A previous route
// still resolves the same credential on its next request, even after restart.
export function canShareKey(rows, llm, origin) {
  const doc = rows.find(row => row.ns === ns);
  if (!doc?.value || !llm || doc.base?.providers?.radiance) return false;
  const route = doc.value.providers?.radiance;
  if (route && !matchesTarget(route, origin)) return false;
  for (const row of rows) {
    if (row.value?.apiKeyEnv === KEY_REF) return false;
    for (const [name, provider] of Object.entries(row.value?.providers ?? {})) {
      if (provider?.apiKeyEnv === KEY_REF && (row !== doc || name !== 'radiance')) return false;
    }
  }
  try { return ownsRoute(llm) === Boolean(route); }
  catch { return false; }
}

export async function syncOnce(settings, origin, signal, load, llm, editor) {
  const doc = document(settings);
  if (!doc || doc.revision == null) throw new Error('provider unavailable');
  if (doc.base?.providers?.radiance) throw new Error('inherited provider');
  if (llm) ownsRoute(llm);
  const route = doc.value.providers?.radiance;
  const baseURL = origin + '/v1';
  const matches = matchesTarget(route, origin);
  const previous = matches ? doc.user?.providers?.radiance?.models ?? route.models ?? [] : [];
  const models = await load(previous);
  signal.throwIfAborted();
  if (llm) ownsRoute(llm);
  if (models.length ? matches && isDeepStrictEqual(previous, models) : !route) return false;
  const entry = editor.entries().find(row => row.options.id === ns);
  if (!entry) throw new Error('provider unavailable');
  // A concurrent Save can be ahead of us in the HMR queue. Only the editor
  // callback runs after reconciliation, under the same lock as that Save.
  await editor.edit(entry, (raw, inherited) => {
    signal.throwIfAborted();
    if (settings.writable === false || document(settings)?.revision !== doc.revision ||
        inherited.providers?.radiance) throw new Error('configuration changed');
    if (llm) ownsRoute(llm);
    const providers = {...raw.providers};
    if (!models.length) delete providers.radiance;
    else if (matches) providers.radiance = {...providers.radiance, models};
    else providers.radiance = {
      apiKeyEnv: KEY_REF, api: 'openai-completions', baseURL, displayName: 'Radiance',
      compat: {supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: true,
        maxTokensField: 'max_tokens', thinkingFormat: 'openai'},
      models,
    };
    return {...raw, providers};
  });
  if (llm && !signal.aborted) {
    const current = document(settings)?.value.providers?.radiance;
    const active = ownsRoute(llm);
    const actual = active ? await llm.listModels('radiance') : [];
    const ids = rows => rows.map(row => row.id).sort();
    if (Boolean(current) !== Boolean(models.length) || active !== Boolean(models.length) ||
        !isDeepStrictEqual(ids(actual), ids(models))) throw new Error('route refresh failed');
  }
  return true;
}

// A generation owns one read and schedules its successor only after it settles.
// Defer activation so volatile updates finish committing before reading settings.
export function watchModels(ctx, getOrigin, load) {
  let lifetime, timer, blocked = false;
  const profile = ctx.get('profileContext') ?? ctx;
  let run = scopes.get(profile) ?? importScope ?? AsyncLocalStorage.snapshot();
  importScope = undefined;
  scopes.set(profile, run);
  // Even the import can run inside HMR. Only our own completed activation
  // supplies a replacement scope; unrelated changes must not trigger reads.
  const unsubscribe = ctx.on('plugin-manager/operation', op => {
    if (op.phase !== 'settled' || op.stage !== 'enable' || op.application !== 'applied' ||
        !op.target || (op.target !== PACKAGE && op.target !== ctx.fiber?.entry?.id)) return;
    unsubscribe();
    run = AsyncLocalStorage.snapshot();
    scopes.set(profile, run);
    if (blocked) restart();
  });
  function stop() {
    blocked = false;
    clearTimeout(timer);
    lifetime?.abort();
  }
  function restart() {
    stop();
    const origin = getOrigin();
    if (!origin) return;
    lifetime = new AbortController();
    const {signal} = lifetime;
    let warned = false;
    async function tick() {
      if (signal.aborted) return;
      blocked = false;
      let pendingScope;
      try {
        const settings = ctx.get('settings');
        if (!settings || settings.writable === false) throw new Error('settings unavailable');
        const editor = ctx.get('configEditor');
        // Pick up completion during a read. Once admitted to the editor, never
        // replay a write or a failed validation on a manager notification.
        const scopedEditor = {
          entries: () => editor.entries(),
          edit(entry, change) {
            pendingScope = run;
            return run(() => editor.edit(entry, (raw, inherited) => {
              pendingScope = undefined;
              return change(raw, inherited);
            }));
          },
        };
        const changed = await syncOnce(settings, origin, signal, previous => load(origin, signal, previous),
          ctx.get('llm'), scopedEditor);
        if (changed && !signal.aborted) ctx.emit('llm/models-updated', 'radiance');
        warned = false;
      } catch {
        if (signal.aborted) return;
        // Completion can race the rejection, or arrive after this catch.
        if (pendingScope && pendingScope !== run) return restart();
        blocked = Boolean(pendingScope);
        if (!warned) {
          warned = true;
          ctx.logger.warn('Radiance model sync failed; retrying in 30 seconds.');
        }
      } finally {
        if (!signal.aborted) timer = setTimeout(() => run(tick), 30000).unref();
      }
    }
    timer = setTimeout(() => run(tick), 0).unref();
  }
  ctx.on('loader/volatile-update', paths => {
    if (paths?.length && paths.every(([key]) => key === 'limitSubagents' || key === 'subagentLimit')) return;
    restart();
  });
  ctx.effect(() => stop);
  restart();
  return restart;
}
