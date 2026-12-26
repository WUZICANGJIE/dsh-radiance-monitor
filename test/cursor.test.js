import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cursorHit, moveCursor} from '../src/plot.js';

test('a stationary pointer tracks a rolling minute; a keyboard selection keeps its timestamp', () => {
  const rows = [[100, 0], [130, 10], [132, 20], [160, 30], [162, 40]];
  const pointer = {ratio: .5};
  const keyboard = {at: 130};
  assert.equal(cursorHit(rows, 1, 100, 160, pointer), rows[1]);
  assert.equal(cursorHit(rows, 1, 102, 162, pointer), rows[2]);
  assert.equal(cursorHit(rows, 1, 102, 162, keyboard), rows[1]);
  assert.equal(cursorHit(rows, 1, 131, 191, keyboard), null);
  assert.equal(cursorHit(rows.slice(2), 1, 102, 162, keyboard), null);
  assert.equal(cursorHit(rows, 1, 100, 160, {at: 130.1}), null);
});

test('hover uses the nearest visible sample, never a distant or missing value', () => {
  const rows = [[0, 0], [3, 1], [4, null], [5, 2], [9, 3], [10, NaN]];
  const hit = ratio => cursorHit(rows, 1, 0, 10, {ratio});
  assert.equal(hit(0), rows[0]);
  assert.equal(hit(.15), rows[1]); // halfway across a connected three-second segment
  assert.equal(hit(.4), null);
  assert.equal(hit(.48), rows[3]);
  assert.equal(hit(.7), null); // the line breaks across this four-second gap
  assert.equal(hit(1), null);
  assert.equal(cursorHit(rows, 1, -10, 20, {ratio: 0}), null);
  assert.equal(cursorHit(rows, 1, -10, 20, {ratio: 1}), null);
  assert.equal(cursorHit(rows, 1, 1, 9, {ratio: 1}), rows[4]);
  assert.equal(cursorHit(rows, 1, 0, 8.8, {ratio: 1}), null); // no future samples
  assert.equal(cursorHit(rows, 1, 0, 10, {at: 4}), null);
  for (const ratio of [-.01, 1.01, NaN]) assert.equal(hit(ratio), null);
});

test('keyboard enters, skips gaps per column, clamps to the visible range and exits', () => {
  const rows = [[0, 5], [1, null], [2, 0], [3, NaN, 6], [4, Infinity], [5, 4], [6, null], [7, 8]];
  const move = (cursor, key) => moveCursor(rows, 1, 1, 6, cursor, key);
  const first = {at: 2}, last = {at: 5};
  assert.deepEqual(move(null, 'Home'), first);
  assert.deepEqual(move(first, 'End'), last);
  assert.deepEqual(move(null, 'ArrowLeft'), last);
  assert.deepEqual(move(null, 'ArrowRight'), first);
  assert.deepEqual(move(first, 'ArrowRight'), last);
  assert.deepEqual(move(last, 'ArrowLeft'), first);
  assert.deepEqual(move(first, 'ArrowLeft'), first);
  assert.deepEqual(move(last, 'ArrowRight'), last);
  assert.deepEqual(move({ratio: .15}, 'ArrowRight'), last); // advance past the hovered sample
  assert.deepEqual(move({ratio: .5}, 'ArrowRight'), last);
  assert.deepEqual(move({ratio: .5}, 'ArrowLeft'), first);
  assert.deepEqual(moveCursor(rows, 2, 1, 6, null, 'Home'), {at: 3});
  assert.equal(move(first, 'Escape'), null);
  assert.equal(move({ratio: .5}, 'Escape'), null);
  assert.equal(cursorHit(rows, 1, 1, 6, null), null);
});

test('no valid sample means no selection, including a window entirely outside the data', () => {
  for (const rows of [[], [[0, 1], [3, 2]], [[1, null], [2, NaN]]]) {
    assert.equal(cursorHit(rows, 1, 1, 2, {ratio: .5}), null);
    for (const key of ['Home', 'End', 'ArrowLeft', 'ArrowRight', 'Escape']) {
      assert.equal(moveCursor(rows, 1, 1, 2, null, key), null);
    }
  }
});
