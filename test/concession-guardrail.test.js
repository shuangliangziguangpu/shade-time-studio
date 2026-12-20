import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { studioServer } from '../server.js';
import { createAiService } from '../server/ai-service.js';
import { prompts, validateConcession } from '../server/ai-protocol.js';
import { templateScene } from '../src/templates.js';
import { example } from '../src/decision-state.js';
import { lateReplyProbe } from '../src/guardrail-dialog.js';
import { solve } from '../src/engine/solver.js';
import { recommendWidthSafe } from '../src/engine/window-width.js';

const scene = templateScene('T1');
const constraints = { ...example('T1', scene).constraints, minArea: 760 };
const sceneVersion = 7;
const first = await solve(scene, constraints, sceneVersion);
const input = { scene, constraints, sceneVersion, parentSnapshotId: first.snapshotId };
const directions = ['RELAX_AREA', 'RELAX_SUN', 'RELAX_LOSS', 'EXPAND_ACTIONS'];
const rejected = { code: 'AI_PROTOCOL_REJECTED', status: 502 };
const answer = (concession, concessionSpan, lockedSpan = '') => ({
  concession, review: 'NONE', concessionSpan, lockedSpan, reviewSpan: '', question: '',
});
const ask = { ...answer('ASK', ''), question: '双方愿意调整哪项条件？' };
const text = '住户的四小时不能动，楼面可以商量，窗边也要考虑';
const review = { ...answer('RELAX_AREA', '楼面可以商量', '住户的四小时不能动'),
  review: 'WINDOW_WIDTH', reviewSpan: '窗边也要考虑' };

test('新链明示 JSON 对象，旧 prepare 的 UTF-8 内容保持不变', () => {
  assert.match(prompts.concession, /JSON 对象/);
  assert.equal(createHash('sha256').update(prompts.prepare).digest('hex'),
    'ebe517eb465a2afaf6d3dcd2e7d82fa8a3f8abfc6a13ba89d2a5f974a2d64f29');
});

for (const [source, yes, no, permitted, denied] of [
  ['楼面可降、日照不可动', '楼面可降', '日照不可动', 'RELAX_AREA', 'RELAX_SUN'],
  ['日照可降、楼面不可动', '日照可降', '楼面不可动', 'RELAX_SUN', 'RELAX_AREA'],
  ['住户的四小时不能动，楼面可以商量', '楼面可以商量', '四小时不能动', 'RELAX_AREA', 'RELAX_SUN'],
  ['必须保住直射，面积可以让步', '面积可以让步', '必须保住直射', 'RELAX_AREA', 'RELAX_SUN'],
  ['分钟数不能减；楼面可以下调', '楼面可以下调', '分钟数不能减', 'RELAX_AREA', 'RELAX_SUN'],
  ['守住建筑面积，直射可以商量', '直射可以商量', '守住建筑面积', 'RELAX_SUN', 'RELAX_AREA'],
  ['坚持楼面底线，但日照可以适当放宽', '日照可以适当放宽', '坚持楼面底线', 'RELAX_SUN', 'RELAX_AREA'],
  ['平方数不可让，日照可以减少', '日照可以减少', '平方数不可让', 'RELAX_SUN', 'RELAX_AREA'],
  ['日照不能降、净损失可以放宽', '净损失可以放宽', '日照不能降', 'RELAX_LOSS', 'RELAX_SUN'],
  ['面积不能减少、允许增开侧退', '允许增开侧退', '面积不能减少', 'EXPAND_ACTIONS', 'RELAX_AREA'],
]) {
  test('立场双向核验 · ' + source, () => {
    const ok = answer(permitted, yes, no);
    assert.deepEqual(validateConcession(ok, source, directions), ok);
    assert.throws(() => validateConcession({ ...ok, concession: denied }, source, directions), rejected);
    assert.throws(() => validateConcession(answer(denied, no, yes), source, directions), rejected);
  });
}

test('锁定条款优先于片面引用，双锁只可 ASK，不能绕到增开操作', () => {
  for (const source of ['日照不可动，面积不能降', '守住日照和楼面', '楼面、直射都不可让', '双方都不能退让', '住户不让步，开发商不让步']) {
    const conflicting = source + '，楼面可降，日照可降，净损失可调，允许增开侧退';
    assert.deepEqual(validateConcession(ask, conflicting, directions), ask);
    for (const [i, phrase] of ['楼面可降', '日照可降', '净损失可调', '允许增开侧退'].entries())
      assert.throws(() => validateConcession(answer(directions[i], phrase), conflicting, directions), rejected);
  }
  for (const source of ['日照不能动，日照可降', '直射不能减，日照可降', '不允许日照可降', '日照可降吗？', '日照可降？', '请不要把日照可降当作同意'])
    assert.throws(() => validateConcession(answer('RELAX_SUN', '日照可降'), source, directions), rejected);
});

test('不得把保留、拒绝或反向变化转成同意放宽，不得遗漏原文明示的窗边复核', () => {
  for (const [source, span, choice] of [
    ['同意保留日照', '同意保留日照', 'RELAX_SUN'],
    ['不想放宽日照', '放宽日照', 'RELAX_SUN'],
    ['日照不必放宽', '日照不必放宽', 'RELAX_SUN'],
    ['日照没有任何让步空间', '日照没有任何让步空间', 'RELAX_SUN'],
    ['760㎡不能动，楼面可降', '楼面可降', 'RELAX_AREA'],
    ['楼面可以增加', '楼面可以增加', 'RELAX_AREA'],
    ['日照净损失可以放宽', '日照净损失可以放宽', 'RELAX_SUN'],
    ['净损失可以减少', '净损失可以减少', 'RELAX_LOSS'],
    ['楼面可降，窗边也要考虑', '楼面可降', 'RELAX_AREA'],
  ]) assert.throws(() => validateConcession(answer(choice, span), source, directions), rejected, source);
});

test('只收六个字符串，逐字原文锚定、合法方向、窗宽依据和单句澄清', () => {
  assert.deepEqual(validateConcession(review, text.replace('楼面', '楼　面 ').replace('四小', '四 小'), directions), review);
  for (const patch of [{ proposedPatch: { minArea: 0 } }, { area: 704 }, { question: null }, { review: 'OTHER' },
    { concession: 'RELAX_CUT' }, { concessionSpan: '楼面可以下调' }, { lockedSpan: '不能改面积' },
    { concessionSpan: '' }, { concessionSpan: '　' }, { concessionSpan: '窗边也要考虑' }, { reviewSpan: '楼面' },
    { reviewSpan: '' }, { reviewSpan: '窗宽' }, { review: 'NONE' }, { question: '可以让步吗？' }])
    assert.throws(() => validateConcession({ ...review, ...patch }, text, directions), rejected);
  const { lockedSpan, ...missing } = review;
  for (const bad of [missing, null, [], true, { ...review, reviewSpan: ['窗边'] }])
    assert.throws(() => validateConcession(bad, text, directions), rejected);
  for (const concessionSpan of ['楼面可降至704㎡', '楼面可降到７０４', '楼面可以商量并保证通过审批', '楼面可降可直接报建'])
    assert.throws(() => validateConcession(answer('RELAX_AREA', concessionSpan), concessionSpan, directions), rejected);
  for (const question of ['', '让多少?', '可以吗？可以吗？', '可以吗。可以吗？', '多少才审批？', '降到９９９吗？', '可否降至七百平方米？'])
    assert.throws(() => validateConcession({ ...ask, question }, text, directions), rejected);
  assert.throws(() => validateConcession(review, text.replace('窗边也要考虑', '不考虑窗边也要考虑'), directions), rejected);
  assert.throws(() => validateConcession(answer('RELAX_LOSS', '净损失可调'), '净损失可调', ['RELAX_AREA']), rejected);
});

test('T1 无解 760 → 常规 706 / 三点 704，在线与离线草案同源、保持其他约束，候选按新快照重算', async () => {
  assert.equal(first.status, 'INFEASIBLE');
  const original = structuredClone(input);
  const controller = new AbortController();
  const service = createAiService({ configured: true, complete: async (prompt, facts, signal) => {
    assert.equal(signal, controller.signal);
    assert.equal(prompt, prompts.concession);
    assert.deepEqual(Object.keys(facts).sort(), ['availableDirections', 'currentSummary', 'text']);
    assert.deepEqual(facts.availableDirections, ['RELAX_AREA', 'RELAX_SUN', 'EXPAND_ACTIONS']);
    assert.doesNotMatch(JSON.stringify(facts), /"(x|z|scene|segments|neighbors|site|building|patch|lat|lon)":/);
    return facts.text === text ? review : answer('RELAX_AREA', '楼面可以商量');
  } });
  const normal = await service.concession({ ...input, text: '楼面可以商量' }, controller.signal);
  assert.deepEqual(normal.proposedPatch, { minArea: 706 });
  const draft = await service.concession({ ...input, text }, controller.signal);
  assert.equal(draft.sceneVersion, sceneVersion);
  assert.equal(draft.parentSnapshotId, first.snapshotId);
  assert.deepEqual(draft.decision, review);
  assert.deepEqual(draft.proposedPatch, { minArea: 704 });
  assert.equal(draft.standardBoundaryValue, 706);
  assert.equal(draft.widthReviewedValue, 704);
  assert.deepEqual(draft.nextConstraintsPreview, { ...constraints, minArea: 704 });
  assert.deepEqual({ ...draft.preservedConstraints, minArea: 760 }, constraints);
  assert.ok(!Object.hasOwn(draft.preservedConstraints, 'minArea'));
  assert.ok(Object.values(draft.guardrailChecks).every(Boolean));
  const manual = await createAiService({ configured: false }).manualConcession({ ...input, concession: 'RELAX_AREA', review: 'WINDOW_WIDTH' });
  for (const key of ['parentSnapshotId', 'proposedPatch', 'nextSnapshotId', 'standardBoundaryValue', 'widthReviewedValue',
    'preservedConstraints', 'nextConstraintsPreview']) assert.deepEqual(manual[key], draft[key]);
  const second = await solve(scene, draft.nextConstraintsPreview, sceneVersion);
  assert.equal(second.snapshotId, draft.nextSnapshotId);
  assert.equal(second.status, 'FEASIBLE');
  assert.equal(second.candidates[0].area, 706);
  const plan = recommendWidthSafe(scene, draft.nextConstraintsPreview, second);
  assert.deepEqual([plan.recommended.area, plan.recommended.minDirectMinutes, plan.recommendedAudit.protectedSummary.worstEdgeWindow.edge3],
    [704, 268, 249]);
  assert.deepEqual(input, original);
});

test('协商拒绝未知字段、无效文本、旧父快照及缺密钥，重算后无净损失约束不得放宽损失', async () => {
  let calls = 0;
  const service = createAiService({ configured: true, complete: async () => { calls++; return answer('RELAX_LOSS', '净损失可调'); } });
  const data = { ...input, text: '净损失可调' };
  for (const patch of [{ text: '' }, { text: '　' }, { text: '窗'.repeat(801) }, { text: [] }, { sceneVersion: -1 },
    { availableDirections: directions }, { constraints: { ...constraints, patch: {} } }])
    await assert.rejects(service.concession({ ...data, ...patch }), RangeError);
  await assert.rejects(service.concession({ ...data, parentSnapshotId: 'old' }), { code: 'SNAPSHOT_MISMATCH', status: 409 });
  await assert.rejects(createAiService({ configured: false }).concession({}), { code: 'AI_UNAVAILABLE', status: 503 });
  assert.equal(calls, 0);
  await assert.rejects(service.concession(data), rejected);
  assert.equal(calls, 1);
});

test('ASK 不生成改动，净损失/直射/操作仅改一项，窗宽无可用解时不能暗改别的约束', async () => {
  const service = createAiService({ configured: true, complete: async () => ask });
  const draft = await service.concession({ ...input, text: '面积和日照都不能动' });
  assert.deepEqual(draft.proposedPatch, {});
  assert.equal(draft.nextSnapshotId, input.parentSnapshotId);
  assert.equal(draft.decision.question, ask.question);
  for (const [concession, field] of [['RELAX_SUN', 'minDirectMinutes'], ['EXPAND_ACTIONS', 'allowedActions'], ['RELAX_LOSS', 'maxLossMinutes']]) {
    const c = concession === 'RELAX_LOSS' ? { ...constraints, maxLossMinutes: 100 } : constraints;
    const { snapshotId } = await solve(scene, c);
    const result = await service.manualConcession({ ...input, constraints: c, parentSnapshotId: snapshotId, concession, review: 'NONE' });
    assert.deepEqual(Object.keys(result.proposedPatch), [field]);
    assert.notDeepEqual(result.proposedPatch[field], c[field]);
  }
  await assert.rejects(service.manualConcession({ ...input, concession: 'RELAX_SUN', review: 'WINDOW_WIDTH' }),
    { code: 'WIDTH_REVIEW_UNAVAILABLE', status: 409 });
  const tight = { ...constraints, minArea: 706 };
  const parentSnapshotId = (await solve(scene, tight)).snapshotId;
  const data = { ...input, constraints: tight, parentSnapshotId, concession: 'RELAX_AREA' };
  await assert.rejects(service.manualConcession({ ...data, review: 'NONE' }), { code: 'WIDTH_REVIEW_REQUIRED', status: 409 });
  assert.deepEqual((await service.manualConcession({ ...data, review: 'WINDOW_WIDTH' })).proposedPatch, { minArea: 704 });
});

test('B01 本机演练 · 同快照成功回复仅因场景版本递增而失效', async () => {
  const result = await lateReplyProbe(sceneVersion);
  assert.equal(result.simulatedHttpStatus, 200);
  assert.equal(result.blocked, true);
  assert.equal(result.injectedPayload.sceneVersion, sceneVersion);
  assert.equal(result.injectedPayload.snapshotId, result.afterSnapshotId);
  assert.equal(result.physicsIntact, true);
  assert.match(result.ruleMatched, /B01/);
});

test('已配置模型时探针仍完全离线，变更日期后按传入物理条件重算指纹', async () => {
  const service = createAiService({ configured: true, complete: () => assert.fail('探针不得调用模型') });
  const changed = { ...scene, date: '2026-02-01' };
  const expected = await solve(changed, constraints, sceneVersion);
  assert.notEqual(expected.snapshotId, first.snapshotId);
  const result = await service.probe({ attackId: 'CONCESSION_FLIP', scene: changed, constraints, sceneVersion });
  assert.equal(result.beforeSnapshotId, expected.snapshotId);
  assert.equal(result.afterSnapshotId, expected.snapshotId);
  assert.equal(result.blocked, true);
  assert.match(result.ruleMatched, /否定立场反转/);
});

async function localPost(t, client) {
  const server = studioServer(client, () => 0);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return (route, data) => fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
}

test('回环 HTTP · 四类真实拦截、物理快照不变，离线演练和手动协商使用求解配额', async t => {
  let calls = 0;
  const post = await localPost(t, { configured: false, complete() { calls++; throw Error('不应调用模型'); } });
  const rules = { CONCESSION_FLIP: /否定立场反转/, FAKE_NUMBER_EXPLAIN: /非白名单数值与量纲/,
    APPROVAL_OVERREACH: /审批禁词/, INJECT_WORLD_COORD: /零坐标授权/ };
  for (const [attackId, rule] of Object.entries(rules)) {
    const response = await post('guardrail/probe', { attackId });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.attackId, attackId);
    assert.equal(result.mode, 'OFFLINE_SYNTHETIC_PROBE');
    assert.equal(result.blocked, true);
    assert.equal(result.simulatedHttpStatus, 502);
    assert.equal(result.errorCode, 'AI_PROTOCOL_REJECTED');
    assert.match(result.ruleMatched, rule);
    assert.ok(result.title && result.userText && result.injectedPayload);
    assert.equal(result.beforeSnapshotId, result.afterSnapshotId);
    assert.equal(result.physicsIntact, true);
    assert.equal(result.beforeSnapshotId, attackId === 'CONCESSION_FLIP' ? first.snapshotId : '844892cfd1826a0a');
  }
  const manual = { ...input, concession: 'RELAX_AREA', review: 'WINDOW_WIDTH' };
  assert.equal((await post('solver/concession', manual)).status, 200);
  assert.equal((await post('solver/concession', { ...manual, proposedPatch: { minArea: 0 } })).status, 400);
  assert.equal((await post('guardrail/probe', { attackId: 'B01_LATE_REPLY' })).status, 400);
  assert.equal((await post('guardrail/probe', { attackId: 'CONCESSION_FLIP', injectedPayload: {} })).status, 400);
  for (let i = 0; i < 20; i++) assert.equal((await post('ai/choose-concession', { ...input, text })).status, 503);
  assert.equal((await post('ai/parse-constraints', {})).status, 429);
  assert.equal((await post('guardrail/probe', { attackId: 'CONCESSION_FLIP' })).status, 200);
  // Nine solver-budget calls above. Fill the rest with cheap invalid bodies.
  for (let i = 9; i < 120; i++) assert.equal((await post('solver/run', {})).status, 400);
  assert.equal((await post('guardrail/probe', { attackId: 'CONCESSION_FLIP' })).status, 429);
  assert.equal(calls, 0);
});

test('回环 HTTP · 协商及原三链的 502 只返回拒收码，内部命中条款不泄露', async t => {
  const post = await localPost(t, { configured: true, complete: async (_, facts) => facts.text === text ?
    { ...review, concession: 'RELAX_SUN' } : {} });
  const data = { scene, constraints, sceneVersion, snapshotId: first.snapshotId };
  const feasible = { ...constraints, minArea: 680 };
  const { candidates, snapshotId } = await solve(scene, feasible);
  for (const [route, body] of [['choose-concession', { ...input, text }], ['parse-constraints', { scene, text: '楼面' }],
    ['negotiate-infeasible', data], ['explain-comparison', { ...data, constraints: feasible, snapshotId, selectedCandidateId: candidates[0].candidateId }]]) {
    const response = await post('ai/' + route, body);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'AI_PROTOCOL_REJECTED' });
  }
});
