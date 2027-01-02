// This source is assembled inside the ModuleLoader factory by build.mjs.
function createPlugin(React, css, labels, {
  Button, Input, Menu, Pill, StateDot, Switch, Tag, Tooltip,
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconRightUpOutlineRegular, IconWarningOutlineRegular,
}) {
  const h = React.createElement;
  const {useState, useMemo, useEffect, useId} = React;
  const panel = PACKAGE + ':radiance';
  const stamp = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', second: '2-digit'});
  const time = n => stamp.format(n * 1000);
  const decimals = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
  const tenths = new Intl.NumberFormat('en-US', {minimumFractionDigits: 1, maximumFractionDigits: 1});
  const compact = locale => new Intl.NumberFormat(locale, {notation: 'compact', maximumFractionDigits: 1});
  const small = {en: compact('en-US'), 'zh-CN': compact('zh-CN')};
  const binary = 1024 ** 3;
  const valid = Number.isFinite;
  const CHART_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'End', 'Home', 'Escape']);
  const SPEC_HEADERS = ['position', 'accepted', 'rate'];
  const MODEL_HEADERS = ['model', 'state', 'inFlight', 'waiting', 'limit'];
  const wrap = (className, ...children) => h('div', {className}, ...children);
  const span = (className, ...children) => h('span', {className}, ...children);

  function Icon({size = 16}) {
    return h('svg', {width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true},
    h('path', {d: 'M5 4h14a2.5 2.5 0 0 1 2.5 2.5v11A2.5 2.5 0 0 1 19 20H5a2.5 2.5 0 0 1-2.5-2.5v-11A2.5 2.5 0 0 1 5 4ZM5.5 13H8l2.5-5 3 8 2.5-5 1 2h1.5'}));
  }

  function KeyForm({origin, revision, remote, setSaving, t}) {
    const input = React.useRef(null);
    const submitting = React.useRef(false);
    const [status, setStatus] = useState(null);
    const [filled, setFilled] = useState(false);
    const [feedback, setFeedback] = useState(null);
    const hint = useId();
    const message = useId();
    useEffect(() => {
      if (!origin) return;
      const controller = new AbortController();
      async function check() {
        try {
          const reply = await remote.keyStatus(controller.signal);
          if (!controller.signal.aborted) setStatus(reply.ok ? reply.value : {error: 'keyUnavailable'});
        } catch {
          if (!controller.signal.aborted) setStatus({error: 'keyUnavailable'});
        }
      }
      void check();
      return () => controller.abort();
    }, [origin, remote]);
    const busy = feedback === 'saving';
    const locked = busy || !origin || !Number.isSafeInteger(status?.generation) || status.state === 'keyReadOnly';
    async function submit(event) {
      event.preventDefault();
      if (locked || submitting.current) return;
      const value = input.current.value.trim();
      if (!value) return;
      if (!KEY_PATTERN.test(value)) { setFeedback('keyInvalid'); return; }
      submitting.current = true;
      setSaving(true);
      setFeedback('saving');
      input.current.value = '';
      setFilled(false);
      try {
        const reply = await remote.saveKey({origin, revision, generation: status.generation, value});
        if (reply.ok && reply.value?.state === 'keySaved') {
          setStatus({state: 'keyStored', generation: reply.value.generation});
          setFeedback('keySaved');
        } else {
          setFeedback(reply.ok && reply.value?.error ? reply.value.error : 'keyUnconfirmed');
        }
      } catch { setFeedback('keyUnconfirmed'); }
      finally { submitting.current = false; setSaving(false); }
    }
    const state = !origin ? 'keyNeedsAddress' : status?.error ?? status?.state ?? 'keyChecking';
    return h('form', {className: 'rd24-key', onSubmit: submit},
      h('label', null, t('apiKey'), h(Input, {
        ref: input, type: 'password', autoComplete: 'new-password', spellCheck: false, disabled: locked,
        className: 'rd24-input', 'aria-describedby': `${message} ${hint}`,
        onChange: e => { setFilled(!!e.target.value.trim()); setFeedback(null); },
      })),
      h(Button, {type: 'submit', size: 'sm', variant: 'outline', className: 'rd24-save', disabled: locked || !filled},
        t(busy ? 'saving' : 'saveKey')),
      h('div', {id: message, role: feedback && !busy && feedback !== 'keySaved' ? 'alert' : 'status'}, t(feedback ?? state)),
      h('div', {id: hint, className: 'rd24-hint'}, t('keyHint')));
  }

  function Settings({view, useRadianceConfig, useRemoteAccess, save, remote, t}) {
    const source = useRadianceConfig(s => s);
    const allowed = useRemoteAccess('settings/mutate');
    const describe = useRemoteAccess('credentials/describe');
    const write = useRemoteAccess('credentials/set');
    const checkKey = useRemoteAccess(SERVICE + '/keyStatus');
    const writeKey = useRemoteAccess(SERVICE + '/saveKey');
    const [savingKey, setSavingKey] = useState(false);
    const [draft, setDraft] = useState(null);
    const [feedback, setFeedback] = useState(null);
    const submitting = React.useRef(false);
    const alertId = useId();
    const syncHintId = useId();
    const policyHintId = useId();
    const limitHintId = useId();
    if (view !== 'page' || allowed !== true) return null;
    if (source.status === 'unavailable') return h('div', {lang: t('lang'), role: 'status'}, t('settingsUnavailable'));
    const ready = source.status === 'ready' && source.value != null;
    const busy = feedback === 'saving';
    const locked = !ready || !source.writable || busy || savingKey;
    const current = {ipAddress: source.value?.ipAddress ?? '', port: String(source.value?.port ?? ''),
      autoSync: source.value?.autoSync === true && monitorOrigin(source.value.ipAddress, source.value.port) !== null,
      limitSubagents: source.value?.limitSubagents === true,
      subagentLimit: String(source.value?.subagentLimit ?? 1),
      revision: source.revision};
    const values = draft ?? current;
    const address = parseAddress(values.ipAddress, values.port);
    const connectionChanged = values.ipAddress !== current.ipAddress || values.port !== current.port || values.autoSync !== current.autoSync;
    const limitChanged = values.limitSubagents !== current.limitSubagents || values.subagentLimit !== current.subagentLimit;
    const changed = connectionChanged || limitChanged;
    const error = ready && !source.writable ? 'readOnly' : feedback && !busy && feedback !== 'saved' ? feedback : null;
    function field(name, problem) {
      return h('label', null, t(name), h(Input, {
        className: 'rd24-input',
        type: 'text', inputMode: name === 'ipAddress' ? 'decimal' : 'numeric', value: values[name],
        disabled: locked || (name === 'subagentLimit' && !values.limitSubagents),
        autoComplete: 'off', spellCheck: false, 'aria-invalid': error === problem,
        'aria-describedby': error === problem ? alertId : name === 'subagentLimit' ? limitHintId : undefined,
        onChange: e => { setDraft({...values, [name]: e.target.value}); setFeedback(null); },
      }));
    }
    async function submit(event) {
      event.preventDefault();
      if (locked || !changed || submitting.current) return;
      if (connectionChanged && address.error) { setFeedback(address.error); return; }
      const digits = values.subagentLimit.trim();
      if (limitChanged && (!/^\d+$/.test(digits) || !Number.isSafeInteger(Number(digits)))) {
        setFeedback('invalidLimit'); return;
      }
      submitting.current = true;
      setFeedback('saving');
      try {
        const result = await save(values.revision, {
          ...connectionChanged && {...address, autoSync: values.autoSync},
          ...limitChanged && {limitSubagents: values.limitSubagents, subagentLimit: Number(digits)},
        });
        if (result === 'saved' || result === 'addressConflict') setDraft(null);
        setFeedback(result);
      } finally { submitting.current = false; }
    }
    const canSetKey = ready && source.writable === true && Number.isSafeInteger(source.revision) &&
      describe === true && write === true && checkKey === true && writeKey === true;
    // Replacing the form clears any unsubmitted password when the target or revision changes.
    const origin = !busy && !changed && values.revision === source.revision
      ? monitorOrigin(source.value?.ipAddress, source.value?.port) : null;
    return h('div', {className: 'rd24-connection', lang: t('lang')},
      h('style', null, css),
      h('form', {className: 'rd24-fields', onSubmit: submit}, field('ipAddress', 'invalidIp'), field('port', 'invalidPort'),
        h(Button, {type: 'submit', variant: 'primary', size: 'sm', className: 'rd24-save',
          disabled: locked || !changed, 'aria-live': 'polite'},
          t(busy ? 'saving' : feedback === 'saved' ? 'saved' : 'save')),
        wrap('rd24-sync',
          h('label', null, t('autoSync'), h(Switch, {
            label: t('autoSync'), describedBy: syncHintId,
            checked: values.autoSync && !address.error, disabled: locked || !!address.error,
            onChange: autoSync => { setDraft({...values, autoSync}); setFeedback(null); },
          })),
          h('div', {id: syncHintId}, t('autoSyncHint'))),
        wrap('rd24-sync rd24-limit',
          h('label', null, t('limitSubagents'), h(Switch, {
            label: t('limitSubagents'), describedBy: policyHintId,
            checked: values.limitSubagents, disabled: locked,
            onChange: limitSubagents => {
              setDraft({...values, limitSubagents, subagentLimit: limitSubagents ? values.subagentLimit : current.subagentLimit});
              setFeedback(null);
            },
          })),
          h('div', {id: policyHintId}, t('policyHint')),
          field('subagentLimit', 'invalidLimit'),
          h('div', {id: limitHintId}, t('limitHint'))),
        error && h('span', {role: 'alert', id: alertId}, t(error))),
      canSetKey && h(KeyForm, {key: `${source.revision}:${origin}`, origin, revision: source.revision,
        remote, setSaving: setSavingKey, t}));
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

    function Chart({view, name, column, graph, current, stale}) {
      // DSH re-renders the slot on locale changes but keeps its bound t stable.
      const lang = t('lang');
      const rate = n => n >= 1000000 ? small[lang].format(n) : metric(n);
      const {start, end} = view;
      const rows = view.model?.rows ?? [];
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
        if (!CHART_KEYS.has(event.key)) return;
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
            wrap('rd-device', h(Tag, {tone: 'neutral'}, t('gpu'), ' ', num(c.card)), h('b', null, c.name ?? t('na'))),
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
            h('thead', null, h('tr', null, ...SPEC_HEADERS.map(k => h('th', {key: k}, t(k))))),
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
            h('thead', null, h('tr', null, ...MODEL_HEADERS.map(k => h('th', {key: k}, t(k))))),
            h('tbody', null, ...models.map((m, i) => h('tr', {key: i}, h('td', null, m.id ?? t('na')),
              h('td', null, stateLabel(m.state), m.pinned && ' · ' + t('pinned')),
              h('td', null, num(m.in_flight)), h('td', null, num(m.waiting)), h('td', null, num(m.max_num_seqs))))))));
    }

    function ModelPicker({choices, value, empty, onChange}) {
      const [focused, setFocused] = useState(null);
      const open = focused !== null;
      const trigger = React.useRef(null);
      const rows = React.useRef([]);
      const label = t('model');
      const multiple = choices.length > 1;
      const anchorFocused = React.useRef(false);
      const anchorProps = {
        ref: trigger,
        onFocus: () => { anchorFocused.current = true; },
        onBlur: () => { anchorFocused.current = false; },
      };
      // When only one resident remains the button becomes a plain heading.
      React.useLayoutEffect(() => {
        if (anchorFocused.current) trigger.current?.focus({preventScroll: true});
      }, [multiple]);

      function close() {
        setFocused(null);
        trigger.current?.focus({preventScroll: true});
      }
      // A poll can replace just the focused row, even at the same list length.
      // Never transfer its pending activation to a different model at that index.
      const focusedIndex = open ? choices.indexOf(focused) : -1;
      const previousFocus = React.useRef(null);
      React.useLayoutEffect(() => {
        const previous = previousFocus.current;
        previousFocus.current = {id: focused, index: focusedIndex};
        if (!open) return;
        if (!multiple || focusedIndex < 0) return close();
        // Keyed rows retain focus across reorders. Leave manual scrolling alone otherwise.
        if (previous?.id === focused && previous.index !== focusedIndex) {
          const row = rows.current[focusedIndex];
          if (row?.matches(':focus')) row.scrollIntoView({block: 'nearest', inline: 'nearest'});
        }
      }, [open, focused, focusedIndex, multiple]);
      function navigate(event, index = focusedIndex) {
        if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
        if (!open) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setFocused(value);
          }
          return;
        }
        if (event.key === 'Tab') {
          // DSH settles a menu row on Tab. Leave from the trigger instead.
          event.stopPropagation();
          close();
          return;
        }
        const count = choices.length;
        const next = {ArrowDown: (index + 1) % count, ArrowUp: (index + count - 1) % count,
          Home: 0, End: count - 1}[event.key];
        if (typeof next !== 'number') return;
        event.stopPropagation();
        event.preventDefault();
        rows.current[next]?.focus();
      }
      if (!multiple) return h(Tooltip, {label: value || empty, onlyWhenClipped: true, side: 'bottom', portal: true},
        h('h2', {...anchorProps, tabIndex: -1}, value || empty));
      const anchor = h(Tooltip, {label: value, disabled: open, side: 'bottom', portal: true},
        h(Button, {...anchorProps, type: 'button', className: 'rd-model-trigger', variant: 'outline', size: 'sm',
          'aria-label': `${label}: ${value}`, 'aria-haspopup': 'menu', 'aria-expanded': open,
          onKeyDown: navigate, onClick: () => setFocused(open ? null : value)},
        span('rd-model-label', value), h(IconChevronDownOutlineRegular, {size: 16, 'aria-hidden': true})));
      return h(Menu, {anchor, open, portal: true, autoFocus: false, maxVisibleRows: 7,
        className: 'rd-model-picker', returnFocus: () => trigger.current, onClose: () => setFocused(null)},
        open && h('div', {className: 'rd24-model-options', role: 'group', 'aria-label': label},
          ...choices.map((id, index) => h(Button, {key: id, type: 'button', variant: 'ghost', role: 'menuitemradio',
            'aria-checked': id === value, tabIndex: -1, autoFocus: id === focused, onFocus: () => setFocused(id),
            ref: node => { rows.current[index] = node; }, onKeyDown: event => navigate(event, index),
            onClick: () => {
              // The first resident can be displayed while the history selection is still null.
              if (id !== value) onChange(id);
              close();
            }}, span('rd-model-label', id),
            id === value && h(IconCheckOutlineRegular, {size: 14, 'aria-hidden': true})))));
    }

    function Dashboard({origin, selected}) {
      const [range, setRange] = useState(300);
      // A resident can disappear, fall back to another id, then return. Give
      // each explicit choice its own identity, even when reselecting that id.
      const [selection, setSelection] = useState(null);
      const model = selection?.id ?? null;
      const [result, setResult] = useState({});
      const [slowRange, setSlowRange] = useState(null);
      const {view, loading, showLoading, switching, displayedRange, failure, partial} = panelDisplay(result, range, selection, slowRange === range);
      useEffect(() => {
        if (!selected || !loading || !view || switching) { setSlowRange(null); return; }
        const timer = window.setTimeout(() => setSlowRange(range), 180);
        return () => window.clearTimeout(timer);
      }, [selected, loading, range, view, switching]);
      useEffect(() => {
        if (!selected || origin === null) return;
        return watchHistory({doc: document, win: window, range, model, lifetime, origin,
          request: (q, signal) => ctx.remote[SERVICE].history(q, signal),
          publish: next => setResult(prev => panelResult(prev, next, range, selection))});
      }, [selected, range, selection, origin]);
      const {decode, prefill, trends} = useMemo(() => {
        if (!view?.id) return {trends: []};
        const [decode, prefill, ...trends] = plotSeries(view.model?.rows ?? [], view.start, view.end, [
          {index: 1, buckets: 360},
          {index: 2, buckets: 360},
          {index: 3, buckets: 60, spark: true},
          {index: 4, buckets: 60, spark: true},
          {index: 5, buckets: 60, fixedMax: view.model?.kv_bytes_total, spark: true},
          {index: 6, buckets: 60, fixedMax: 1, spark: true},
          {index: 7, buckets: 60, fixedMax: 1, spark: true},
          {index: 8, buckets: 60, spark: true},
        ]);
        return {decode, prefill, trends};
      }, [view]);
      const service = view?.service;
      let current = null;
      const choices = [];
      if (service?.models) {
        for (const m of service.models) {
          if (!current && view.id && m.id === view.id) current = m;
          if (m.state === 'resident' && m.id && !choices.includes(m.id)) choices.push(m.id);
        }
      }
      const stale = !!failure || showLoading;
      const lastUpdate = view && `${t('stale')} ${clock(view.now)}`;
      const target = t('range' + range);
      const prefix = range !== displayedRange ? target + ' · ' : '';
      const message = failure ? prefix + t(partial ? 'modelRetry' : 'retry', {error: t(failure)}) : null;
      const status = origin === null ? h('div', {className: 'rd-warning', role: 'status'}, t('checkAddress')) :
        failure ? h('div', {className: 'rd-warning rd-retry', role: 'status'},
          h(IconWarningOutlineRegular, {size: 16, 'aria-hidden': true}), message) :
        showLoading ? h('div', {className: 'rd-loading', role: 'status'}, h('progress', null),
          view ? t('loading', {range: target}) : t('connecting')) :
        wrap('rd-sub', span('', t('uptime'), ' ', duration(service.uptime)), view.id && span('', t('inFlight'), ' ', num(current?.in_flight)));
      return h('div', {className: 'dsh-radiance-monitor', lang: t('lang')}, h('style', null, css),
        h('div', {className: 'rd-shell'},
          h('header', {className: 'rd-header'},
            wrap('rd-brand',
              h(Tooltip, {label: t('back'), side: 'bottom', portal: true},
                h(Button, {className: 'rd-back', type: 'button', variant: 'ghost', size: 'sm', onClick: leave,
                  'aria-label': t('back'), icon: h(IconChevronLeftOutlineRegular, {size: 16})})),
              h('h1', null, t('title')),
              service?.version && span('rd-version', service.version.replace(/^v?/, 'v'))),
            wrap('rd-actions',
              view && h(Tooltip, {label: lastUpdate, disabled: stale, side: 'bottom', portal: true},
                wrap('rd-status', h(StateDot, {state: stale ? 'warning' : 'done', size: 8}), stale ? lastUpdate : t('live'))),
              origin && h(Tooltip, {label: t('open'), side: 'bottom', portal: true},
                h('a', {href: origin + '/', target: '_blank', rel: 'noopener noreferrer', referrerPolicy: 'no-referrer',
                  'aria-label': t('open')}, span('rd-link-label', t('open')), h(IconRightUpOutlineRegular, {size: 16}))))),
          wrap('rd-body',
            wrap('rd-toolbar',
              wrap('rd-title-block',
                view && wrap('rd-model',
                  h(ModelPicker, {choices, value: switching ? model : view.id, onChange: id => setSelection({id}),
                    empty: service.models ? t('noModel') : t('na')}),
                  view.id && h(Tag, {tone: 'success'}, t('resident')),
                  !switching && current?.pinned && h(Tag, {tone: 'neutral', className: 'rd-pinned'}, t('pinned'))),
                status),
              origin !== null && h('div', {role: 'group', 'aria-label': t('timeRange'), className: 'rd-range'},
                ...RANGES.map(n => h(Pill, {key: n, active: n === displayedRange, 'aria-pressed': n === displayedRange,
                  'aria-busy': loading && n === range, onClick: () => setRange(n)}, t('range' + n))))),
            view && h(React.Fragment, null,
              view.id ? h('div', {className: 'rd-grid' + (switching || !view.model ? ' rd-pending-model' : ''), 'aria-busy': loading},
                h(Chart, {key: `decode:${view.id}:${view.model?.started_at}`, view, name: 'decode', column: 1, graph: decode, current: view.model?.decode_tps, stale}),
                h(Chart, {key: `prefill:${view.id}:${view.model?.started_at}`, view, name: 'prefill', column: 2, graph: prefill, current: view.model?.prefill_tps, stale}),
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
      return mountMonitor(ctx, PACKAGE, [descriptor, ...keyDescriptors], function radianceLiveMonitor(child) {
        registerSettings(child, PACKAGE, panel, Settings, child.remote[SERVICE]);
        registerPanel(child, panel, child.locale.bind(panel), Icon, components, config);
      });
    },
  };
}
