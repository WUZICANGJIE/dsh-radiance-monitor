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

// Dashboard charts share a time axis but keep independent scales and gaps.
export function plotSeries(rows, start, end, specs) {
  const series = specs.map(({index, buckets, fixedMax = 0, spark = false}) => ({
    index, buckets, fixedMax, spark, peak: 0, sum: 0, count: 0,
    bucket: null, first: null, low: null, high: null, last: null, segments: [], segment: [],
  }));
  // At most four distinct points. Reuse the same small buffer across buckets.
  const points = [];
  let size = 0;
  function include(row) {
    for (let i = 0; i < size; i++) if (points[i] === row) return;
    let i = size++;
    while (i && points[i - 1][0] > row[0]) {
      points[i] = points[i - 1];
      i--;
    }
    points[i] = row;
  }
  function flush(s) {
    if (!s.first) return;
    const {segment, index} = s;
    size = 0;
    include(s.first);
    include(s.low);
    include(s.high);
    include(s.last);
    for (let i = 0; i < size; i++) {
      const row = points[i];
      // Keep both ends of each flat run, never bridge gaps.
      const n = segment.length;
      if (n > 1 && segment[n - 2][index] === row[index] && segment[n - 1][index] === row[index]) {
        segment[n - 1] = row;
      } else segment.push(row);
    }
    s.first = null;
  }
  function split(s) {
    flush(s);
    if (s.segment.length) {
      s.segments.push(s.segment);
      s.segment = [];
    }
  }
  let lastTime = null;
  for (const row of rows) {
    const at = row[0];
    if (at < start || at > end) continue;
    const gap = lastTime !== null && at - lastTime > 3;
    lastTime = at;
    const progress = (at - start) / (end - start);
    for (const s of series) {
      const value = row[s.index];
      if (!Number.isFinite(value)) {
        if (s.first) split(s);
        continue;
      }
      if (gap) split(s);
      if (!s.spark) {
        s.count++;
        s.sum += value;
      }
      if (!s.spark || !s.fixedMax) s.peak = Math.max(s.peak, value);
      const bucket = Math.floor(progress * s.buckets);
      if (!s.first || s.bucket !== bucket) {
        flush(s);
        s.bucket = bucket;
        s.first = s.low = s.high = row;
      }
      s.last = row;
      if (value < s.low[s.index]) s.low = row;
      if (value > s.high[s.index]) s.high = row;
    }
  }
  return series.map(s => {
    split(s);
    const {index, segments, count, sum, fixedMax, spark} = s;
    const peak = spark || count ? s.peak : null;
    const unit = 10 ** (Math.floor(Math.log10(peak || 1)) - 1);
    const max = fixedMax || Math.max(1, Math.ceil(peak / unit / 2) * unit * 2);
    const x = at => +(1000 * (at - start) / (end - start)).toFixed(2);
    const y = n => +(100 - Math.min(1, n / max) * 100).toFixed(2);
    let line = '', area = '';
    for (const points of segments) {
      const path = 'M' + points.map(r => `${x(r[0])},${y(r[index])}`).join('L');
      line += points.length === 1 ? path + 'h0.1' : path;
      if (!spark) area += `${path}V100H${x(points[0][0])}Z`;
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
