import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { example } from '../src/decision-state.js';
import { solarTerms, templateScene } from '../src/templates.js';
import { analyze, trace, windowWidthPoints } from '../src/engine/index.js';
import { actions, solve } from '../src/engine/solver.js';
import { auditDualSolarTerms } from '../src/engine/solar-audit.js';
import { computeParetoFrontier, unpackPareto } from '../src/engine/pareto.js';

function fixture(id = 'T1', key = id) {
  const scene = templateScene(id);
  const { constraints } = example(key, scene);
  const candidate = structuredClone(scene.b);
  if (id === 'T1') candidate.segments.at(-1).n = 4.8;
  return { scene, constraints, candidate };
}

test('T1 两日独立复核 · 三层基座与北退 4.8 m 冬至逐分钟三点序列一致', () => {
  const { scene, constraints, candidate } = fixture();
  const input = structuredClone({ scene, constraints, candidate });
  const { majorCold, winterSolstice, baseUpperBound: bound } = auditDualSolarTerms(scene, constraints, candidate);
  assert.deepEqual({ scene, constraints, candidate }, input);
  assert.deepEqual([majorCold.date, majorCold.minCenter, majorCold.minEdge3, majorCold.centerMargin, majorCold.edgeMargin],
    [solarTerms.大寒, 268, 249, 28, 9]);
  assert.deepEqual([winterSolstice.date, winterSolstice.minCenter, winterSolstice.minEdge3,
    winterSolstice.centerMargin, winterSolstice.edgeMargin], [solarTerms.冬至, 165, 145, -75, -95]);
  assert.equal(bound.applicable, true);
  assert.equal(bound.unreachableByTopOnly, true);
  assert.equal(bound.majorCold.unreachableByTopOnly, false);
  assert.equal(bound.winterSolstice.unreachableByTopOnly, true);
  assert.deepEqual([bound.bottleneckWindowId, bound.baseCenterMax, bound.baseEdgeMax], ['N1-1F-W2', 165, 145]);
  assert.deepEqual(bound.baseOnlyBuilding, scene.a);
  const day = { ...scene, date: solarTerms.冬至, b: candidate };
  const base = { ...day, b: bound.baseOnlyBuilding };
  const results = analyze(day);
  for (const row of winterSolstice.windows) {
    const win = results.windows.find(w => w.id === row.windowId);
    const reference = bound.winterSolstice.windows.find(w => w.windowId === win.id);
    assert.deepEqual(row.directRanges, reference.directRanges);
    const points = windowWidthPoints(day, win);
    for (let m = 480; m < 960; m++) {
      const direct = s => points.map(p => trace(s, 'b', p, m + 0.5).blockerId === null);
      const expected = direct(base);
      assert.deepEqual(direct(day), expected);
      assert.equal(row.directRanges.some(([a, b]) => a <= m && m < b), expected.every(Boolean));
    }
  }
  const w = results.windows.find(w => w.id === bound.bottleneckWindowId);
  assert.equal(trace(base, 'b', w, bound.winterSolstice.evidenceMinute).blockerId, 'P_BASE');
});

test('固定下段的前提 · 平移、穿透基座减层、单段、未知动作和已变动的下段均不得给出上界', () => {
  const { scene, constraints, candidate } = fixture();
  const check = (patch, building = candidate) => auditDualSolarTerms(scene, { ...constraints, ...patch }, building).baseUpperBound;
  const invalid = { applicable: false, reason: '当前动作允许移动或削减基座，不适用固定基座上界结论' };
  for (const action of ['shift_ew', 'shift_s', 'move_neighbor', 'edit_window'])
    assert.deepEqual(check({ allowedActions: ['north_setback', action] }), invalid);
  assert.deepEqual(check({ basePlan: 'a' }), invalid);
  assert.deepEqual(check({}, { ...candidate, x: 1 }), invalid);
  const cut = { allowedActions: ['side_setback', 'lower_floors'], maxFloorCut: 2 };
  assert.deepEqual(check(cut), invalid);
  assert.equal(check({ ...cut, maxFloorCut: 1 }).applicable, true);
  scene.b.segments[0].floors = 2;
  scene.b.segments.splice(1, 0, { ...scene.b.segments[1], n: 0.2 });
  const three = check({}, scene.b);
  assert.deepEqual(three.baseOnlyBuilding.segments, scene.b.segments.slice(0, 2));
});

test('两日保留原时制、时段、参考高与排除范围，净损失按当日建前值，越界不记零', () => {
  const { scene, constraints, candidate } = fixture();
  Object.assign(scene, { date: solarTerms.夏至, timeMode: 'trueSolar', start: '09:05', end: '15:48' });
  Object.assign(scene.neighbors[0], { width: 4, columns: 6, refHeight: 0.9, excluded: ['N1-1F-W2'] });
  Object.assign(constraints, { protectedWindowIds: [], minDirectMinutes: 0, maxLossMinutes: 30 });
  const before = structuredClone(scene);
  const r = auditDualSolarTerms(scene, constraints, candidate);
  for (const d of [r.majorCold, r.winterSolstice]) {
    const raw = analyze({ ...scene, b: candidate, date: d.date });
    assert.equal(d.windows.length, 17);
    assert.equal(d.minEdge3, null);
    for (const w of d.windows) {
      assert.equal(w.center, raw.b[w.windowId].minutes);
      assert.equal(w.goalCenter, Math.max(0, raw.before[w.windowId].minutes - 30));
      if (w.edge3 !== null) assert.equal(w.goal3, Math.max(0, w.before3 - 30));
    }
  }
  assert.deepEqual(scene, before);
});

function dominates(a, b) {
  const diff = [a.area - b.area, a.minSafetyMargin - b.minSafetyMargin, b.maxProtectedLoss - a.maxProtectedLoss];
  return diff.every(n => n >= 0) && diff.some(n => n > 0);
}

function checkFrontier({ frontier, dominated, totalLegal }) {
  assert.equal(frontier.length + dominated.length, totalLegal);
  assert.equal(new Set([...frontier, ...dominated].map(p => p.candidateId)).size, totalLegal);
  for (const p of frontier) {
    assert.ok(p.isFrontier && p.building);
    assert.ok(!frontier.some(q => dominates(q, p)));
  }
  for (const p of dominated) {
    assert.ok(frontier.some(q => dominates(q, p)));
    assert.deepEqual(Object.keys(p).sort(), ['area', 'candidateId', 'feasible', 'maxProtectedLoss',
      'minDirectMinutes', 'minSafetyMargin', 'title']);
  }
}

test('T2 全窗保护 · 同面积 4/6/8 m 的最不利直射和单窗下降形成三目标权衡', async () => {
  const { scene, constraints } = fixture('T2');
  const { pareto, candidates, stats } = await solve(scene, constraints);
  assert.equal(pareto.totalLegal, stats.legalCount);
  assert.ok(pareto.frontier.length > 5);
  checkFrontier(pareto);
  for (const [x, min, loss] of [[4, 125, 35], [6, 136, 42], [8, 149, 44]]) {
    const p = pareto.frontier.find(o => o.area === 1000 && o.building.x === x);
    assert.deepEqual([p.minDirectMinutes, p.minSafetyMargin, p.maxProtectedLoss, p.feasible, p.is2DFrontier],
      [min, min - 120, loss, true, x === 8]);
    assert.equal(p.marginalMinPer10Sqm, null);
    const row = candidates.find(o => o.candidateId === p.candidateId).windows.find(w => w.windowId === 'N1-1F-W3');
    assert.deepEqual([row.baselineMinutes, row.minutes], [213, 213 - loss]);
    assert.equal(p.lossWindowId, row.windowId);
  }
});

test('精确非支配 · 保留并列解，二维拐点和相邻交换率不受枚举顺序影响', () => {
  const data = [[80, 20, 0], [100, 0, 0], [90, 16, 0], [90, 16, 0], [90, 16, 4], [70, 12, 3]];
  const options = data.map(([area, minSafetyMargin, loss], i) => ({
    candidateId: String(i), title: String(i), area, minSafetyMargin, minDirectMinutes: minSafetyMargin + 120,
    areaDelta: area - 100, windows: [{ windowId: 'A', deltaVsBaseline: -loss, baselineMinutes: 200 },
      { windowId: 'B', deltaVsBaseline: 60 }], worstWindow: { windowId: 'A' }, building: templateScene('T1').b,
  }));
  const original = structuredClone(options);
  const r = computeParetoFrontier(options, { minArea: 90 }, true);
  assert.deepEqual(options, original);
  assert.equal(r.capped, true);
  checkFrontier(r);
  assert.equal(r.frontier.length, 4);
  for (const p of r.frontier) {
    assert.equal(p.isKnee, p.area === 90);
    assert.equal(p.is2DFrontier, true);
    assert.equal(p.marginalMinPer10Sqm, p.area === 100 ? null : p.area === 90 ? 16 : 4);
    assert.equal(p.feasible, p.area >= 90);
  }
});

test('Batch 1 原候选、快照与合法数不变，前沿 JSON 往返无损且体积受控', async t => {
  for (const [id, key, snapshot, count, hash] of [
    ['1', 'A', 'ca341baca642ef5c', 18, 'f129770e108d12980f16a5b02c4d6b262d9bcf6e0b3bdcc989c468e48b8e3496'],
    ['2', 'C', '095acc4e8e244b03', 65, '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945'],
    ['T1', 'T1', '844892cfd1826a0a', 16, '5d1c03555b38b5ef7524f9e0e60a7f5f92c02ed63e57c9849e2dbfdda055d988'],
    ['T2', 'T2', 'fda7a0880ebc7473', 42, 'a00b56bd3f84b76b28c7914c42a6bb9b94d1434b521ac5ad15275445353a1c63'],
  ]) {
    const { scene, constraints } = fixture(id, key);
    const report = await solve(scene, constraints);
    const { pareto, ...old } = report;
    assert.equal(Object.getOwnPropertyDescriptor(report, 'pareto').writable, false);
    assert.deepEqual([old.snapshotId, old.stats.legalCount, pareto.totalLegal], [snapshot, count, count]);
    assert.equal(createHash('sha256').update(JSON.stringify(old.candidates)).digest('hex'), hash);
    const text = JSON.stringify(report), size = Buffer.byteLength(text), extra = size - Buffer.byteLength(JSON.stringify(old));
    t.diagnostic(id + ' · ' + size + ' B · 前沿新增 ' + extra + ' B');
    assert.ok(size < 64 * 1024 && extra < 6 * 1024);
    const restored = unpackPareto(JSON.parse(text).pareto);
    assert.deepEqual(restored, pareto);
    checkFrontier(restored);
    assert.equal(pareto.capped, old.stats.capped);
  }
});

test('T2 全动作触及 96 组上限 · 逐项恢复楼段与 CAND 编号，前沿增量小于 6 KiB', async t => {
  const { scene, constraints } = fixture('T2');
  const report = await solve(scene, { ...constraints, allowedActions: actions });
  const { pareto, ...old } = report;
  assert.equal(pareto.totalLegal, 96);
  assert.equal(pareto.capped, true);
  const json = JSON.stringify(report);
  const extra = Buffer.byteLength(json) - Buffer.byteLength(JSON.stringify(old));
  assert.deepEqual(unpackPareto(JSON.parse(json).pareto), pareto);
  checkFrontier(pareto);
  t.diagnostic('96 组 · ' + Buffer.byteLength(json) + ' B · 前沿新增 ' + extra + ' B');
  assert.ok(extra < 6144 && Buffer.byteLength(json) < 65536);
});
