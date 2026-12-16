import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, area, preset, trace, validate, windows } from '../src/engine/index.js';
import { enumerate, normalizeConstraints, snapshotId } from '../src/engine/solver.js';

const spec = {
  basePlan: 'a', protectedWindowIds: [], minDirectMinutes: 240, maxLossMinutes: null,
  minArea: 680, lockedEdges: ['S'], allowedActions: ['north_setback', 'lower_floors'],
  maxFloorCut: 2, preference: 'preserve_area',
};

test('严格拒收额外字段、错误类型、重复项、越界数值、无基准及未知或排除窗', () => {
  const s = preset();
  s.neighbors[0].excluded = ['N1-1F-W1'];
  for (const patch of [
    { minutes: 900 }, { basePlan: 'before' }, { protectedWindowIds: ['N1-1F-W1'] },
    { protectedWindowIds: ['N2-1F-W1'] }, { protectedWindowIds: 'all' }, { minDirectMinutes: 240.1 },
    { minDirectMinutes: -1 }, { maxLossMinutes: '30' }, { maxLossMinutes: 1441 }, { minArea: Infinity },
    { minArea: -1 }, { lockedEdges: ['S', 'S'] }, { lockedEdges: ['s'] }, { allowedActions: [] },
    { allowedActions: ['rotate'] }, { maxFloorCut: 5 }, { preference: 'cheapest' },
  ]) assert.throws(() => normalizeConstraints(s, { ...spec, ...patch }), RangeError);
  for (const bad of [null, {}, [], true]) assert.throws(() => normalizeConstraints(s, bad), RangeError);
  assert.throws(() => normalizeConstraints(preset(3), spec), RangeError);
  assert.throws(() => normalizeConstraints({ ...s, a: null }, spec), RangeError);
  const { basePlan, preference, ...other } = spec;
  assert.deepEqual(normalizeConstraints(s, other), { ...spec, allowedActions: [...spec.allowedActions].sort() });
});

test('快照按场景与约束规范化：集合无序，分段、参考高、目标和日期有意义', async () => {
  const s = preset(2);
  const id = await snapshotId(s, spec);
  assert.match(id, /^[0-9a-f]{16}$/);
  const reordered = Object.fromEntries(Object.entries(s).reverse());
  reordered.neighbors = [...s.neighbors].reverse();
  assert.equal(await snapshotId(reordered, { ...spec, allowedActions: [...spec.allowedActions].reverse() }), id);
  assert.notEqual(await snapshotId(s, { ...spec, minArea: 700 }), id);
  for (const edit of [t => t.neighbors[0].refHeight = 0.9, t => t.date = '2026-01-21', t => t.a.segments.reverse()]) {
    const t = structuredClone(s);
    edit(t);
    assert.notEqual(await snapshotId(t, spec), id);
  }
});

test('单段拆顶 1/2 层，平移、组合、侧退、跨段减层；对称锁边与红线均先于求值', () => {
  const s = preset();
  s.a.segments = [{ ...s.a.segments[0], floors: 4 }];
  const all = { ...spec, allowedActions: [...spec.allowedActions, 'side_setback', 'shift_ew', 'shift_s'] };
  const { legal, stats } = enumerate(s, { ...all, lockedEdges: ['E', 'S'] });
  assert.ok(legal.every(({ building: b }) => b.x <= 0 && b.z <= 0 && validate({ ...s, b })));
  assert.ok(stats.rejectedReasons.lockedEdge && stats.rejectedReasons.minSegment && stats.rejectedReasons.outOfSite);
  assert.equal(stats.examinedCount, legal.length + Object.values(stats.rejectedReasons).reduce((a, b) => a + b));
  for (const floors of [1, 2]) assert.ok(legal.some(({ building: b }) => b.segments.at(-1).n === 5 && b.segments.at(-1).floors === floors));
  assert.ok(legal.some(({ building: b }) => b.x === -2 && b.segments.at(-1).n > 0));
  assert.ok(legal.some(({ building: b }) => b.segments.at(-1).w === 2));
  assert.ok(legal.some(({ building: b }) => b.segments[0].floors === 2 && b.segments.length === 1));
  const free = enumerate(preset(), { ...all, lockedEdges: [] });
  assert.ok(free.legal.some(({ building: b }) => b.z === 7));
  assert.ok(free.legal.some(({ building: b }) => area(b) === 400));
  s.site = { width: 200, depth: 200 };
  assert.ok(enumerate(s, { ...all, lockedEdges: [] }).legal.length <= 96);
});
