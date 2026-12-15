import test from 'node:test';
import assert from 'node:assert/strict';
import { area, partBoxes, preset } from '../src/engine/index.js';
import { diffBoxes } from '../src/engine/diff.js';

const volume = (boxes) =>
  boxes.reduce((sum, r) => sum + (r.maxX - r.minX) * (r.maxZ - r.minZ) * (r.maxY - r.minY), 0);

test('顶层北退 5 米：仅削减北侧 20 × 5 × 3 m；整栋降层则消失整个顶层', () => {
  const { a, b } = preset();
  b.segments[1].n = 5;
  assert.deepEqual(diffBoxes(a, b), {
    removed: [{ minX: -10, maxX: 10, minY: 9, maxY: 12, minZ: -5, maxZ: 0 }],
    added: [],
  });
  b.segments.pop();
  assert.equal(volume(diffBoxes(a, b).removed) / 3, 200);
});

test('平移不改变楼面总量，但新占和退出空间都应可见；整栋重新分段不会产生虚假差值', () => {
  const { a, b } = preset();
  b.segments = [{ ...b.segments[0], floors: 4 }];
  assert.deepEqual(diffBoxes(a, b), { removed: [], added: [] });
  b.x += 2;
  b.z -= 3;
  const diff = diffBoxes(a, b);
  const expected = 4 * (20 * 10 - 18 * 7);
  assert.equal(volume(diff.removed) / 3, expected);
  assert.equal(volume(diff.added) / 3, expected);
  assert.ok(diff.removed.every((p) => p.minY === 0 && p.maxY === 12));
});

test('跨层错位同时增减、错开和空场景：正交差集互不重叠、体积差精确等于楼面差 × 层高', () => {
  const { a, b } = preset();
  a.segments[1].w = 1.5;
  b.segments[0].floors = 2;
  b.segments.push({ floors: 3, n: 0.5, w: 2, e: 0, s: 1 });
  b.segments[1].n = 1;
  b.z = -1.5;
  b.x = 2;
  const overlaps = (a, b) =>
    ['X', 'Y', 'Z'].every((k) => a['min' + k] < b['max' + k] && a['max' + k] > b['min' + k]);
  for (const [first, second] of [
    [a, b],
    [a, { ...b, x: 24 }],
    [a, null],
    [null, b],
    [null, null],
  ]) {
    const { added, removed } = diffBoxes(first, second);
    assert.equal((volume(added) - volume(removed)) / 3, area(second) - area(first));
    for (const [blocks, opposite] of [
      [added, first],
      [removed, second],
    ]) {
      for (const [i, block] of blocks.entries()) {
        assert.equal(
          [...blocks.slice(0, i), ...partBoxes(opposite)].some((q) => overlaps(q, block)),
          false
        );
      }
    }
  }
});
