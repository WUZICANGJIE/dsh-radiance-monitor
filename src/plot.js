// Build SVG paths on a fixed grid. Keep both extrema in each time bucket so
// a short prefill burst survives a one-hour window. A null always breaks a path.
export function plot(rows, index, start, end, buckets, fixedMax = 0) {
  return plotSeries(rows, start, end, [{index, buckets, fixedMax, spark: false}])[0];
}

export function sparklines(rows, firstColumn, start, end, maxima) {
  return plotSeries(rows, start, end, maxima.map((fixedMax, i) => ({
    index: firstColumn + i, buckets: 60, fixedMax, spark: true,
  })));
}

const round2 = n => Math.round(n * 100) / 100;

function pushPoint(segment, index, row) {
  // Keep both ends of each flat run, never bridge gaps.
  const n = segment.length;
  if (n > 1) {
    const value = row[index];
    if (segment[n - 2][index] === value && segment[n - 1][index] === value) {
      segment[n - 1] = row;
      return;
    }
  }
  segment.push(row);
}

function flushSeries(s) {
  const {first, last, segment, index} = s;
  if (!first) return;
  s.first = null;
  if (first === last) {
    pushPoint(segment, index, first);
    return;
  }
  const {low, high} = s;
  pushPoint(segment, index, first);
  const hasLow = low !== first && low !== last;
  const hasHigh = high !== first && high !== last && high !== low;
  if (hasLow && hasHigh) {
    if (low[0] <= high[0]) {
      pushPoint(segment, index, low);
      pushPoint(segment, index, high);
    } else {
      pushPoint(segment, index, high);
      pushPoint(segment, index, low);
    }
  } else if (hasLow) pushPoint(segment, index, low);
  else if (hasHigh) pushPoint(segment, index, high);
  pushPoint(segment, index, last);
}

function splitSeries(s) {
  flushSeries(s);
  s.bucket = -1;
  if (s.segment.length) {
    s.segments.push(s.segment);
    s.segment = [];
  }
}

// Dashboard charts share a time axis but keep independent scales and gaps.
export function plotSeries(rows, start, end, specs) {
  const span = end - start;
  const series = specs.map(({index, buckets, fixedMax = 0, spark = false}) => ({
    index, buckets, fixedMax, spark, peak: 0, sum: 0, count: 0,
    bucket: -1, first: null, low: null, high: null, last: null,
    lowVal: 0, highVal: 0, segments: [], segment: [],
  }));
  const count = series.length;
  if (span > 0) {
    let lastTime = NaN;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const at = row[0];
      if (at < start || at > end) continue;
      const gap = at - lastTime > 3;
      lastTime = at;
      const progress = (at - start) / span;
      for (let i = 0; i < count; i++) {
        const s = series[i];
        const value = row[s.index];
        if (!Number.isFinite(value)) {
          if (s.first) splitSeries(s);
          continue;
        }
        if (gap && s.first) splitSeries(s);
        if (!s.spark) {
          s.count++;
          s.sum += value;
        }
        if (value > s.peak) s.peak = value;
        const bucket = (progress * s.buckets) | 0;
        if (s.bucket !== bucket) {
          if (s.first) flushSeries(s);
          s.bucket = bucket;
          s.first = s.low = s.high = s.last = row;
          s.lowVal = s.highVal = value;
        } else {
          s.last = row;
          if (value < s.lowVal) { s.low = row; s.lowVal = value; }
          if (value > s.highVal) { s.high = row; s.highVal = value; }
        }
      }
    }
  }
  const xScale = 1000 / span;
  return series.map(s => {
    splitSeries(s);
    const {index, segments, count, sum, fixedMax, spark} = s;
    const peak = spark || count ? s.peak : null;
    if (spark && !segments.length) return '';
    let max = fixedMax;
    if (!max) {
      const unit = 10 ** (Math.floor(Math.log10(peak || 1)) - 1);
      max = Math.max(1, Math.ceil(peak / unit / 2) * unit * 2);
    }
    const x = at => round2((at - start) * xScale);
    const y = n => round2(100 - Math.min(1, n / max) * 100);
    let line = '', area = '';
    for (let si = 0; si < segments.length; si++) {
      const pts = segments[si];
      const x0 = x(pts[0][0]);
      let path = `M${x0},${y(pts[0][index])}`;
      for (let pi = 1; pi < pts.length; pi++) path += `L${x(pts[pi][0])},${y(pts[pi][index])}`;
      line += pts.length === 1 ? path + 'h0.1' : path;
      if (!spark) area += `${path}V100H${x0}Z`;
    }
    return spark ? line : {line, area, peak, max, mean: count ? sum / count : null, x, y};
  });
}

export function nearest(rows, at) {
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo && at - rows[lo - 1][0] < rows[lo][0] - at ? lo - 1 : lo;
}

// A pointer stays in screen space while the window scrolls. Keyboard inspection
// pins the actual sample, never a neighbour that replaced it on the next poll.
function cursorTime(start, end, cursor) {
  if (!cursor || !(start < end)) return null;
  if ('at' in cursor) return Number.isFinite(cursor.at) && cursor.at >= start && cursor.at <= end ? cursor.at : null;
  const {ratio} = cursor;
  return Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? start + ratio * (end - start) : null;
}

export function cursorHit(rows, column, start, end, cursor) {
  const at = cursorTime(start, end, cursor);
  if (at === null || !rows.length) return null;
  let i = nearest(rows, at);
  if (rows[i][0] < start) i++;
  else if (rows[i][0] > end) i--;
  const row = rows[i];
  if (!row || row[0] < start || row[0] > end || !Number.isFinite(row[column])) return null;
  // Half of plot's three-second gap threshold covers every connected segment
  // without snapping a pointer in an outage to a distant endpoint.
  return Math.abs(row[0] - at) <= ('at' in cursor ? 0 : 1.5) ? row : null;
}

export function moveCursor(rows, column, start, end, cursor, key) {
  if (!rows.length || !(start < end) || key === 'Escape') return null;
  const step = key === 'Home' || key === 'ArrowRight' ? 1 : key === 'End' || key === 'ArrowLeft' ? -1 : 0;
  if (!step) return null;
  let i = step > 0 ? 0 : rows.length - 1;
  let hit = null;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    hit = cursorHit(rows, column, start, end, cursor);
    // Advance from the displayed sample, or from the pointer itself in a gap.
    const at = hit?.[0] ?? cursorTime(start, end, cursor);
    if (at !== null) {
      i = nearest(rows, at);
      if ((rows[i][0] - at) * step <= 0) i += step;
    }
  }
  for (; i >= 0 && i < rows.length; i += step) {
    const row = rows[i];
    if (row[0] >= start && row[0] <= end && Number.isFinite(row[column])) return {at: row[0]};
  }
  return hit ? {at: hit[0]} : null;
}
