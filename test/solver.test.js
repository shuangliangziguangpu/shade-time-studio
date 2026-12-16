import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, area, preset, trace, validate, windows } from '../src/engine/index.js';
import { enumerate, normalizeConstraints, snapshotId, solve } from '../src/engine/solver.js';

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

test('基准场 240/680：北退 5 m 保住 700㎡，比纯降至三层多 100㎡；证据整分命中', async () => {
  const s = preset(), r = await solve(s, spec, 7);
  assert.equal(r.sceneVersion, 7);
  assert.equal(r.status, 'FEASIBLE');
  assert.equal(r.baselineSummary.windows.length, 9);
  assert.equal(r.baselineSummary.worstWindow.minutes, 182);
  const best = r.candidates[0];
  assert.deepEqual([best.building.segments[1].n, best.area, best.savedAreaVsLowering], [5, 700, 100]);
  assert.deepEqual([best.areaDelta, best.areaRetentionPct, best.changedVolume], [-100, 87.5, 300]);
  assert.equal(best.worstWindow.windowId, 'N1-1F-W2');
  assert.equal(best.worstWindow.minutes, 298);
  assert.equal(best.worstWindow.marginMinutes, 58);
  assert.equal(r.loweringComparison.area, 600);
  assert.ok(best.evidenceAnchors.some(e => e.blockerPartId === 'P_TOP' && e.mode === 'a'));
  for (const c of r.candidates) {
    const preview = { ...s, b: c.building }, result = analyze(preview);
    for (const row of c.windows) assert.equal(row.minutes, result.b[row.windowId].minutes);
    for (const e of c.evidenceAnchors) {
      const w = result.windows.find(w => w.id === e.windowId);
      assert.equal(trace(preview, e.mode, w, e.minute).blockerId, e.blockerPartId);
      assert.ok(e.minute >= 480 && e.minute < 960 && e.roofHeight >= e.edgeHeight - 1e-8);
    }
  }
  assert.deepEqual(s, preset());
});

test('240/760 无解：双边界；0.9 m 只退顶时 182 分、主因基座；面积本身不可能时不虚构', async () => {
  const s = preset(), r = await solve(s, { ...spec, minArea: 760 });
  assert.equal(r.status, 'INFEASIBLE');
  assert.equal(r.stats.feasibleCount, 0);
  assert.deepEqual(r.candidates, []);
  const { bestWithinArea: keep, bestMeetingSun: sun } = r.infeasibleBoundary;
  assert.equal(keep.gapToSunTargetMinutes, 58);
  assert.equal(sun.area, 700);
  assert.equal(sun.gapToMinArea, 60);
  s.neighbors[0].refHeight = 0.9;
  const low = await solve(s, { ...spec, allowedActions: ['north_setback'] });
  const b = low.infeasibleBoundary;
  assert.equal(b.bestMeetingSun, null);
  assert.equal(b.sunTargetPhysicallyUnreachable, true);
  const w = b.bottleneckWindows.find(w => w.windowId === 'N1-1F-W2');
  assert.deepEqual([w.bestPossibleMinutes, w.primaryBlockerId, w.blockedRange], [182, 'P_BASE', [576, 874]]);
  const impossible = await solve(s, { ...spec, minArea: 801 });
  assert.equal(impossible.infeasibleBoundary.bestWithinArea, null);
});

test('B 起算，净损失按建前；临界余量、排除窗、已满足和稳定排序', async () => {
  const s = preset();
  s.b.segments[1].n = 5;
  s.neighbors[0].excluded = ['N1-1F-W1'];
  const c = { ...spec, basePlan: 'b', maxLossMinutes: 182 };
  const r = await solve(s, c);
  assert.equal(r.status, 'ALREADY_SATISFIED');
  assert.equal(r.candidates[0].zeroMarginWindows[0].marginMinutes, 0);
  assert.equal(r.baselineSummary.windows.length, 8);
  assert.equal((await solve(s, { ...c, maxLossMinutes: 181 })).status, 'FEASIBLE');
  const max = await solve(preset(), { ...spec, minArea: 0, preference: 'maximize_margin' });
  assert.ok(max.candidates[0].minSafetyMargin > 58);
  const min = await solve(preset(), { ...spec, minArea: 0, preference: 'minimal_change' });
  assert.equal(min.candidates[0].changedVolume, 300);
  assert.deepEqual((await solve(s, c)).candidates, r.candidates);
});

test('双邻楼 24 窗：每个返回值与 M1 逐窗一致，采样口径不受排序影响', async t => {
  const s = preset(2), c = { ...spec, minDirectMinutes: 120, allowedActions: ['north_setback', 'shift_ew'] };
  const r = await solve(s, c);
  t.diagnostic(`${r.stats.legalCount} 组 · ${r.stats.elapsedMs} ms · ${r.status}`);
  assert.equal(r.baselineSummary.windows.length, 24);
  const boundary = r.infeasibleBoundary;
  for (const item of [r.baselineSummary, ...r.candidates, boundary?.bestWithinArea, boundary?.bestMeetingSun].filter(Boolean)) {
    const exact = analyze({ ...s, b: item.building });
    assert.deepEqual(item.windows.map(w => w.minutes), item.windows.map(w => exact.b[w.windowId].minutes));
  }
});
