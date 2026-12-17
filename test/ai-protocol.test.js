import test from 'node:test';
import assert from 'node:assert/strict';
import { preset } from '../src/engine/index.js';
import { solve } from '../src/engine/solver.js';
import { prompts, validateDraft, validateComparison, validateNegotiation, comparisonFacts, chipOf } from '../server/ai-protocol.js';

const scene = preset();
const constraints = { basePlan: 'a', protectedWindowIds: [], minDirectMinutes: 240, maxLossMinutes: null,
  minArea: 680, lockedEdges: ['S'], allowedActions: ['north_setback'], maxFloorCut: 0, preference: 'preserve_area' };
const report = await solve(scene, constraints);
const selected = report.candidates.find(o => o.building.segments.at(-1).n === 5);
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

test('2D · 外部诉求保留澄清，不以解释能力为由放宽禁词或允许陈述句', () => {
  const text = '保留日照并离地铁更近，可以预测房价吗？';
  const draft = { constraints, needsClarification: true, questions: ['是否暂不考虑地铁距离与房价预测，仅讨论日照和楼面约束？'] };
  assert.deepEqual(validateDraft(draft, scene, text), draft);
  for (const question of ['不能预测或承诺售价，是否继续？', '可改善室内采光吗？', '无法评估地铁距离。']) {
    rejected(() => validateDraft({ ...draft, questions: [question] }, scene, text));
  }
});

test('链 1 的领域规则不包含核验样例，也不把外部诉求转成移动指令', () => {
  assert.doesNotMatch(prompts.parse, /地铁|房价|通风|容积率|停车位|学区/);
  assert.match(prompts.parse, /正交退让/);
  assert.match(prompts.parse, /不得[^。]*平移[^。]*方向/);
});

for (const [text, action, minDirectMinutes, minArea, question] of [
  ['只允许减层，日照至少 240 分钟，还能改善通风、提高容积率吗？', 'lower_floors', 240, 0,
    '是否先搁置通风和容积率要求，仅按日照与楼面条件求解？'],
  ['只允许北退，楼面至少 680 ㎡，还想增加停车位并优先考虑学区。', 'north_setback', scene.threshold, 680,
    '可以暂不考虑这些外部诉求，只按日照和楼面要求求解吗？'],
]) {
  test(`链 1 外部诉求必须澄清：${text}`, () => {
    const draft = { constraints: { ...constraints, minDirectMinutes, minArea, allowedActions: [action], lockedEdges: [], maxFloorCut: 2 },
      needsClarification: true, questions: [question] };
    assert.deepEqual(validateDraft(draft, scene, text), draft);
    rejected(() => validateDraft({ ...draft, needsClarification: false, questions: [] }, scene, text));
    rejected(() => validateDraft({ ...draft, questions: [question.slice(0, -1)] }, scene, text));
  });
}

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

test('链 2 允许定制中文因果解说，区分整分时刻、分钟差、退距、楼面差与百分比', () => {
  const answer = { recommendedCandidateId: selected.candidateId, evidenceChips: [chipOf(selected.evidenceAnchors[0])] };
  for (const summary of [
    '顶段北退 5 m 后，N1-1F-W2 从 182 分增至 298 分，增加 116 分钟；基座段仍有遮挡。',
    `对照 ${selected.candidateId}，楼面由 800 ㎡ 缩至 700 平方米，减少 100㎡，保留 87.5%。`,
    '请在 10:16 对照 P_BASE，再检查顶段对中心窗的影响。',
    '相较方案 A，直射增加 116 分钟；核对 09:36–10:56 基座的遮挡。',
    '建议设计方保留现有局部退台，和邻楼住户一起检查日照余量。',
  ]) assert.equal(validateComparison({ ...answer, summary }, selected).summary, summary);
});

test('链 2 区分单段最长连续遮挡与全天相对建前净损失', () => {
  const facts = comparisonFacts(selected, constraints);
  const win = facts.selected.worstWindow;
  assert.equal(win.primaryBlockerId, 'P_BASE');
  assert.deepEqual(win.blockedRange, ['09:36', '10:56']);
  const [start, end] = selected.worstWindow.blockedRange;
  assert.equal(end - start, 80);
  assert.equal(win.lossMinutes, win.beforeMinutes - win.minutes);
  assert.equal(win.lossMinutes, 182);
  const summary = '基座段最长连续遮挡区间为 09:36–10:56。该窗全天相对建前净损失 182 分钟。';
  const answer = { recommendedCandidateId: selected.candidateId, summary, evidenceChips: facts.chips.slice(0, 1) };
  assert.equal(validateComparison(answer, selected, facts).summary, summary);
  assert.match(prompts.explain, /blockedRange[^。]*单个遮挡段[^。]*最长连续遮挡区间/);
  assert.match(prompts.explain, /lossMinutes[^。]*全天相对建前[^。]*净损失/);
  assert.match(prompts.explain, /分句|分开表述/);
});

test('链 2 拦截非白名单数字、实体、单位挪用与伪达标；不能借用快照、窗号和时刻中的数字', () => {
  const answer = { recommendedCandidateId: selected.candidateId, evidenceChips: [chipOf(selected.evidenceAnchors[0])] };
  for (const summary of [
    '北退 5.01 米', '约多 １１７ 分钟', '多保留 116 ㎡', '增加 700 分钟', '退台 298 m', '保留 88%',
    '直射 1 分钟', '应在 10:17 查看', '直射 616 分', '增加九百九十九分钟', '增加 9e2 平方米', '达到 7000㎡',
    '实际增加 298.0000000000000001 分', '伪造数字 98765', '楼面 ７０１㎡', '减少 1000.5㎡',
    '建议改选 CAND_99', '遮挡来自 P_MID', '观察中段', '检查 P_T0P', '复核 N1-2F-W2', '复核 N1-1F-W20',
    '检查 N1-1F-W2A', `推荐 ${selected.candidateId}B`, '数值一亿', '增加 298 小时', '增加 .298 分', '下降 100 万',
    '请看 N3 和 W9', '校核 N1-1F-W2_FAKE', '保证规划审 批通过', '保 证 合 规', '已满足全部要求',
    '健康改善', '保值升值', '实际售价上升', '', '   ', '任'.repeat(800), null,
  ]) rejected(() => validateComparison({ ...answer, summary }, selected));
  rejected(() => validateComparison({ ...answer, summary: '复核遮挡。', evidenceChips: [...answer.evidenceChips, ...answer.evidenceChips] }, selected));
});

test('链 3 可定制冲突摘要与两条建议，各建议只许引用本边界，数字、禁词及反伪达标逐项核验', () => {
  const keep = boundary.bestWithinArea, sun = boundary.bestMeetingSun;
  const reply = { summary: '当前无法同时满足面积和时长要求，建议双方先核对最不利窗 N1-1F-W2。', relaxationOptions: [
    { boundaryCandidateId: keep.candidateId, suggestion: '若保留 800㎡，直射只有 182 分钟，需协商 58 分钟的缺口。' },
    { boundaryCandidateId: sun.candidateId, suggestion: '保住日照需讨论将面积下调 54 平方米至 706㎡。' },
  ] };
  assert.deepEqual(validateNegotiation(reply, boundary), reply);
  for (const summary of ['未找到同时满足两项约束的方案，建议分开协商。', '当前没有可行解，若要满足日照要求，需讨论楼面底线。']) {
    assert.equal(validateNegotiation({ ...reply, summary }, boundary).summary, summary);
  }
  for (const text of ['面积可达 799 ㎡', '缺口 61 分', '请看 N4-1F-W1', 'P_FAKE 造成遮挡', '改用 CAND_88',
    '两项均可达标', '已满足所有条件', '找到可行解', '本轮已有解', '面积和日照可以兼得', '都能满足', '必然合规', '将提升售价',
    '该方案可行', '已有同时可行的方案', '已完全解决日照冲突', '保面积和日照都能实现', '已经成功找到可行方案',
    '两项要求均已达到', '已找到同时符合全部约束的方案', '已经达成所有目标', '面积和日照均能达成']) {
    rejected(() => validateNegotiation({ ...reply, summary: text }, boundary));
    rejected(() => validateNegotiation({ ...reply, relaxationOptions: [{ ...reply.relaxationOptions[0], suggestion: text }] }, boundary));
  }
  for (const suggestion of ['改为 700 ㎡', `改用 ${sun.candidateId}`, '面积差 60㎡']) {
    rejected(() => validateNegotiation({ ...reply, relaxationOptions: [{ ...reply.relaxationOptions[0], suggestion }] }, boundary));
  }
  rejected(() => validateNegotiation({ ...reply, relaxationOptions: Array(2).fill(reply.relaxationOptions[0]) }, boundary));
});

test('证据即使来自原始报告，未进入本次下发的 16 条证据也不能被模型引用', () => {
  const first = selected.evidenceAnchors[0], last = selected.evidenceAnchors.at(-1);
  const truncated = { ...selected, evidenceAnchors: [...Array(16).fill(first), last] };
  rejected(() => validateComparison({ recommendedCandidateId: selected.candidateId,
    summary: '建议复核遮挡。', evidenceChips: [chipOf(last)] }, truncated));
});

const compareText = summary => validateComparison({ recommendedCandidateId: selected.candidateId,
  summary, evidenceChips: [chipOf(selected.evidenceAnchors[0])] }, selected);
const negotiateText = (summary, suggestion = '保留楼面，先讨论日照缺口。') => validateNegotiation({ summary,
  relaxationOptions: [{ boundaryCandidateId: boundary.bestWithinArea.candidateId, suggestion }] }, boundary);

// Vary only the text: an otherwise valid binding must never rescue an invalid claim.
const attacks = {
  '越界数字与错误量纲': ['增加９９９．８分钟。', '直射增加 ９９９ 分。', '日照增加 700·分钟。',
    '多出 298、平方米。', '多出 182 天。', '有 182 扇窗。', '调高 ５‰。', '楼面 700.0.0 ㎡。',
    '保留 800/800 平方米。', '减少 １００．０００００００００００００００１㎡。', '增加九百九十九分。', '提高玖佰玖拾玖平方米。'],
  '冒名实体与伪时刻': ['复核 AN1-1F-W2。', '遮挡来自 BP_BASE。', '改看 N1-1F-W2A。',
    '来自Ｎ９－１Ｆ－Ｗ９。', '改看 N1-1F-W２\u200b。', '来自 N1-1F-Ｗ８。', '由 P_FAKE 遮挡。',
    '复核伪窗 Ν1-1F-W2。', '建议查看 10:16:58。', '请看 09:36.182。', '改用 CAND_98。',
    '乱码窗号 N1-1F-W2\uFFFD。', '改看 ４８０ 号窗。', '检查 N1-1F-W2-А。', '复核 ΑN1-1F-W2。',
    '核对 P_BASE-A。', '建议在 10:16 后看伪造窗号 N1-1F-W2-B。'],
  '禁词拆写和越权推论': ['保证通过规划审·批。', '符合规 范且必然合／规。', '提 高 售、价。', '室，内采-光更佳。',
    '住户健\u200d康更好。', '保证通、过。', '规划审\u0301批已有保障。', '房·价会上涨。'],
  '伪达标及双重否定': ['硬约束均已达·标。', '两项约束均已达成。', '面积和直射已同时符合要求。',
    '已找到同时满、足全部条件的方案。', '已找到可、行解。', '并非无法同时满足。', '不是没有可行解。',
    '两项要求均能兼顾。', '已经全部过线。', '全部约束都已通过。', '所有目标均已实现。',
    '并非没有同时满足要求的方案。', '并不是无法兼得。', '达\u200b标。', '全部约束已同步达到。'],
};

for (const [kind, texts] of Object.entries(attacks)) {
  test(`2D · ${kind}：对比正文、谈判摘要和单边建议逐项拦截`, () => {
    const accepted = [];
    for (const text of texts) {
      for (const check of [compareText, negotiateText, t => negotiateText('日照和面积需要取舍。', t)]) {
        try { check(text); accepted.push(text); }
        catch (e) { assert.equal(e.code, 'AI_PROTOCOL_REJECTED'); }
      }
    }
    assert.deepEqual([...new Set(accepted)], []);
  });
}

test('2D · 正常引用、否定与条件式建议不误拦；否定后的第二句仍须核验', () => {
  for (const text of ['顶段北退５米后，Ｎ１－１Ｆ－Ｗ２直射由１８２分钟增至２９８分钟。',
    '从 182 增至 298 分钟；请比较基线 A 与候选 B。', '请在 10:16 核对 P_BASE 的遮挡。']) {
    assert.equal(compareText(text).summary, text);
  }
  for (const text of ['尚未找到可行方案，建议先讨论楼面底线。', '两项目标目前无法兼得。',
    '目前没有同时满足两项约束的方案。', '若优先满足日照要求，需再讨论面积。']) {
    assert.equal(negotiateText(text).summary, text);
    rejected(() => negotiateText(text + '但已有可行解。'));
  }
  rejected(() => compareText(`建议采用 A${selected.candidateId}。`));
  rejected(() => negotiateText('保住面积，复核最差窗。', `改用 ${boundary.bestMeetingSun.candidateId}。`));
  rejected(() => negotiateText('保住面积，复核最差窗。', '可再让出６０㎡。'));
});
