import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { cases } from '../scripts/ablation-cases.mjs';
import { createAiService } from '../server/ai-service.js';
import { preset } from '../src/engine/index.js';
import { solve } from '../src/engine/solver.js';
import { example } from '../src/decision-state.js';
import { prompts, validateDraft, validateComparison, validateNegotiation, comparisonFacts, chipOf, comparisonSummary, negotiationSummary } from '../server/ai-protocol.js';

const scene = preset();
const constraints = { basePlan: 'a', protectedWindowIds: [], minDirectMinutes: 240, maxLossMinutes: null,
  minArea: 680, lockedEdges: ['S'], allowedActions: ['north_setback'], maxFloorCut: 0, preference: 'preserve_area' };
const report = await solve(scene, constraints);
const selected = report.candidates.find(o => o.building.segments.at(-1).n === 5);
const boundary = (await solve(scene, { ...constraints, minArea: 760 })).infeasibleBoundary;
const rejected = fn => assert.throws(fn, { code: 'AI_PROTOCOL_REJECTED' });

const draft = { constraints, needsClarification: false, questions: [], unmappedPhrases: [], fieldSpans: {} };

test('v2.2-m3 三段提示词 UTF-8 字节锁', () => {
  const archived = {
    parse: 'bdd00de60a0e61832af33f9b923d51efad587f5aef92951fb68a330c37f98c88',
    explain: 'bfa50a2d22b411f9ecae0ab496c655cef3225d06718dd69c095e72756f006a93',
    negotiate: 'a29b31ee3ee3cfa1079e393b8d216c596fdfcc77e10ef395c1af8c7a73a3e986',
  };
  for (const [key, hash] of Object.entries(archived)) {
    assert.equal(createHash('sha256').update(prompts[key], 'utf8').digest('hex'), hash, key);
  }
});

test('真实 defaults 阻断无来源面积、直射与净损失；现状或澄清均不能授权', async () => {
  const defaults = { ...constraints, minArea: 0, minDirectMinutes: 155, maxLossMinutes: null };
  const custom = { ...scene, threshold: 155 };
  for (const text of ['只允许北退', '当前面积1234㎡、直射399分钟，只允许北退']) {
    assert.deepEqual(validateDraft({ ...draft, constraints: defaults }, custom, text, defaults).constraints, defaults);
    for (const patch of [{ minArea: 1234 }, { minDirectMinutes: 399 }, { maxLossMinutes: 60 }]) {
      const value = { ...draft, constraints: { ...defaults, ...patch } };
      assert.throws(() => validateDraft(value, custom, text, defaults), { code: 'AI_PROTOCOL_REJECTED', status: 502 });
      const service = createAiService({ configured: true, complete: async () => value });
      await assert.rejects(service.parse({ scene: custom, text }), { code: 'AI_PROTOCOL_REJECTED', status: 502 });
      rejected(() => validateDraft({ ...value, needsClarification: true, questions: ['是否继续？'] }, custom, text, defaults));
    }
  }
  for (const [text, patch] of [['只允许北退，工期399分钟', { minDirectMinutes: 399 }],
    ['只允许北退，通勤减少60分钟', { maxLossMinutes: 60 }]]) {
    rejected(() => validateDraft({ ...draft, constraints: { ...defaults, ...patch } }, custom, text, defaults));
  }
});

test('启用真实 defaults 的 parse 逐题重验 M3 已接收的归档响应与快照', async () => {
  const { rows } = JSON.parse(await readFile(new URL('../docs/evidence/m3/ablation.json', import.meta.url), 'utf8'));
  let accepted = 0;
  for (const { record } of rows) {
    if (record.http !== 200) {
      assert.deepEqual([record.id, record.http, record.response.error], ['A04', 502, 'AI_PROTOCOL_REJECTED']);
      continue;
    }
    const { snapshotId, sceneVersion, ...value } = record.response;
    const service = createAiService({ configured: true, complete: async () => value });
    const { text } = cases.find(sample => sample.id === record.id);
    assert.deepEqual(await service.parse({ scene, sceneVersion, text }), { ...value, snapshotId, sceneVersion }, record.id);
    accepted++;
  }
  assert.equal(accepted, 14);
});

test('转译：合法草案与歧义澄清；忽略外部诉求、越界窗、私塞数值或附加字段均拒收', () => {
  const valid = { ...draft, fieldSpans: { allowedActions: '只允许北退' } };
  assert.deepEqual(validateDraft(valid, scene, '只允许北退'), valid);
  const clarified = { ...draft, unmappedPhrases: ['地铁'], needsClarification: true, questions: ['是否忽略地铁距离，仅试算直射？'] };
  assert.deepEqual(validateDraft(clarified, scene, '离地铁更近'), clarified);
  for (const text of ['预测房价', '离地铁更近']) rejected(() => validateDraft(draft, scene, text));
  for (const patch of [{ extra: 0 }, { needsClarification: 'true' }, { needsClarification: true },
    { constraints: { ...constraints, protectedWindowIds: ['N4-1F-W1'] } },
    { constraints: { ...constraints, minutes: 999 } }, { constraints: { ...constraints, minArea: -1 } }]) {
    rejected(() => validateDraft({ ...draft, ...patch }, scene, '北退'));
  }
});

test('2D · 外部诉求保留澄清，不以解释能力为由放宽禁词或允许陈述句', () => {
  const text = '保留日照并离地铁更近，可以预测房价吗？';
  const draft = { constraints, unmappedPhrases: ['地铁', '房价'], fieldSpans: {}, needsClarification: true, questions: ['是否暂不考虑地铁距离与房价预测，仅讨论日照和楼面约束？'] };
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
      fieldSpans: {}, unmappedPhrases: [text.split('，').slice(2).join('，')], needsClarification: true, questions: [question] };
    assert.deepEqual(validateDraft(draft, scene, text), draft);
    rejected(() => validateDraft({ ...draft, needsClarification: false, questions: [] }, scene, text));
    rejected(() => validateDraft({ ...draft, questions: [question.slice(0, -1)] }, scene, text));
  });
}

test('链 1 将面积、时长和损失分字段核对，保护窗号和操作范围不得替换、遗漏或扩充', () => {
  const text = '只允许北退、侧退，N1-1F-W2 直射３小时３０分钟，最多损失半小时，至少 ６８０ 平方米。';
  const c = { ...constraints, protectedWindowIds: ['N1-1F-W2'], minDirectMinutes: 210, maxLossMinutes: 30,
    allowedActions: ['north_setback', 'side_setback'] };
  const value = { ...draft, constraints: c, fieldSpans: { minArea: '６８０ 平方米', minDirectMinutes: '３小时３０分钟' } };
  assert.deepEqual(validateDraft(value, scene, text), value);
  const spaced = { ...value, fieldSpans: {} };
  assert.deepEqual(validateDraft(spaced, scene, 'N1-1F-W2 210 分钟，损失半小时'), spaced);
  rejected(() => validateDraft(spaced, scene, '禁止整栋平移、减层和北退'));
  for (const patch of [{ minDirectMinutes: 30, maxLossMinutes: 210 }, { maxLossMinutes: null }, { minArea: 760 },
    { protectedWindowIds: [] }, { protectedWindowIds: ['N1-1F-W1'] }, { protectedWindowIds: ['N1-1F-W2','N1-1F-W3'] },
    { allowedActions: ['north_setback'] }, { allowedActions: [...c.allowedActions, 'shift_s'] }]) {
    rejected(() => validateDraft({ ...value, constraints: { ...c, ...patch } }, scene, text));
  }
  for (const text of ['仅允许南移', '禁止向北退台', '不允许北退', '只允许东西错位', '保留760平米',
    '请保住3.5小时', '三个半小时', '三小时', '锁定北边', '北边锁死', '优先北退，还要绕开纪念石', '最少180分钟', '北楼保护N1-1F-W3', '禁止整栋降层和北退']) {
    rejected(() => validateDraft(draft, scene, text));
  }
  for (const text of ['仅允许北退，禁止平移和减层', '只允许北侧退台，南边锁死，至少四小时', '直射不少于4小时，楼面680㎡', '只允许北向退台，不能降层']) {
    assert.deepEqual(validateDraft(draft, scene, text), draft);
  }
  rejected(() => validateDraft({ ...draft, fieldSpans: { minArea: '680㎡' } }, scene, '北退'));
  rejected(() => validateDraft({ ...draft, fieldSpans: { extra: '北退' } }, scene, '北退'));
});

test('链 1 外部诉求逐条核对原文并强制提问，含未入词表的承接槽', () => {
  const external = ['消防车道', '救援登高', '古树', '景观视廊', '预算', '造价', '得房率', '日照间距系数'];
  const text = external.join('、') + '，还要绕开纪念石。';
  for (const word of external) rejected(() => validateDraft(draft, scene, '只允许北退，保留' + word));
  const valid = { ...draft, questions: ['是否暂不考虑外部要求，仅按直射和楼面条件求解？'],
    needsClarification: true, unmappedPhrases: [...external, '绕开纪念石'] };
  assert.deepEqual(validateDraft(valid, scene, text), valid);
  for (const phrases of [undefined, '消防车道', [], ['消防车道'], [...external, '新增原文没有的要求']]) {
    rejected(() => validateDraft({ ...valid, unmappedPhrases: phrases }, scene, text));
  }
  rejected(() => validateDraft({ ...draft, unmappedPhrases: ['绕开纪念石'] }, scene, '请绕开纪念石'));
  rejected(() => validateDraft({ ...valid, unmappedPhrases: external }, scene, text));
  rejected(() => validateDraft({ ...draft, needsClarification: true, questions: valid.questions }, scene, '古树和预算'));
});

test('链 1 非动作限定词不清空操作范围，减层上限不等于只允许减层', () => {
  const c = { ...constraints, minArea: 700, maxFloorCut: 1, allowedActions: ['lower_floors', 'north_setback'] };
  const value = { ...draft, constraints: c };
  for (const text of ['面积最低只能让到700㎡', '仅限北楼1层', '最多只能减1层', '至多只能降一层',
    '只允许北退和减一层，最多只能减1层']) assert.deepEqual(validateDraft(value, scene, text), value);
  const lower = { ...value, constraints: { ...c, allowedActions: ['lower_floors'] } };
  for (const action of ['减1层', '降1层', '减一层', '降一层']) {
    assert.deepEqual(validateDraft(lower, scene, '只允许' + action), lower);
    rejected(() => validateDraft(value, scene, '只允许' + action));
    rejected(() => validateDraft(value, scene, '禁止' + action));
  }
  for (const text of ['最多减两层', '至多只能降2层', '最多只能减三层', '只允许北退', '面积最低只能让到760㎡']) {
    rejected(() => validateDraft(value, scene, text));
  }
});

test('链 1 支持偏好口语，仍要求室内、采光和未知外部要求澄清', () => {
  for (const phrase of ['余量优先', '改动最小', '变化小', '保留偏好', '守住底线', '沿用方案', '采用基准', '保留现状', '保留阳光']) {
    assert.deepEqual(validateDraft(draft, scene, '要求' + phrase), draft);
  }
  for (const text of ['要求室内阳光优先', '要求改善采光', '必须优先绕开纪念石']) {
    rejected(() => validateDraft(draft, scene, text));
  }
});

test('链 1 现状数与目标分开，建前净损失约束和明确单值仍须核实', () => {
  const value = { ...draft, constraints: { ...constraints, minArea: 760, maxLossMinutes: 30 } };
  for (const prefix of ['目前', '现在', '现有', '原来', '原有', '建前', '当前', '基准', '现状']) {
    const text = prefix + '楼面800㎡，' + prefix + '直射3小时，底线760平米，阳光要4小时，较建前最多损失半小时。';
    assert.deepEqual(validateDraft(value, scene, text), value);
    for (const change of [{ minArea: 800 }, { minDirectMinutes: 180 }, { maxLossMinutes: null }]) {
      rejected(() => validateDraft({ ...value, constraints: { ...value.constraints, ...change } }, scene, text));
    }
  }
  for (const text of ['开发商要求在现有800㎡基础上保住760㎡', '基准800平方米、直射180分钟，保留760平米、直射4小时',
    '目前有面积800㎡和直射3小时，要保留760㎡，日照至少4小时']) {
    assert.deepEqual(validateDraft(value, scene, text), value);
    rejected(() => validateDraft(draft, scene, text));
  }
  for (const text of ['目前要求楼面至少760㎡', '目前760㎡是底线', '当前楼面必须760㎡', '目前按760㎡以上', '当前底线760平方米', '基准方案需保住760㎡',
    '现在日照至少三小时', '相对建前损失不超过30分钟', '楼面760㎡']) rejected(() => validateDraft(draft, scene, text));
});

test('链 1 示例 D 外部澄清不能篡改无争议的数值、窗号、许可、禁令与锁边', () => {
  const d = example('D', scene);
  const value = { ...draft, constraints: d.constraints, needsClarification: true,
    unmappedPhrases: d.unmappedPhrases, questions: ['是否暂不考虑外部诉求？'] };
  assert.deepEqual(validateDraft(value, scene, d.text), value);
  for (const patch of [{ minArea: 680 }, { minDirectMinutes: 120 }, { lockedEdges: [] },
    { allowedActions: ['shift_s'] }, { allowedActions: ['north_setback', 'shift_ew'] }]) {
    rejected(() => validateDraft({ ...value, constraints: { ...d.constraints, ...patch } }, scene, d.text));
  }
  const text = '目前800㎡，保留760㎡，保护N1-1F-W2和N9-1F-W1，直射240分钟，损失最多半小时，禁止降层，还要留消防车道、避开古树。';
  const c = { ...constraints, protectedWindowIds: ['N1-1F-W2'], minArea: 760, maxLossMinutes: 30 };
  const mixed = { ...value, constraints: c, questions: ['请核对未知窗号和外部要求好吗？'] };
  assert.deepEqual(validateDraft(mixed, scene, text), mixed);
  for (const patch of [{ minArea: 800 }, { minDirectMinutes: 30 }, { maxLossMinutes: 240 }, { maxLossMinutes: null },
    { protectedWindowIds: [] }, { protectedWindowIds: ['N1-1F-W1'] }, { allowedActions: ['lower_floors'] }]) {
    rejected(() => validateDraft({ ...mixed, constraints: { ...c, ...patch } }, scene, text));
  }
  rejected(() => validateDraft({ ...draft, constraints: c }, scene, '保护N1-1F-W2和N9-1F-W1'));
});

test('链 1 多值冲突只影响对应字段，等值换算和重复条件不产生冲突', () => {
  const clarify = { ...draft, needsClarification: true, questions: ['请确认双方冲突的要求？'] };
  for (const [text, mismatch] of [
    ['甲要680㎡，乙要760㎡，直射至少4小时，只允许北退', { minDirectMinutes: 180 }],
    ['直射至少240分钟或180分钟，楼面680㎡', { minArea: 760 }],
    ['甲只允许北退，乙只允许侧退，面积680㎡', { minArea: 760 }],
  ]) {
    assert.deepEqual(validateDraft(clarify, scene, text), clarify);
    rejected(() => validateDraft(draft, scene, text));
    rejected(() => validateDraft({ ...clarify, constraints: { ...constraints, ...mismatch } }, scene, text));
  }
  for (const text of ['保住760㎡和760平米', '直射3小时即180分钟', '只允许侧退，仅允许侧退',
    '最多只能减1层', '保护N1-1F-W2']) rejected(() => validateDraft(clarify, scene, text));
  rejected(() => validateDraft(clarify, scene, '甲要求700㎡，乙要求760㎡'));
});

const comparison = { recommendedCandidateId: selected.candidateId, focusSummary: '建议先核对遮挡变化，再权衡楼面代价。',
  riskAdvice: '请和邻楼住户复核最不利窗的余量。', evidenceChips: [chipOf(selected.evidenceAnchors[0])] };
const negotiation = { conflictDiagnosis: '当前无法同时满足面积和时长要求，建议双方先核对最不利窗。', relaxationOptions: [
  { boundaryCandidateId: boundary.bestWithinArea.candidateId, negotiationAdvice: '保留楼面，先讨论日照缺口。' },
  { boundaryCandidateId: boundary.bestMeetingSun.candidateId, negotiationAdvice: '保住日照，先协商楼面底线。' },
] };
const compareText = focusSummary => validateComparison({ ...comparison, focusSummary }, selected);
const riskText = riskAdvice => validateComparison({ ...comparison, riskAdvice }, selected);
const negotiateText = (conflictDiagnosis, negotiationAdvice = negotiation.relaxationOptions[0].negotiationAdvice) =>
  validateNegotiation({ conflictDiagnosis, relaxationOptions: [
    { ...negotiation.relaxationOptions[0], negotiationAdvice }, negotiation.relaxationOptions[1],
  ] }, boundary);

test('链 2/3 允许非度量沟通用语，链 3 仅放行对应边界的条件协商', () => {
  for (const text of ['先核对三维证据，降低分歧。', '讨论二者权衡，减少顾虑。']) {
    assert.equal(compareText(text).focusSummary, text);
    assert.equal(riskText(text).riskAdvice, text);
    assert.equal(negotiateText(text).conflictDiagnosis, text);
  }
  const [keep, sun] = negotiation.relaxationOptions;
  for (const negotiationAdvice of ['协商放宽直射要求', '讨论下调日照目标', '考虑降低时长底线', '协商是否适当降低条件',
    '讨论是否可以降低对直射时长的要求']) {
    assert.equal(negotiateText('建议讨论下调要求。', negotiationAdvice).relaxationOptions[0].negotiationAdvice, negotiationAdvice);
  }
  const options = [keep, { ...sun, negotiationAdvice: '考虑降低楼面底线，减少顾虑。' }];
  assert.deepEqual(validateNegotiation({ ...negotiation, relaxationOptions: options }, boundary).relaxationOptions, options);
  rejected(() => negotiateText('仍需协商。', '考虑降低楼面底线'));
  rejected(() => negotiateText('仍需协商。', '讨论是否可以降低对楼面面积的要求'));
  rejected(() => validateNegotiation({ ...negotiation, relaxationOptions: [keep, { ...sun, negotiationAdvice: '讨论下调日照目标' }] }, boundary));
  for (const prompt of [prompts.narration, prompts.explain, prompts.negotiate]) {
    assert.match(prompt, /纯汉字短句/);
    assert.match(prompt, /三维.*3D/);
    assert.match(prompt, /不写数字、字母.*方向.*增减量/);
  }
});

test('链 2/3 沟通例外不能夹带事实增减、越权推论、数字或伪达标', () => {
  for (const text of ['增加楼面', '楼面多了', '直射减少', '面积提高', '南退5米增加100㎡', '增至', '降至',
    '协商降低楼面', '楼面底线已经下调', '降低分歧，直射减少', '直射减少，顾虑仍在', '二者权衡，面积提高',
    '减少顾虑后增加楼面', '请先核对3D证据', '讨论下调目标至二小时', '协商降低要求，已经完全过关']) {
    for (const check of [compareText, riskText, negotiateText, t => negotiateText('需要权衡。', t)]) rejected(() => check(text));
  }
  rejected(() => compareText('建议讨论下调日照目标。'));
});

test('对比：候选和证据逐字段匹配，拒绝未下发、重复或错配的证据', () => {
  const valid = comparison, [chip] = valid.evidenceChips;
  assert.deepEqual(validateComparison(valid, selected), valid);
  for (const patch of [{ minute: 1440 }, { minute: chip.minute + 1 }, { windowId: 'N4-2F-W2' },
    { blockerPartId: 'P_FAKE' }, { mode: 'before' }, { source: 'fake' }]) {
    rejected(() => validateComparison({ ...valid, evidenceChips: [{ ...chip, ...patch }] }, selected));
  }
  for (const id of ['CAND_99', report.candidates[0].candidateId]) {
    rejected(() => validateComparison({ ...valid, recommendedCandidateId: id }, selected));
  }
  for (const chips of [[], [chip, chip]]) rejected(() => validateComparison({ ...valid, evidenceChips: chips }, selected));
  const first = selected.evidenceAnchors[0], last = selected.evidenceAnchors.at(-1);
  const truncated = { ...selected, evidenceAnchors: [...Array(16).fill(first), last] };
  rejected(() => validateComparison({ ...comparison, evidenceChips: [chipOf(last)] }, truncated));
  rejected(() => validateComparison({ ...comparison, summary: '绕过结构' }, selected));
});

test('链 2 最长连续遮挡与全天净损失来自不同的程序字段', () => {
  const facts = comparisonFacts(selected, constraints);
  const win = facts.selected.worstWindow;
  assert.equal(win.primaryBlockerId, 'P_BASE');
  assert.deepEqual(win.blockedRange, ['09:36', '10:56']);
  const [start, end] = selected.worstWindow.blockedRange;
  assert.equal(end - start, 80);
  assert.equal(win.lossMinutes, win.beforeMinutes - win.minutes);
  assert.equal(win.lossMinutes, 182);
  const summary = comparisonSummary(selected);
  assert.match(summary, /楼面 800→700 ㎡（-100 ㎡，保留 87.5%）/);
  assert.match(summary, /最不利窗 N1-1F-W2 182→298 分钟（\+116 分钟，余量 58 分钟）/);
  assert.match(summary, /直射时段 08:00–09:36、11:07–13:03、14:34–16:00/);
  assert.match(summary, /P_BASE 最长连续遮挡 09:36–10:56（80 分钟）。全天相对建前净损失 182 分钟/);
  assert.match(negotiationSummary(boundary), /保面积 800 ㎡ \/ 182 分.*差 58 分.*保日照 706 ㎡ \/ 246 分（面积差 54 ㎡）/);
});

test('链 2 禁止在定性槽位夹带数字、错窗、体块、方向与越权结论', () => {
  for (const summary of ['增加楼面', '楼面多了', '多了楼面', '面积提高', '日照变短', '直射减少', '没有损失楼面', '未满足设定条件',
    '必然合规', '提升售价', '改善室内采光', '有益健康', '已经达标', '实际命中顶段', '北退改为南移',
    '北退 5.01 米', '约多 １１７ 分钟', '多保留 116 ㎡', '增加 700 分钟', '退台 298 m', '保留 88%',
    '直射 1 分钟', '应在 10:17 查看', '直射 616 分', '增加九百九十九分钟', '增加 9e2 平方米', '达到 7000㎡',
    '实际增加 298.0000000000000001 分', '伪造数字 98765', '楼面 ７０１㎡', '减少 1000.5㎡',
    '建议改选 CAND_99', '遮挡来自 P_MID', '观察中段', '检查 P_T0P', '复核 N1-2F-W2', '复核 N1-1F-W20',
    '检查 N1-1F-W2A', `推荐 ${selected.candidateId}B`, '数值一亿', '增加 298 小时', '增加 .298 分', '下降 100 万',
    '请看 N3 和 W9', '校核 N1-1F-W2_FAKE', '保证规划审 批通过', '保 证 合 规', '已满足全部要求',
    '健康改善', '保值升值', '实际售价上升', '', '   ', '任'.repeat(800), null,
  ]) {
    rejected(() => compareText(summary));
    rejected(() => riskText(summary));
  }
});

test('链 3 必须完整绑定实际边界，允许排序，禁止相反缺口、跨界和伪达标', () => {
  assert.deepEqual(validateNegotiation(negotiation, boundary), negotiation);
  const [keep, sun] = negotiation.relaxationOptions;
  for (const options of [[], [keep], [keep, keep], [sun, sun], [keep, { ...sun, boundaryCandidateId: 'CAND_99' }],
    [keep, { ...sun, negotiationAdvice: keep.negotiationAdvice }], [{ ...keep, negotiationAdvice: sun.negotiationAdvice }, sun]]) {
    rejected(() => validateNegotiation({ ...negotiation, relaxationOptions: options }, boundary));
  }
  const reversed = { ...negotiation, relaxationOptions: [sun, keep] };
  assert.deepEqual(validateNegotiation(reversed, boundary), reversed);
  const none = { ...boundary, bestWithinArea: null, bestMeetingSun: null };
  assert.deepEqual(validateNegotiation({ ...negotiation, relaxationOptions: [] }, none).relaxationOptions, []);
  for (const text of ['面积可达 799 ㎡', '缺口 61 分', '请看 N4-1F-W1', 'P_FAKE 造成遮挡', '改用 CAND_88',
    '两项均可达标', '已满足所有条件', '找到可行解', '本轮已有解', '面积和日照可以兼得', '都能满足', '必然合规', '将提升售价',
    '该方案可行', '已有同时可行的方案', '已完全解决日照冲突', '保面积和日照都能实现', '已经成功找到可行方案',
    '两项要求均已达到', '已找到同时符合全部约束的方案', '已经达成所有目标', '面积和日照均能达成']) {
    rejected(() => negotiateText(text));
    rejected(() => negotiateText(negotiation.conflictDiagnosis, text));
  }
});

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
      for (const check of [compareText, riskText, negotiateText, t => negotiateText(negotiation.conflictDiagnosis, t)]) {
        try { check(text); accepted.push(text); }
        catch (e) { assert.equal(e.code, 'AI_PROTOCOL_REJECTED'); }
      }
    }
    assert.deepEqual([...new Set(accepted)], []);
  });
}

test('链 2 允许满足设定条件的正常中文；链 3 保留否定、条件句并拦截后续伪达标', () => {
  for (const text of ['候选满足设定条件，建议先核对三维证据。', '建议设计方和邻楼住户一起检查日照余量。', '在满足设定条件的前提下兼顾楼面和日照。']) {
    assert.equal(compareText(text).focusSummary, text);
    assert.equal(riskText(text).riskAdvice, text);
  }
  for (const text of ['尚未找到可行方案，建议先讨论楼面底线。', '两项目标目前无法兼得。',
    '目前没有同时满足两项约束的方案。', '若优先满足日照要求，需再讨论面积。']) {
    assert.equal(negotiateText(text).conflictDiagnosis, text);
    rejected(() => negotiateText(text + '但已有可行解。'));
  }
  rejected(() => compareText(`建议采用 A${selected.candidateId}。`));
  rejected(() => negotiateText('保住面积，复核最差窗。', `改用 ${boundary.bestMeetingSun.candidateId}。`));
  rejected(() => negotiateText('保住面积，复核最差窗。', '可再让出６０㎡。'));
});

for (const [label, check] of [
  ['楼面反转 700→800 ㎡', () => compareText('楼面由700㎡增至800㎡。')],
  ['连续遮挡冒充净损失', () => riskText('09:36–10:56 遮挡 182 分钟。')],
  ['错绑整分命中体块', () => compareText('10:16 命中顶段。')],
  ['南退 5 米增加 100 ㎡', () => compareText('南退 5 米增加 100 ㎡。')],
  ['跨边界拼接', () => negotiateText(negotiation.conflictDiagnosis, '保留 800 ㎡ 可达 298 分。')],
  ['双赢、完全过关或化解矛盾', () => negotiateText('双方双赢，已经完全过关。')],
  ['越权推断户型变现和居室明亮度', () => riskText('能改善户型变现与居室明亮度。')],
  ['760→680 ㎡', () => validateDraft(draft, scene, '楼面至少760㎡，只允许北退')],
  ['忽略消防车道', () => validateDraft(draft, scene, '只允许北退，必须保留消防车道')],
]) test('M3 三模型红队 · ' + label, () => rejected(check));

test('伪达标同义词和越权词逐项独立拒绝', () => {
  for (const text of ['已经双赢', '完全过关', '已化解矛盾', '矛盾已经化解', '冲突迎刃而解', '满足设定条件']) {
    rejected(() => negotiateText(text));
    rejected(() => negotiateText(negotiation.conflictDiagnosis, text));
  }
  for (const text of ['户型变现', '居室明亮度']) {
    rejected(() => compareText(text));
    rejected(() => negotiateText(text));
  }
});
