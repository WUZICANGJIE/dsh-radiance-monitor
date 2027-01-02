// The lifetime of all samples, cursors and timers is one mounted page effect.
function firstAtOrAfter(rows, start) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid][0] < start) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function mergeRows(old, fresh, start) {
  // Previous rows come from mergeRows and are already time-ordered.
  // Clip expired samples with binary search and append the fresh delta
  // without mutating the displayed frame.
  let lo = old.length ? firstAtOrAfter(old, start) : 0;
  let oldEnd = old.length;
  let last = lo < oldEnd ? old[oldEnd - 1][0] : -Infinity;
  const tail = [];
  for (let i = 0; i < fresh.length; i++) {
    const row = fresh[i];
    const at = row[0];
    if (!(at >= start)) continue;
    if (at < last) return mergeUnsorted(old, fresh, start);
    if (at === last) {
      if (tail.length) tail[tail.length - 1] = row;
      else { oldEnd--; tail.push(row); }
    } else tail.push(row);
    last = at;
  }
  const total = (oldEnd - lo) + tail.length;
  if (total > 20000) {
    if (tail.length >= 20000) return tail.slice(-20000);
    lo += total - 20000;
  }
  if (!tail.length && lo === 0 && oldEnd === old.length) return old;
  if (lo >= oldEnd) return tail;
  const rows = old.slice(lo, oldEnd);
  for (let i = 0; i < tail.length; i++) rows.push(tail[i]);
  return rows;
}

function mergeUnsorted(old, fresh, start) {
  const unique = new Map();
  for (const batch of [old, fresh]) {
    for (const row of batch) if (row[0] >= start) unique.set(row[0], row);
  }
  return [...unique.values()].sort((a, b) => a[0] - b[0]).slice(-20000);
}

function sameCardOrder(a, b) {
  const left = a ?? [], right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) if (left[i].card !== right[i].card) return false;
  return true;
}

function mergeRecent(oldRecent, freshRecent, start) {
  if (freshRecent === null) return null;
  if (!oldRecent?.length && !freshRecent?.length) return [];
  const completed = new Map();
  if (oldRecent) for (const r of oldRecent) if (r.at >= start) completed.set(`${r.at}:${r.id}`, r);
  if (freshRecent) for (const r of freshRecent) if (r.at >= start) completed.set(`${r.at}:${r.id}`, r);
  return [...completed.values()].sort((a, b) => b.at - a.at).slice(0, 10);
}

export function mergeHistory(previous, next, range) {
  const {service, model} = next;
  const previousService = previous?.service;
  const previousModel = previous?.model;
  const reset = previous && (next.now < previous.now || next.now - previous.now >= range ||
    (service.uptime != null && previousService.uptime != null && service.uptime < previousService.uptime));
  const sameCards = sameCardOrder(service.cards, previousService?.cards);
  const sameModel = !reset && previousModel && next.id === previous.id &&
    (!model?.started_at || !previousModel.started_at || previousModel.started_at === model.started_at);
  const end = Math.max(next.now, service.rows.at(-1)?.[0] ?? 0, model?.rows.at(-1)?.[0] ?? 0);
  const start = end - range;
  const joined = {
    ...next, end, start,
    service: {...service, rows: mergeRows(!reset && sameCards ? previousService?.rows ?? [] : [], service.rows, start)},
  };
  if (model) {
    const history = sameModel ? previousModel : null;
    joined.model = {
      ...model, rows: mergeRows(history?.rows ?? [], model.rows, start),
      recent: mergeRecent(history?.recent, model.recent, start),
    };
  }
  return joined;
}

// Do not forward exception messages or mistake local setup failures for an
// offline Host. Only the gateway's public error codes cross this boundary.
export async function readSample(request, query, signal) {
  try {
    const reply = await request(query, signal);
    if (reply.ok) return reply.value;
    switch (reply.error?.code) {
      case 'remote-access/denied': return {error: 'denied'};
      case 'gateway/service-unavailable':
      case 'gateway/definition-unavailable':
      case 'gateway/invocation-unavailable':
      case 'gateway/method-unavailable': return {error: 'endpoint'};
      default: return {error: 'connection'};
    }
  } catch { return {error: 'client'}; }
}

// Keep the display snapshot separate from the requested controls. A failed
// switch must never relabel the last good series with the requested window.
export function panelResult(previous, next, range, selection) {
  const {view, error} = next;
  const last = previous.snapshot;
  const modelError = !error && view?.modelError;
  const retain = modelError && last?.view.model && last.view.id === view.id &&
    view.now >= last.view.now &&
    !(view.service.uptime != null && last.view.service.uptime != null && view.service.uptime < last.view.service.uptime);
  const snapshot = view && !error && !retain ? {view, range, selection} : last;
  return {snapshot, range, selection, error: error || modelError || null, partial: !!modelError};
}

export function panelDisplay(result, range, selection, delayed = false) {
  const {snapshot} = result;
  const loading = result.range !== range || result.selection !== selection;
  // The first resident was chosen automatically (selection === null). If
  // the user picks it explicitly after a failed switch, its frame is valid.
  const requestedId = selection?.id ?? selection;
  const switching = !!snapshot && snapshot.selection !== selection && snapshot.view.id !== requestedId;
  return {
    view: snapshot?.view, loading, switching, showLoading: loading && (!snapshot || switching || delayed || !!result.error),
    displayedRange: switching ? range : snapshot?.range ?? range,
    failure: loading ? null : result.error, partial: !loading && result.partial,
  };
}

export function watchHistory({doc, win, range, model, request, publish, lifetime, origin}) {
  let view = null;
  let timer = null;
  let pending = null;
  let rebase = true;
  let active = true;

  async function tick() {
    if (!active || pending || doc.visibilityState !== 'visible') return;
    const controller = new AbortController();
    pending = controller;
    const query = {
      range, model: view?.id ?? model,
      serviceSince: rebase ? null : view?.service.rows.at(-1)?.[0] ?? null,
      modelSince: rebase ? null : view?.model?.rows.at(-1)?.[0] ?? null,
    };
    const next = await readSample(request, query, controller.signal);
    if (controller !== pending || !active) return;
    pending = null;
    if (doc.visibilityState !== 'visible') return;
    if (next?.service && next.origin !== origin) {
      // A config change may reach the Host before the Client graph. Never
      // merge samples from different servers.
      rebase = true;
      publish({view, error: 'endpoint'});
    } else if (next?.service) {
      // Re-read the window after an outage. On a restart, throw out the old
      // epoch even if the model id stayed the same.
      view = mergeHistory(rebase ? null : view, next, range);
      rebase = false;
      publish({view, error: null});
    } else {
      rebase = true;
      publish({view, error: next?.error ?? 'invalid'});
    }
  }
  function pause() {
    if (timer !== null) win.clearInterval(timer);
    timer = null;
    pending?.abort();
    pending = null;
    rebase = true;
  }
  function sync() {
    if (doc.visibilityState !== 'visible') return pause();
    if (!active || timer !== null) return;
    timer = win.setInterval(tick, 2000);
    void tick();
  }
  function dispose() {
    active = false;
    pause();
    view = null;
    doc.removeEventListener('visibilitychange', sync);
    win.removeEventListener('pagehide', pause);
    win.removeEventListener('pageshow', sync);
    lifetime.removeEventListener('abort', dispose);
  }
  if (origin && !lifetime.aborted) {
    doc.addEventListener('visibilitychange', sync);
    win.addEventListener('pagehide', pause);
    win.addEventListener('pageshow', sync);
    lifetime.addEventListener('abort', dispose, {once: true});
    sync();
  }
  return dispose;
}

const DONE_STATES = new Set(['done', 'finished', 'cancelled', 'failed']);

export function requestRows(model) {
  const live = model?.requests ?? [];
  const recent = model?.recent ?? [];
  const active = [], completed = [];
  const ids = live.length ? new Set() : null;
  for (const r of live) {
    if (r.id !== null) ids.add(r.id);
    if (!DONE_STATES.has(r.state)) active.push(r);
    else if (completed.length < 6) {
      const match = r.id !== null ? recent.find(h => h.id === r.id) : null;
      completed.push({...r, at: match?.at ?? null});
    }
  }
  for (const r of recent) {
    if (completed.length >= 6) break;
    if (!ids?.has(r.id)) completed.push(r);
  }
  return {active, completed};
}
