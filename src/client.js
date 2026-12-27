// This source is assembled inside the ModuleLoader factory by build.mjs.
function createPlugin(React, css, labels, Switch) {
  const h = React.createElement;
  const {useState, useMemo, useEffect, useId} = React;
  const panel = PACKAGE + ':radiance';
  const stamp = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', second: '2-digit'});
  const time = n => stamp.format(new Date(n * 1000));
  const decimals = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
  const tenths = new Intl.NumberFormat('en-US', {minimumFractionDigits: 1, maximumFractionDigits: 1});
  const compact = locale => new Intl.NumberFormat(locale, {notation: 'compact', maximumFractionDigits: 1});
  const small = {en: compact('en-US'), 'zh-CN': compact('zh-CN')};
  const binary = 1024 ** 3;
  const valid = Number.isFinite;
  const wrap = (className, ...children) => h('div', {className}, ...children);
  const span = (className, ...children) => h('span', {className}, ...children);
  const pathIcon = (d, size = 16) => h('svg', {width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true}, h('path', {d}));

  function Icon({size}) {
    return pathIcon('M5 4h14a2.5 2.5 0 0 1 2.5 2.5v11A2.5 2.5 0 0 1 19 20H5a2.5 2.5 0 0 1-2.5-2.5v-11A2.5 2.5 0 0 1 5 4ZM5.5 13H8l2.5-5 3 8 2.5-5 1 2h1.5', size);
  }

  function Settings({view, useRadianceConfig, useRemoteAccess, save, t}) {
    const source = useRadianceConfig(s => s);
    const allowed = useRemoteAccess('settings/mutate');
    const [draft, setDraft] = useState(null);
    const [feedback, setFeedback] = useState(null);
    const submitting = React.useRef(false);
    const alertId = useId();
    const syncHintId = useId();
    if (view !== 'page' || !allowed) return null;
    if (source.status === 'unavailable') return h('div', {lang: t('lang'), role: 'status'}, t('settingsUnavailable'));
    const ready = source.status === 'ready' && source.value != null;
    const busy = feedback === 'saving';
    const locked = !ready || !source.writable || busy;
    const current = {ipAddress: source.value?.ipAddress ?? '', port: String(source.value?.port ?? ''),
      autoSync: source.value?.autoSync === true && monitorOrigin(source.value.ipAddress, source.value.port) !== null,
      revision: source.revision};
    const values = draft ?? current;
    const address = parseAddress(values.ipAddress, values.port);
    const changed = values.ipAddress !== current.ipAddress || values.port !== current.port || values.autoSync !== current.autoSync;
    const error = ready && !source.writable ? 'readOnly' : feedback && !busy && feedback !== 'saved' ? feedback : null;
    function field(name, problem) {
      return h('label', null, t(name), h('input', {
        type: 'text', inputMode: name === 'port' ? 'numeric' : 'decimal', value: values[name], disabled: locked,
        autoComplete: 'off', spellCheck: false, 'aria-invalid': error === problem,
        'aria-describedby': error === problem ? alertId : undefined,
        onChange: e => { setDraft({...values, [name]: e.target.value}); setFeedback(null); },
      }));
    }
    async function submit(event) {
      event.preventDefault();
      if (locked || !changed || submitting.current) return;
      if (address.error) { setFeedback(address.error); return; }
      submitting.current = true;
      setFeedback('saving');
      try {
        const result = await save(values.revision, {...address, autoSync: values.autoSync});
        if (result === 'saved' || result === 'addressConflict') setDraft(null);
        setFeedback(result);
      } finally { submitting.current = false; }
    }
    return h('form', {className: 'rd24-connection', lang: t('lang'), onSubmit: submit},
      h('style', null, css),
      wrap('rd24-fields', field('ipAddress', 'invalidIp'), field('port', 'invalidPort'),
        h('button', {type: 'submit', disabled: locked || !changed, 'aria-live': 'polite'},
          t(busy ? 'saving' : feedback === 'saved' ? 'saved' : 'save')),
        wrap('rd24-sync',
          h('label', null, t('autoSync'), h(Switch, {
            label: t('autoSync'), describedBy: syncHintId,
            checked: values.autoSync && !address.error, disabled: locked || !!address.error,
            onChange: autoSync => { setDraft({...values, autoSync}); setFeedback(null); },
          })),
          h('div', {id: syncHintId}, t('autoSyncHint'))),
        error && h('span', {role: 'alert', id: alertId}, t(error))));
  }

  function components(ctx, t, lifetime, leave) {
    const num = (n, suffix = '') => valid(n) ? decimals.format(n) + suffix : t('na');
    const metric = n => valid(n) ? tenths.format(n) : t('na');
    const percent = n => valid(n) ? metric(n * 100) + '%' : t('na');
    const frac = (a, b) => valid(a) && valid(b) && b > 0 ? a / b : null;
    const units = (a, b) => `${metric(valid(a) ? a / binary : null)} / ${metric(valid(b) ? b / binary : null)} ${t('gib')}`;
    const clock = n => valid(n) ? time(n) : t('na');
    function duration(value) {
      if (!valid(value)) return t('na');
      const day = Math.floor(value / 86400), hour = Math.floor(value / 3600) % 24;
      const min = Math.floor(value / 60) % 60;
      if (day) return `${day}${t('days')} ${hour}${t('hours')} ${min}${t('minutes')}`;
      if (hour) return `${hour}${t('hours')} ${min}${t('minutes')}`;
      return min ? `${min}${t('minutes')}` : `<1${t('minutes')}`;
    }
    function Card({title, children}) {
      return h('section', {className: 'rd-card rd-section-' + title}, h('h3', null, t(title)), children);
    }
    function Meter({label, value, ratio, trend}) {
      return wrap('rd-meter', wrap('rd-pair', span('rd-muted', label), trend != null && h(Spark, {line: trend}), h('b', null, value)),
        wrap('rd-track', valid(ratio) && h('div', {style: {width: Math.min(100, Math.max(0, ratio * 100)) + '%'}})));
    }
    function Spark({line}) {
      return h('svg', {'aria-hidden': true, className: 'rd-spark', viewBox: '0 -6 1000 112', preserveAspectRatio: 'none'},
        line && h('path', {d: line, fill: 'none', stroke: 'currentColor', strokeWidth: 1.35,
          vectorEffect: 'non-scaling-stroke', strokeLinejoin: 'round', strokeLinecap: 'round'}));
    }
    function Stat({title, value, trend, unit}) {
      return wrap('rd-stat', span('rd-muted', t(title)), wrap('rd-stat-line', h('strong', {title: value}, value),
        unit && span('rd-muted', value === t('na') ? '' : unit),
        trend != null && h(Spark, {line: trend})));
    }

    function Chart({view, name, column, current, stale}) {
      // DSH re-renders the slot on locale changes but keeps its bound t stable.
      const lang = t('lang');
      const rate = n => n >= 1000000 ? small[lang].format(n) : metric(n);
      const {start, end} = view;
      const rows = view.model?.rows ?? [];
      const graph = useMemo(() => plot(rows, column, start, end, 360), [rows, column, start, end]);
      const [cursor, setCursor] = useState(null);
      const paint = 'rd-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
      const hit = cursorHit(rows, column, start, end, cursor);
      const pointer = graph.line && cursor?.ratio != null;
      const pos = pointer ? cursor.ratio * 100 : hit ? graph.x(hit[0]) / 10 : null;
      const speed = hit ? hit[column] : pointer ? null : current;
      const readout = hit ? clock(hit[0]) : pointer ? t('gap') : null;
      const onMove = event => {
        const box = event.currentTarget.getBoundingClientRect();
        if (box.width > 0) setCursor({ratio: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))});
      };
      const endPointer = () => setCursor(previous => previous?.ratio != null ? null : previous);
      const onKey = event => {
        if (!['ArrowLeft', 'ArrowRight', 'End', 'Home', 'Escape'].includes(event.key)) return;
        event.preventDefault();
        setCursor(moveCursor(rows, column, start, end, cursor, event.key));
      };
      // Cursor updates only change the readout and crosshair, not the SVG or axes.
      const {summary, yAxis, svg, xAxis} = useMemo(() => {
        const label = n => n >= 1000 ? small[lang].format(n) : num(n);
        const ago = seconds => '−' + (seconds >= 60 ? Math.floor(seconds / 60) + t('minutes') : '') +
          (seconds % 60 ? seconds % 60 + t('seconds') : '');
        const windowSeconds = Math.round(end - start);
        return {
          summary: span('rd-summary', t('average'), h('b', {title: num(graph.mean)}, rate(graph.mean)),
            t('peak'), h('b', {title: num(graph.peak)}, rate(graph.peak))),
          yAxis: wrap('rd-y', ...[graph.max, graph.max / 2, 0].map((n, index) => h('span', {key: index}, label(n)))),
          svg: h('svg', {viewBox: '0 0 1000 100', preserveAspectRatio: 'none', 'aria-hidden': true},
            h('defs', null, h('linearGradient', {id: paint, x1: '0%', y1: '0%', x2: '0%', y2: '100%'},
              h('stop', {offset: '0%', stopColor: 'currentColor', stopOpacity: .13}),
              h('stop', {offset: '100%', stopColor: 'currentColor', stopOpacity: 0}))),
            h('path', {d: 'M0 0H1000M0 50H1000M0 100H1000', className: 'rd-gridline', vectorEffect: 'non-scaling-stroke'}),
            graph.line && h('path', {d: graph.area, fill: `url(#${paint})`}),
            graph.line && h('path', {d: graph.line, stroke: 'currentColor', fill: 'none', strokeWidth: 1.7,
              strokeLinejoin: 'round', strokeLinecap: 'round', vectorEffect: 'non-scaling-stroke'})),
          xAxis: wrap('rd-x', h('span', {title: time(start)}, stale ? time(start) : ago(windowSeconds)),
            h('span', {title: time((start + end) / 2)}, stale ? time((start + end) / 2) : ago(windowSeconds / 2)),
            h('span', {title: time(end)}, stale ? time(end) : t('now'))),
        };
      }, [graph, paint, start, end, stale, lang]);
      return h('section', {className: 'rd-card rd-chart rd-' + name},
        wrap('rd-pair', h('h3', null, span('rd-dot'), t(name)),
          span('rd-readout', readout)),
        wrap('rd-chart-meta', wrap('rd-current', h('strong', {title: num(speed)}, rate(speed)), span('rd-muted', t('speed'))),
          summary),
        wrap('rd-graph', yAxis,
          h('div', {className: 'rd-plot', tabIndex: graph.line ? 0 : undefined, onPointerMove: graph.line ? onMove : undefined,
            onPointerLeave: endPointer, onPointerCancel: endPointer, onBlur: () => setCursor(null), onKeyDown: graph.line ? onKey : undefined,
            role: 'img', 'aria-label': t('chartLabel', {name: t(name), value: num(speed), unit: t('speed'),
              hint: readout ?? t(graph.line ? 'inspect' : 'noHistory')})},
            svg,
            !graph.line && span('rd-nopoints', t('noHistory')),
            pos !== null && h('div', {className: 'rd-cross', style: {left: pos + '%'}},
              hit && h('i', {style: {top: graph.y(hit[column]) + '%'}}))),
          xAxis));
    }

    function Hardware({view}) {
      const {cards, host} = view.service;
      const trends = useMemo(() => cards?.length
        ? sparklines(view.service.rows ?? [], 1, view.start, view.end, cards.map(() => 1)) : [], [view]);
      return h(Card, {title: 'hardware'},
        !cards ? span('rd-muted', t('na')) : !cards.length ? span('rd-muted', t('noGpu')) : cards.map((c, i) => {
          const used = valid(c.free_bytes) && valid(c.vram_bytes) && c.free_bytes <= c.vram_bytes ? c.vram_bytes - c.free_bytes : null;
          return h('div', {className: 'rd-gpu', key: i},
            wrap('rd-device', span('rd-chip', t('gpu'), ' ', num(c.card)), h('b', null, c.name ?? t('na'))),
            wrap('rd-stats',
              h(Stat, {title: 'busy', value: percent(c.busy), trend: trends[i]}),
              h(Stat, {title: 'temperature', value: metric(c.temp_c), unit: '°C'}),
              h(Stat, {title: 'power', value: metric(c.power_w), unit: 'W'})),
            h(Meter, {label: t('vram'), value: units(used, c.vram_bytes), ratio: frac(used, c.vram_bytes)}));
        }),
        h(Meter, {label: t('ram'), value: units(host.held_bytes, host.budget_bytes), ratio: frac(host.held_bytes, host.budget_bytes)}));
    }

    function Workload({view, trends}) {
      const m = view.model;
      return h(Card, {title: 'workload'},
        wrap('rd-stats', h(Stat, {title: 'running', value: num(m?.running), trend: trends[0]}),
          h(Stat, {title: 'waiting', value: num(m?.waiting), trend: trends[1]}),
          h(Stat, {title: 'limit', value: num(m?.max_num_seqs)})),
        h(Meter, {label: t('kv'), value: units(m?.kv_bytes_used, m?.kv_bytes_total), ratio: frac(m?.kv_bytes_used, m?.kv_bytes_total),
          trend: trends[2]}),
        h(Meter, {label: t('kvTokens'), value: `${num(m?.kv_tokens_used)} / ${num(m?.kv_tokens_total)}`,
          ratio: frac(m?.kv_tokens_used, m?.kv_tokens_total)}),
        wrap('rd-stats rd-two',
          h(Stat, {title: 'prefix', value: percent(m?.prefix_hit_rate), trend: trends[3]}),
          h(Stat, {title: 'cached', value: num(m?.kv_tokens_cached)})));
    }

    function Speculation({view, trends}) {
      const m = view.model;
      return h(Card, {title: 'spec'},
        wrap('rd-stats rd-two',
          h(Stat, {title: 'acceptance', value: percent(m?.draft_accept), trend: trends[4]}),
          h(Stat, {title: 'perStep', value: metric(m?.rows.at(-1)?.[8]), trend: trends[5]})),
        m?.draft.length ? h('div', {className: 'rd-table-window', role: 'region', 'aria-label': t('spec')},
          h('table', null,
            h('thead', null, h('tr', null, ...['position', 'accepted', 'rate'].map(k => h('th', {key: k}, t(k))))),
            h('tbody', {tabIndex: m.draft.length > 6 ? 0 : undefined}, ...m.draft.map((p, i) => h('tr', {key: i},
              h('td', null, i + 1), h('td', null, `${num(p.accepted)} / ${num(p.reached)}`),
              h('td', null, wrap('rd-rate', wrap('rd-track', valid(p.rate) && h('div', {style: {width: Math.min(p.rate * 100, 100) + '%'}})), percent(p.rate)))))))) : null);
    }

    function stateLabel(state) {
      if (state == null) return t('na');
      // Preserve new server codes verbatim, never look them up as arbitrary UI keys.
      const key = 'status.' + state;
      return Object.hasOwn(labels.en, key) ? t(key) : state;
    }

    function Requests({view}) {
      const {active, completed} = requestRows(view.model);
      function table(label, rows, current) {
        const missing = current ? view.model?.requests == null : view.model?.recent == null;
        return h('div', {className: 'rd-requests'}, h('h4', null, t(label)),
          h('div', {className: 'rd-table-window', role: 'region', 'aria-label': t(label)},
            h('table', null,
              h('thead', null, h('tr', null, ...['request', current ? 'state' : 'finishedAt', 'speed'].map(k => h('th', {key: k}, t(k))))),
              h('tbody', {tabIndex: rows.length > (current ? 2 : 3) ? 0 : undefined}, !rows.length ? h('tr', null, h('td', {colSpan: 3, className: 'rd-muted'},
                missing ? t('na') : t(current ? 'noRequests' : 'noRecent'))) : rows.map((r, i) => h('tr', {key: `${r.id ?? i}:${r.at ?? ''}`},
                h('td', {title: r.id ?? undefined}, r.id === null ? t('na') : '#' + r.id),
                h('td', null, current ? stateLabel(r.state) : clock(r.at)), h('td', null, h('b', null, metric(r.tps)))))))));
      }
      return h(Card, {title: 'requests'}, table('active', active, true), table('finished', completed, false));
    }

    function Models({models}) {
      return h(Card, {title: 'models'},
        !models?.length ? span('rd-muted', !models ? t('na') : t('noModel')) :
          h('div', {className: 'rd-models'}, h('table', null,
            h('thead', null, h('tr', null, ...['model', 'state', 'inFlight', 'waiting', 'limit'].map(k => h('th', {key: k}, t(k))))),
            h('tbody', null, ...models.map((m, i) => h('tr', {key: i}, h('td', null, m.id ?? t('na')),
              h('td', null, stateLabel(m.state), m.pinned && ' · ' + t('pinned')),
              h('td', null, num(m.in_flight)), h('td', null, num(m.waiting)), h('td', null, num(m.max_num_seqs))))))));
    }

    function Dashboard({origin, selected}) {
      const [range, setRange] = useState(300);
      const [model, setModel] = useState(null);
      const [result, setResult] = useState({});
      const [slowRange, setSlowRange] = useState(null);
      const {view, loading, showLoading, switching, displayedRange, failure, partial} = panelDisplay(result, range, model, slowRange === range);
      useEffect(() => {
        if (!selected || !loading || !view || switching) { setSlowRange(null); return; }
        const timer = window.setTimeout(() => setSlowRange(range), 180);
        return () => window.clearTimeout(timer);
      }, [selected, loading, range, view, switching]);
      useEffect(() => {
        if (!selected || origin === null) return;
        return watchHistory({doc: document, win: window, range, model, lifetime, origin,
          request: (q, signal) => ctx.remote[SERVICE].history(q, signal),
          publish: next => setResult(prev => panelResult(prev, next, range, model))});
      }, [selected, range, model, origin]);
      const trends = useMemo(() => view?.id ? sparklines(view.model?.rows ?? [], 3, view.start, view.end,
        [0, 0, view.model?.kv_bytes_total, 1, 1, 0]) : [], [view]);
      const service = view?.service;
      const current = view?.id ? service?.models?.find(m => m.id === view.id) : null;
      const choices = (service?.models ?? []).filter(m => m.state === 'resident' && m.id).map(m => m.id);
      const stale = !!failure || showLoading;
      const target = t('range' + range);
      const prefix = range !== displayedRange ? target + ' · ' : '';
      const message = failure ? prefix + t(partial ? 'modelRetry' : 'retry', {error: t(failure)}) : null;
      const status = origin === null ? h('div', {className: 'rd-warning', role: 'status'}, t('checkAddress')) :
        failure ? h('details', {className: 'rd-warning',
        onKeyDown: e => {if (e.key === 'Escape') e.currentTarget.open = false;},
        onBlur: e => {if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;}},
        h('summary', null, pathIcon('M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM12 8v5m0 3h.01'),
          h('span', {role: 'status'}, message), pathIcon('M6 9l6 6 6-6')),
        h('div', {className: 'rd-detail', 'aria-hidden': true}, message)) :
        showLoading ? h('div', {className: 'rd-loading', role: 'status'}, h('progress', null),
          view ? t('loading', {range: target}) : t('connecting')) :
        wrap('rd-sub', span('', t('uptime'), ' ', duration(service.uptime)), view.id && span('', t('inFlight'), ' ', num(current?.in_flight)));
      return h('div', {className: 'dsh-radiance-monitor', lang: t('lang')}, h('style', null, css),
        h('div', {className: 'rd-shell'},
          h('header', {className: 'rd-header'},
            wrap('rd-brand', h('button', {className: 'rd-back', type: 'button', onClick: leave, title: t('back'), 'aria-label': t('back')},
              pathIcon('M19 12H5M11 6l-6 6 6 6')), h('h1', null, t('title')),
              service?.version && span('rd-version', service.version.replace(/^v?/, 'v'))),
            wrap('rd-actions',
              h('div', {className: 'rd-status', title: view ? `${t('stale')} ${clock(view.now)}` : undefined},
                view && !stale && span('rd-dot'), view && (stale ? `${t('stale')} ${clock(view.now)}` : t('live'))),
              origin && h('a', {href: origin + '/', target: '_blank', rel: 'noopener noreferrer', referrerPolicy: 'no-referrer',
                'aria-label': t('open'), title: t('open')}, span('rd-link-label', t('open')), pathIcon('M7 17 17 7M7 7h10v10')))),
          wrap('rd-body',
            wrap('rd-toolbar',
              wrap('rd-title-block',
                view && wrap('rd-model',
                  choices.length > 1 ? h('select', {'aria-label': t('model'), value: switching ? model : view.id, onChange: e => setModel(e.target.value)},
                    ...choices.map(id => h('option', {key: id, value: id}, id))) :
                    h('h2', {title: view.id ?? undefined}, view.id ?? (service.models ? t('noModel') : t('na'))),
                  view.id && span('rd-badge', t('resident')), !switching && current?.pinned && span('rd-chip', t('pinned'))),
                status),
              origin !== null && h('div', {role: 'group', 'aria-label': t('timeRange'), className: 'rd-range'},
                ...RANGES.map(n => h('button', {key: n, type: 'button', 'aria-pressed': n === displayedRange,
                  'aria-busy': loading && n === range, onClick: () => setRange(n)}, t('range' + n))))),
            view && h(React.Fragment, null,
              view.id ? h('div', {className: 'rd-grid' + (switching || !view.model ? ' rd-pending-model' : ''), 'aria-busy': loading},
                h(Chart, {key: `decode:${view.id}:${view.model?.started_at}`, view, name: 'decode', column: 1, current: view.model?.decode_tps, stale}),
                h(Chart, {key: `prefill:${view.id}:${view.model?.started_at}`, view, name: 'prefill', column: 2, current: view.model?.prefill_tps, stale}),
                h(Hardware, {view}), h(Workload, {view, trends}),
                h(Requests, {view}), h(Speculation, {view, trends})) :
                h(React.Fragment, null, wrap('rd-muted', t('noModelNote')), h(Hardware, {view})),
              h(Models, {models: service.models})))));
    }
    return function Monitor({usePanelInfo, useMonitorIp, useMonitorPort}) {
      const selected = usePanelInfo(info => info.activePanelId === panel);
      const ip = useMonitorIp(value => value), port = useMonitorPort(value => value);
      const origin = monitorOrigin(ip, port);
      // A new host starts a new history and cancels the old request. Ordinary
      // two-second updates never remount the dashboard.
      return h(Dashboard, {key: origin, origin, selected});
    };
  }

  return {
    inject: ['remote', 'typert', 'slots', 'layout', 'locale'],
    apply(ctx, config) {
      ctx.effect(() => ctx.locale.register(panel, labels));
      registerSettings(ctx, PACKAGE, panel, Settings);
      return mountMonitor(ctx, PACKAGE, descriptor, function radianceLiveMonitor(child) {
        registerPanel(child, panel, child.locale.bind(panel), Icon, components, config);
      });
    },
  };
}
