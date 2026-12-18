import test from 'node:test';
import assert from 'node:assert/strict';
import { preset, windows } from '../src/engine/index.js';
import { normalizeConstraints, solve } from '../src/engine/solver.js';
import { example } from '../src/decision-state.js';
import { relaxationOptions, spilloverAnalysis } from '../src/decision-insights.js';

async function protectNorth() {
  const scene = preset(2);
  const { constraints } = example('C', scene);
  constraints.protectedWindowIds = windows(scene).filter(w => w.buildingId === 'N1').map(w => w.id);
  const report = await solve(scene, constraints);
  return { scene, constraints, report, candidate: report.candidates[0] };
}

test('仅保 N1 时首选东移 4 m，N2 最低直射下降与最大单窗降幅分开计算', async () => {
  const { scene, constraints, report, candidate } = await protectNorth();
  const original = structuredClone({ scene, constraints, report });
  assert.equal(candidate.title, '整栋东移 4 m');
  assert.deepEqual([report.baselineSummary.minDirectMinutes, candidate.minDirectMinutes], [76, 147]);
  assert.deepEqual(spilloverAnalysis(scene, constraints, candidate), [{
    buildingId: 'N2', baselineMin: 119, candidateMin: 111, maxLossMinutes: 67, belowCount: 4,
    newBelowCount: 0, worstWindowId: 'N2-4F-W3',
  }]);
  assert.deepEqual({ scene, constraints, report }, original);
  scene.threshold = 115;
  assert.equal(spilloverAnalysis(scene, constraints, candidate)[0].newBelowCount, 4);
});

test('全选与留空都保护所有未排除窗，部分保护时按窗剔除已选与排除项', async () => {
  const { scene, constraints, candidate } = await protectNorth();
  const all = windows(scene).map(w => w.id);
  for (const ids of [[], all])
    assert.deepEqual(spilloverAnalysis(scene, { ...constraints, protectedWindowIds: ids }, candidate), []);
  scene.neighbors[1].excluded = ['N2-4F-W3', 'N2-1F-W1'];
  constraints.protectedWindowIds.push('N2-2F-W1');
  const [g] = spilloverAnalysis(scene, constraints, candidate);
  assert.equal(g.belowCount, 2);
  assert.equal(g.maxLossMinutes, 65);
  assert.equal(g.worstWindowId, 'N2-1F-W2');
});

test('从已编辑 B 起算时保留原 B 作为参照，直接重算候选几何', async () => {
  const { scene, constraints, candidate } = await protectNorth();
  scene.a = structuredClone(candidate.building);
  constraints.basePlan = 'b';
  const [g] = spilloverAnalysis(scene, constraints, candidate);
  assert.deepEqual([g.baselineMin, g.candidateMin, g.maxLossMinutes], [119, 111, 67]);
  const still = spilloverAnalysis(scene, constraints, { building: scene.b });
  assert.equal(still[0].maxLossMinutes, 0);
  assert.equal(still[0].newBelowCount, 0);
});

test('示例 B 以真实双边界生成 706 ㎡、182 分与操作扩展，逐项校验且不改原约束', async () => {
  const scene = preset(), { constraints } = example('B', scene);
  const original = structuredClone(constraints);
  const report = await solve(scene, constraints);
  const options = relaxationOptions(scene, constraints, report);
  assert.deepEqual(options.map(o => [o.id, o.patch]), [
    ['RELAX_AREA', { minArea: 706 }],
    ['RELAX_SUN', { minDirectMinutes: 182 }],
    ['EXPAND_ACTIONS', { allowedActions: ['north_setback', 'shift_ew', 'side_setback'] }],
  ]);
  assert.equal(options[0].label, '楼面底线调至 706 ㎡');
  assert.equal(options[1].label, '直射下限调至 182 分');
  for (const { patch } of options) normalizeConstraints(scene, { ...constraints, ...patch });
  for (const { patch } of options.slice(0, 2)) {
    const spec = { ...constraints, ...patch };
    const trial = await solve(scene, spec);
    assert.ok(trial.candidates.length);
    assert.deepEqual(relaxationOptions(scene, spec, trial), []);
  }
  assert.deepEqual(constraints, original);
});

test('无对应日照边界时不虚构楼面值，净损失过严时只放宽实际受限项', async () => {
  const scene = preset(), { constraints } = example('B', scene);
  const impossible = { ...constraints, minDirectMinutes: 1440 };
  const r = await solve(scene, impossible);
  assert.equal(r.infeasibleBoundary.bestMeetingSun, null);
  const opts = relaxationOptions(scene, impossible, r);
  assert.deepEqual(opts.map(o => o.id), ['RELAX_SUN', 'EXPAND_ACTIONS']);
  const loss = { ...constraints, minDirectMinutes: 0, maxLossMinutes: 0 };
  const limited = relaxationOptions(scene, loss, await solve(scene, loss));
  assert.equal(limited[0].id, 'RELAX_LOSS');
  assert.ok(limited[0].patch.maxLossMinutes > 0);
});

test('仅有单侧边界且动作已开时，补充不重复的起点或参考线试算', async () => {
  const scene = preset(), { constraints } = example('B', scene);
  const spec = { ...constraints, maxFloorCut: 4,
    allowedActions: ['north_setback', 'shift_ew', 'side_setback', 'shift_s', 'lower_floors'] };
  for (const [change, alternative] of [
    [{ minDirectMinutes: 1440, minArea: 0 }, { minDirectMinutes: scene.threshold }],
    [{ minArea: 1000 }, { minArea: 800 }],
  ]) {
    const c = { ...spec, ...change };
    const opts = relaxationOptions(scene, c, await solve(scene, c));
    assert.equal(opts.length, 2);
    assert.deepEqual(opts[1].patch, alternative);
    assert.notDeepEqual(opts[0].patch, opts[1].patch);
    for (const { patch } of opts) normalizeConstraints(scene, { ...c, ...patch });
  }
  const night = { ...scene, start: '00:00', end: '04:00' };
  const dark = { ...spec, minArea: 0, minDirectMinutes: 120 };
  const options = relaxationOptions(night, dark, await solve(night, dark));
  assert.deepEqual(options.map(o => o.patch), [{ minDirectMinutes: 0 }, { minDirectMinutes: 60 }]);
  assert.match(options[1].label, /试算/);
  const one = { ...dark, minDirectMinutes: 1, lockedEdges: [] };
  const last = relaxationOptions(night, one, await solve(night, one));
  assert.deepEqual(last.map(o => o.patch), [
    { minDirectMinutes: 0 }, { minDirectMinutes: 0, preference: 'maximize_margin' },
  ]);
  assert.match(last[1].label, /0 分.*余量优先/);
  for (const { patch } of last) normalizeConstraints(night, { ...one, ...patch });
});
