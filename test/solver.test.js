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
  const legacy = structuredClone(s);
  delete legacy.timeMode;
  assert.equal(await snapshotId(legacy, spec), id);
  assert.notEqual(await snapshotId({ ...s, timeMode: 'trueSolar' }, spec), id);
  for (const edit of [t => t.neighbors[0].refHeight = 0.9, t => t.date = '2026-01-21', t => t.a.segments.reverse()]) {
    const t = structuredClone(s);
    edit(t);
    assert.notEqual(await snapshotId(t, spec), id);
  }
});

test('移楼按每栋邻楼保留 6 m 和基准净距一半的较大值，手动 0.5 m 仍合法', () => {
  const s = preset();
  s.site.depth = 56;
  s.neighbors.push({ ...s.neighbors[0], z: 17.5, id: 'N2' });
  const c = { ...spec, lockedEdges: [], allowedActions: ['shift_s'] };
  s.b.z = 8;
  validate(s);
  const { legal, stats } = enumerate(s, c);
  assert.ok(stats.rejectedReasons.clearance > 0);
  assert.equal(Math.max(...legal.map(o => o.building.z)), 2);
  s.neighbors[1].z = 29;
  assert.equal(Math.max(...enumerate(s, c).legal.map(o => o.building.z)), 10);
  s.neighbors[1].x = 27;
  s.neighbors[1].z = 0;
  s.b.z = 0;
  const east = enumerate(s, { ...c, allowedActions: ['shift_ew', 'north_setback'] });
  assert.equal(Math.max(...east.legal.map(o => o.building.x)), 2);
});

test('真太阳时的求解结果与证据都按同一口径复算', async () => {
  const s = { ...preset(), timeMode: 'trueSolar' };
  const r = await solve(s, spec);
  assert.equal(r.status, 'FEASIBLE');
  const candidate = r.candidates[0], preview = { ...s, b: candidate.building };
  const exact = analyze(preview);
  for (const w of candidate.windows) assert.equal(w.minutes, exact.b[w.windowId].minutes);
  assert.ok(candidate.evidenceAnchors.length);
  for (const e of candidate.evidenceAnchors) {
    const point = exact.windows.find(w => w.id === e.windowId);
    assert.equal(trace(preview, e.mode, point, e.minute).blockerId, e.blockerPartId);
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

test('705 ㎡ / 240 分：整数两端均不满足，北退 4.7 m 首次同时满足面积和最不利窗', async () => {
  const r = await solve(preset(), { ...spec, minArea: 705 });
  assert.equal(r.status, 'FEASIBLE');
  const [best] = r.candidates;
  assert.deepEqual([best.building.segments.at(-1).n, best.area, best.worstWindow.minutes], [4.7, 706, 246]);
  assert.equal(r.stats.feasibleCount, 1);
  assert.equal(r.stats.legalCount, enumerate(preset(), { ...spec, minArea: 705 }).legal.length + 9);
});

test('侧退按东西两边分别细搜；南移含起点到首个整数的翻转，锁边仍生效', async () => {
  const side = await solve(preset(), { ...spec, allowedActions: ['side_setback'], minDirectMinutes: 186, minArea: 741 });
  assert.equal(side.status, 'FEASIBLE');
  assert.ok(side.candidates.some(o => o.building.segments.at(-1).w === 5.8));
  assert.ok(side.candidates.some(o => o.building.segments.at(-1).e === 5.9));
  const move = { ...spec, allowedActions: ['shift_s'], lockedEdges: [], minDirectMinutes: 190, preference: 'minimal_change' };
  const south = await solve(preset(), move);
  assert.equal(south.candidates[0].building.z, 0.4);
  assert.equal((await solve(preset(), { ...move, lockedEdges: ['S'] })).status, 'INFEASIBLE');
});

test('总可行性单独翻转也细搜，红线在相邻整数内时保留合法的末端', async () => {
  const c = { ...spec, minArea: 695, preference: 'maximize_margin' };
  const r = await solve(preset(), c);
  assert.equal(r.candidates[0].building.segments.at(-1).n, 5.2);
  const s = preset();
  s.site.depth = 17.4;
  const move = await solve(s, { ...spec, allowedActions: ['shift_s'], lockedEdges: [] });
  assert.equal(move.candidates[0].building.z, 3.7);
  assert.ok(move.candidates.every(o => validate({ ...s, b: o.building })));
});

test('基准场 240/680：保面积优先，整数北退 5 m 仍可选；证据整分命中', async () => {
  const s = preset(), r = await solve(s, spec, 7);
  assert.equal(r.sceneVersion, 7);
  assert.equal(r.status, 'FEASIBLE');
  assert.equal(r.baselineSummary.windows.length, 9);
  assert.equal(r.baselineSummary.worstWindow.minutes, 182);
  assert.equal(r.candidates[0].area, 706);
  const best = r.candidates.find(o => o.building.segments.at(-1).n === 5);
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
  assert.equal(sun.area, 706);
  assert.equal(sun.gapToMinArea, 54);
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
  assert.equal(min.candidates[0].changedVolume, 282);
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
