import test from 'node:test';
import assert from 'node:assert/strict';
import { preset } from '../src/engine/index.js';
import { solve } from '../src/engine/solver.js';
import { validateDraft, validateComparison, validateNegotiation, chipOf } from '../server/ai-protocol.js';

const scene = preset();
const constraints = { basePlan: 'a', protectedWindowIds: [], minDirectMinutes: 240, maxLossMinutes: null,
  minArea: 680, lockedEdges: ['S'], allowedActions: ['north_setback'], maxFloorCut: 0, preference: 'preserve_area' };
const report = await solve(scene, constraints);
const selected = report.candidates[0];
const boundary = (await solve(scene, { ...constraints, minArea: 760 })).infeasibleBoundary;
const rejected = fn => assert.throws(fn, { code: 'AI_PROTOCOL_REJECTED' });

test('转译：合法草案与歧义澄清；忽略外部诉求、越界窗、私塞数值或附加字段均拒收', () => {
  const valid = { constraints, needsClarification: false, questions: [] };
  assert.deepEqual(validateDraft(valid, scene, '只允许北退'), valid);
  const clarified = { ...valid, needsClarification: true, questions: ['是否忽略地铁距离，仅试算直射？'] };
  assert.deepEqual(validateDraft(clarified, scene, '离地铁更近'), clarified);
  for (const text of ['预测房价', '离地铁更近']) rejected(() => validateDraft(valid, scene, text));
  for (const patch of [{ extra: 0 }, { needsClarification: 'true' }, { needsClarification: true },
    { constraints: { ...constraints, protectedWindowIds: ['N4-1F-W1'] } },
    { constraints: { ...constraints, minutes: 999 } }, { constraints: { ...constraints, minArea: -1 } }]) {
    rejected(() => validateDraft({ ...valid, ...patch }, scene, '北退'));
  }
});

test('对比：候选和证据必须属于同一个选择，逐字段匹配；拒绝审批、健康、售价和编造数字', () => {
  const chip = chipOf(selected.evidenceAnchors[0]);
  const valid = { recommendedCandidateId: selected.candidateId, summary: '建议先核对遮挡变化，再权衡楼面代价。', evidenceChips: [chip] };
  assert.deepEqual(validateComparison(valid, selected), valid);
  for (const patch of [{ minute: 1440 }, { minute: chip.minute + 1 }, { windowId: 'N4-2F-W2' },
    { blockerPartId: 'P_FAKE' }, { mode: 'before' }, { source: 'fake' }]) {
    rejected(() => validateComparison({ ...valid, evidenceChips: [{ ...chip, ...patch }] }, selected));
  }
  for (const id of ['CAND_99', report.candidates[1].candidateId]) {
    rejected(() => validateComparison({ ...valid, recommendedCandidateId: id }, selected));
  }
  for (const summary of ['保证通过规划审批', '必然合规', '提升售价', '改善室内采光', '有益健康', '日照999分钟', '增加一百平方米', '已经达标']) {
    rejected(() => validateComparison({ ...valid, summary }, selected));
  }
});

test('谈判：只能引用两条真实边界；拦截虚构候选、同时达标和越权结论', () => {
  const option = { boundaryCandidateId: boundary.bestWithinArea.candidateId, suggestion: '先协商日照要求。' };
  const valid = { summary: '面积与时长目标需要取舍。', relaxationOptions: [option] };
  assert.deepEqual(validateNegotiation(valid, boundary), valid);
  for (const patch of [{ summary: '已找到同时满足全部约束的方案' }, { summary: '保证通过规划审批' },
    { relaxationOptions: [{ ...option, boundaryCandidateId: 'CAND_99' }] },
    { relaxationOptions: [{ ...option, suggestion: '两项均可达标' }] }, { relaxationOptions: [] }]) {
    rejected(() => validateNegotiation({ ...valid, ...patch }, boundary));
  }
  rejected(() => validateNegotiation(valid, { ...boundary, bestWithinArea: null }));
});
