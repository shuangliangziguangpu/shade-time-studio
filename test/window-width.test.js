import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Group, Vector3 } from 'three';
import { templateScene } from '../src/templates.js';
import { example } from '../src/decision-state.js';
import { validate, windows, trace, windowEdgeMinutes } from '../src/engine/index.js';
import { solve } from '../src/engine/solver.js';
import { auditWindowWidth, recommendWidthSafe } from '../src/engine/window-width.js';
import { edgeRays } from '../src/solar-view.js';
import { clear } from '../src/model.js';

const t1 = templateScene('T1'), { constraints } = example('T1', t1);
const middle = 'N1-1F-W2';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('v2.3-final 实录 · T1 原候选全文、编号、边界与快照不变，日照池独立按面积取前五', async () => {
  const report = await solve(t1, constraints);
  assert.equal(report.snapshotId, '844892cfd1826a0a');
  assert.equal(report.stats.legalCount, 16);
  assert.equal(digest(report.candidates), '5d1c03555b38b5ef7524f9e0e60a7f5f92c02ed63e57c9849e2dbfdda055d988');
  assert.deepEqual(report.candidates.map(c => [c.candidateId, c.area]),
    [['CAND_12', 706], ['CAND_13', 704], ['CAND_14', 702], ['CAND_05', 700], ['CAND_15', 680]]);
  const conflict = await solve(t1, { ...constraints, minArea: 760 });
  assert.equal(conflict.snapshotId, 'b41225da0f9a00e0');
  assert.equal(conflict.stats.legalCount, 16);
  assert.deepEqual(conflict.candidates, []);
  assert.equal(digest(conflict.infeasibleBoundary), '5c0e25e4a85cab85ff9ebceffaf33ee14563e89262787d360830fcae4b462891');
  for (const r of [report, conflict, await solve(t1, { ...constraints, preference: 'maximize_margin' })]) {
    assert.deepEqual(r.sunPool.map(c => c.area), [706, 704, 702, 700, 680]);
    assert.deepEqual(Object.keys(r.sunPool[0]), ['candidateId', 'title', 'area', 'minDirectMinutes',
      'minSafetyMargin', 'building', 'worstWindow']);
  }
});

test('四朝向逐窗与单窗复算一致，立面自上而下、同层窗序递增，排除窗单列', () => {
  const scene = templateScene('T1');
  scene.neighbors = ['S', 'N', 'E', 'W'].map((face, i) => ({
    ...scene.neighbors[0], id: 'N' + (i + 1), face, x: [0, 0, -24, 24][i], z: [-22, 22, 0, 0][i],
    excluded: i ? [] : ['N1-2F-W3'],
  }));
  validate(scene);
  for (const mode of ['beijing', 'trueSolar']) {
    scene.timeMode = mode;
    if (mode === 'trueSolar') Object.assign(scene, { date: '2026-06-21', start: '05:00', end: '19:00' });
    const audit = auditWindowWidth(scene, scene.b);
    assert.equal(audit.protectedSummary.total, 35);
    assert.equal(audit.unprotectedSummary.total, 0);
    assert.equal(audit.facades.length, 4);
    if (mode === 'trueSolar') assert.ok(audit.windows.some(w => w.buildingId === 'N2' && w.edge3 > 0));
    for (const facade of audit.facades) {
      assert.deepEqual(facade.floors.map(f => f.floor), [3, 2, 1]);
      for (const f of facade.floors) assert.deepEqual(f.windows.map(w => w.column), [1, 2, 3]);
    }
    for (const win of windows(scene)) {
      const row = audit.windows.find(w => w.windowId === win.id);
      if (win.excluded) {
        assert.equal(row.status, 'EXCLUDED');
        assert.equal(row.edge3, null);
      } else {
        assert.equal(row.measurement, 'VALID');
        assert.equal(row.before3, windowEdgeMinutes(scene, 'before', win));
        assert.equal(row.edge3, windowEdgeMinutes(scene, 'b', win));
      }
    }
  }
});

test('端点越界及仅一个端点落入实体均不可测，不能记作零分或通过复核', () => {
  for (const face of ['S', 'E']) {
    const s = templateScene('T1');
    Object.assign(s.neighbors[0], { face, columns: 6, width: 4, depth: 4 });
    const audit = auditWindowWidth(s, s.b);
    assert.equal(audit.windows[0].status, 'OUT_OF_FACADE');
    assert.equal(audit.windows[0].edge3, null);
    assert.equal(windowEdgeMinutes(s, 'b', windows(s)[0]), null);
    assert.equal(audit.protectedSummary.total, 18);
    assert.ok(audit.protectedSummary.edgePass < 18);
  }
  const s = templateScene('T1');
  Object.assign(s.b, { x: 10.5, z: -16 });
  const win = windows(s)[1];
  assert.equal(trace(s, 'b', { ...win, x: win.x + 0.75 }, 720).blockerId, 'INVALID_ORIGIN');
  assert.notEqual(trace(s, 'b', win, 720).blockerId, 'INVALID_ORIGIN');
  const row = auditWindowWidth(s, s.b).windows[1];
  assert.equal(row.status, 'INVALID');
  assert.equal(row.edge3, null);
  assert.equal(windowEdgeMinutes(s, 'b', win), null);
});

test('T2 · 净损失分别使用建前中心和建前三点，未保护窗只看场景参考线', () => {
  const scene = templateScene('T2');
  const c = { ...constraints, minDirectMinutes: 85, maxLossMinutes: 270, protectedWindowIds: ['N1-1F-W1'] };
  const audit = auditWindowWidth(scene, scene.b, { constraints: c });
  const [a, b] = audit.windows;
  assert.deepEqual([a.beforeCenter, a.before3, a.goalCenter, a.goal3], [358, 352, 88, 85]);
  assert.deepEqual([a.center, a.edge3, a.status], [92, 67, 'CENTER_ONLY_RISK']);
  assert.deepEqual([b.goalCenter, b.goal3, b.status], [120, 120, 'BOTH_SHORT']);
  assert.equal(audit.protectedSummary.total, 1);
  assert.equal(audit.unprotectedSummary.total, 20);
  c.protectedWindowIds = [];
  const all = auditWindowWidth(scene, scene.b, { constraints: c });
  assert.equal(all.protectedSummary.total, 21);
  assert.equal(all.unprotectedSummary.total, 0);
  assert.deepEqual([all.windows[1].goalCenter, all.windows[1].goal3], [145, 140]);
});

test('T1 · 同一分钟求交，中心 246 / 三点 227，分歧在精确中点可回放', async () => {
  const { candidates: [first, next] } = await solve(t1, constraints);
  const audit = auditWindowWidth(t1, first.building, { constraints });
  const { total, edgePass, centerOnlyRisk, worstEdgeWindow: w } = audit.protectedSummary;
  assert.deepEqual([total, edgePass, centerOnlyRisk], [3, 2, 1]);
  assert.deepEqual([w.windowId, w.center, w.edge3, w.goal3, w.margin3, w.status],
    [middle, 246, 227, 240, -13, 'CENTER_ONLY_RISK']);
  assert.equal(audit.unprotectedSummary.total, 6);
  assert.ok(audit.windows.filter(w => !w.protected).every(w => w.goal3 === 120));
  const s = { ...t1, b: first.building }, win = windows(s)[1];
  assert.equal(first.building.segments.at(-1).n, 4.7);
  assert.equal(windowEdgeMinutes(s, 'b', win), 227);
  assert.deepEqual(w.divergenceRanges, [[566, 576], [874, 883]]);
  const d = w.divergenceMinute;
  assert.ok(d.minute >= 566 && d.minute < 576);
  assert.equal(d.midpoint, d.minute + 0.5);
  assert.deepEqual([d.leftBlocker, d.centerBlocker, d.rightBlocker], ['P_BASE', null, null]);
  assert.deepEqual([-0.75, 0, 0.75].map(x => trace(s, 'b', { ...win, x }, d.midpoint).blockerId),
    [d.leftBlocker, d.centerBlocker, d.rightBlocker]);
  const safe = auditWindowWidth(t1, next.building, { constraints }).protectedSummary;
  assert.deepEqual([safe.edgePass, safe.centerOnlyRisk], [3, 0]);
  const better = safe.worstEdgeWindow;
  assert.deepEqual([better.windowId, better.center, better.edge3, better.margin3, better.status],
    [middle, 268, 249, 9, 'OK']);
});

test('T1 · 760 和 680 两种底线均从 706 反推到 704，新增 22 个真实分钟', async () => {
  for (const minArea of [760, 680]) {
    const c = { ...constraints, minArea }, report = await solve(t1, c);
    assert.equal(report.status, minArea === 680 ? 'FEASIBLE' : 'INFEASIBLE');
    const original = structuredClone(report);
    const r = recommendWidthSafe(t1, c, report);
    assert.equal(r.found, true);
    assert.deepEqual([r.searchedCount, r.baseCandidate.area, r.recommended.area, r.recommended.building.segments.at(-1).n],
      [2, 706, 704, 4.8]);
    assert.equal(r.meetsCurrentMinArea, minArea === 680);
    assert.deepEqual([r.windowId, r.extraAreaCost, r.edgeGainMinutes, r.firstImprovedMinute], [middle, 2, 22, 682]);
    assert.deepEqual(r.gainedMinutesList, [682, 757].flatMap(start => Array.from({ length: 11 }, (_, i) => start + i)));
    const direct = (b, minute) => [-0.75, 0, 0.75].every(x =>
      trace({ ...t1, b }, 'b', { ...windows(t1)[1], x }, minute).blockerId === null);
    for (const m of r.gainedMinutesList) {
      assert.equal(direct(r.baseCandidate.building, m + 0.5), false);
      assert.equal(direct(r.recommended.building, m + 0.5), true);
    }
    assert.deepEqual(report, original);
    for (const count of [0, 1]) {
      assert.deepEqual(recommendWidthSafe(t1, c, { ...report, sunPool: report.sunPool.slice(0, count) }),
        { found: false, searchedCount: count, note: '已复核候选中未找到全部满足三点参考目标的方案' });
    }
  }
});

test('无可测全窗方案时只报告已复核范围，保护窗以外的越界不阻止建议', async () => {
  const s = templateScene('T1');
  Object.assign(s.neighbors[0], { width: 4, columns: 6 });
  const c = { ...constraints, protectedWindowIds: [], minDirectMinutes: 0, minArea: 0 };
  const report = await solve(s, c);
  assert.equal(report.status, 'ALREADY_SATISFIED');
  assert.equal(report.sunPool.length, 5);
  assert.deepEqual(recommendWidthSafe(s, c, report),
    { found: false, searchedCount: 5, note: '已复核候选中未找到全部满足三点参考目标的方案' });
  c.protectedWindowIds = [middle];
  const r = recommendWidthSafe(s, c, await solve(s, c));
  assert.equal(r.found, true);
  assert.deepEqual([r.searchedCount, r.extraAreaCost, r.edgeGainMinutes, r.firstImprovedMinute], [1, 0, 0, null]);
  assert.deepEqual(r.gainedMinutesList, []);
});

test('短射线 · 只在匹配窗位显示，起点、颜色和真实命中点随半分钟同步', () => {
  const scene = templateScene('T1'), win = windows(scene)[1], group = new Group();
  scene.b.segments.at(-1).n = 4.7;
  const state = { scene, win, shown: 'b', minute: 566.5 };
  for (const edgeEvidence of [null, { windowId: 'N1-1F-W1' }]) {
    edgeRays(group, { ...state, edgeEvidence }, () => assert.fail('不应展示标注'));
    assert.equal(group.children.length, 0);
  }
  state.edgeEvidence = { windowId: win.id, minute: 566.5 };
  for (const [n, minute, labels] of [
    [4.7, 566.5, ['西端 · 基座遮挡', '东端 · 直射']],
    [4.7, 682.5, ['西端 · 顶段遮挡', '东端 · 顶段遮挡']],
    [4.8, 682.5, ['西端 · 直射', '东端 · 直射']],
  ]) {
    scene.b.segments.at(-1).n = n;
    const tags = [];
    edgeRays(group, { ...state, minute }, (_, text) => tags.push(text));
    assert.deepEqual(tags, labels);
    const strokes = group.children.filter(m => m.geometry.type === 'CylinderGeometry');
    assert.equal(strokes.length, 2);
    for (const [i, x] of [-0.75, 0.75].entries()) {
      const point = { ...win, x }, ray = trace(scene, 'b', point, minute);
      const length = strokes[i].geometry.parameters.height;
      assert.ok(Math.abs(length - 10) < 1e-8);
      assert.equal(strokes[i].material.color.getHex(), ray.hit ? 0xcc4523 : 0xf0b429);
      assert.ok(strokes[i].position.distanceTo(new Vector3().copy(point).addScaledVector(ray.direction, 5)) < 1e-8);
      if (ray.hit) assert.ok(group.children.some(m => m.position.equals(ray.hit)));
    }
    clear(group);
  }
});

test('288 窗 · 4 栋 × 12 层 × 6 窗全立面单次试算', t => {
  const s = templateScene('T1');
  s.neighbors = Array.from({ length: 4 }, (_, i) => ({ ...s.neighbors[0], id: 'N' + (i + 1),
    x: (i - 1.5) * 20, floors: 12, toFloor: 12, columns: 6 }));
  validate(s);
  const start = performance.now();
  const audit = auditWindowWidth(s, s.b);
  t.diagnostic('288 窗 · ' + (performance.now() - start).toFixed(2) + ' ms');
  assert.equal(audit.windows.length, 288);
  assert.equal(audit.protectedSummary.total, 288);
  assert.ok(audit.windows.every(w => w.measurement === 'VALID' && Number.isInteger(w.edge3) && w.edge3 <= w.center));
});
