// Build SVG paths on a fixed grid. Keep both extrema in each time bucket so
// a short prefill burst survives a one-hour window. A null always breaks a path.
export function plot(rows, index, start, end, buckets, fixedMax = 0) {
  let peak = null;
  let sum = 0;
  let count = 0;
  let lastTime = null;
  const segments = [];
  let segment = [];
  let group;
  function flush() {
    if (!group) return;
    const points = [group.first, group.low, group.high, group.last];
    for (const row of new Set(points.sort((a, b) => a[0] - b[0]))) {
      // An idle series has hundreds of interior points whose X coordinates
      // change on every poll. Keep both ends of each flat run, never bridge gaps.
      const n = segment.length;
      if (n > 1 && segment[n - 2][index] === row[index] && segment[n - 1][index] === row[index]) {
        segment[n - 1] = row;
      } else segment.push(row);
    }
    group = null;
  }
  function split() {
    flush();
    if (segment.length) segments.push(segment);
    segment = [];
  }
  for (const row of rows) {
    const at = row[0], value = row[index];
    if (at < start || at > end) continue;
    if (!Number.isFinite(value)) { split(); continue; }
    if (lastTime !== null && at - lastTime > 3) split();
    lastTime = at;
    count++;
    sum += value;
    peak = Math.max(peak ?? 0, value);
    const bucket = Math.floor((at - start) / (end - start) * buckets);
    if (group?.bucket !== bucket) {
      flush();
      group = {bucket, first: row, low: row, high: row, last: row};
    }
    group.last = row;
    if (value < group.low[index]) group.low = row;
    if (value > group.high[index]) group.high = row;
  }
  split();
  const unit = 10 ** (Math.floor(Math.log10(peak || 1)) - 1);
  const max = fixedMax || Math.max(1, Math.ceil(peak / unit / 2) * unit * 2);
  const x = at => +(1000 * (at - start) / (end - start)).toFixed(2);
  const y = n => +(100 - Math.min(1, n / max) * 100).toFixed(2);
  let line = '', area = '';
  for (const points of segments) {
    const path = 'M' + points.map(r => `${x(r[0])},${y(r[index])}`).join('L');
    line += points.length === 1 ? path + 'h0.1' : path;
    area += `${path}V100H${x(points[0][0])}Z`;
  }
  return {line, area, peak, max, mean: count ? sum / count : null, x, y};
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
