// The lifetime of all samples, cursors and timers is one mounted page effect.
function mergeRows(old, fresh, start) {
  // Polls normally append in time order, possibly repeating the cursor.
  // Keep the last value at each timestamp without mutating the displayed frame.
  const rows = new Array(old.length + fresh.length);
  let size = 0, last;
  for (const batch of [old, fresh]) {
    for (const row of batch) {
      const at = row[0];
      if (!(at >= start)) continue;
      if (at < last) return mergeUnsorted(old, fresh, start);
      if (at === last) size--;
      rows[size++] = row;
      last = at;
    }
  }
  rows.length = size;
  return size > 20000 ? rows.slice(-20000) : rows;
}

function mergeUnsorted(old, fresh, start) {
  const unique = new Map();
  for (const batch of [old, fresh]) {
    for (const row of batch) if (row[0] >= start) unique.set(row[0], row);
  }
  return [...unique.values()].sort((a, b) => a[0] - b[0]).slice(-20000);
}

export function mergeHistory(previous, next, range) {
  const {service, model} = next;
  const previousService = previous?.service;
  const previousModel = previous?.model;
  const reset = previous && (next.now < previous.now || next.now - previous.now >= range ||
    (service.uptime != null && previousService.uptime != null && service.uptime < previousService.uptime));
  const sameCards = (service.cards ?? []).map(c => c.card).join() ===
    (previousService?.cards ?? []).map(c => c.card).join();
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
    const completed = new Map();
    for (const r of [...history?.recent ?? [], ...model.recent ?? []]) {
      if (r.at >= start) completed.set(`${r.at}:${r.id}`, r);
    }
    joined.model = {
      ...model, rows: mergeRows(history?.rows ?? [], model.rows, start),
      recent: model.recent === null ? null : [...completed.values()].sort((a, b) => b.at - a.at).slice(0, 10),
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

export function requestRows(model) {
  const live = model?.requests ?? [];
  const done = new Set(['done', 'finished', 'cancelled', 'failed']);
  const active = live.filter(r => !done.has(r.state));
  const justFinished = live.filter(r => done.has(r.state));
  const recent = model?.recent ?? [];
  const ids = new Set(live.map(r => r.id).filter(id => id !== null));
  const completed = [
    ...justFinished.map(r => ({...r, at: recent.find(h => h.id !== null && r.id === h.id)?.at ?? null})),
    ...recent.filter(r => !ids.has(r.id)),
  ].slice(0, 6);
  return {active, completed};
}
