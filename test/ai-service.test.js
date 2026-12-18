import test from 'node:test';
import assert from 'node:assert/strict';
import { preset } from '../src/engine/index.js';
import { createAiClient } from '../server/ai-client.js';
import { createAiService } from '../server/ai-service.js';
import { studioServer } from '../server.js';

const scene = preset();
const constraints = { basePlan: 'a', protectedWindowIds: [], minDirectMinutes: 240, maxLossMinutes: null,
  minArea: 680, lockedEdges: ['S'], allowedActions: ['north_setback'], maxFloorCut: 0, preference: 'preserve_area' };
const input = { scene, constraints, sceneVersion: 8 };
function mocked(answer) {
  const calls = [];
  const client = { configured: true, model: 'local-mock', complete: async (_, facts) => {
    calls.push(facts);
    return answer(facts);
  } };
  return { service: createAiService(client), calls };
}

test('未配置时三链 503，求解不需要模型，health 只含公开字段', async () => {
  const service = createAiService(createAiClient({ apiKey: '', fetchImpl: () => assert.fail('禁止外网') }));
  assert.deepEqual(service.health(), { ok: true, mode: 'studio-m2', aiConfigured: false, modelConfigured: null });
  assert.equal((await service.run(input)).candidates[0].area, 706);
  for (const method of ['parse', 'explain', 'negotiate']) {
    await assert.rejects(service[method](input), { code: 'AI_UNAVAILABLE', status: 503 });
  }
});

test('转译只下发窗位和约束上下文，草案绑定版本与规范化快照，不改变场景', async () => {
  const { service, calls } = mocked(() => ({ constraints, needsClarification: false, questions: [], unmappedPhrases: [], fieldSpans: { allowedActions: '北退' } }));
  const draft = await service.parse({ scene, text: '只允许北退，楼面至少680㎡，直射至少240分钟', sceneVersion: 8 });
  assert.equal(draft.snapshotId, (await service.run(input)).snapshotId);
  assert.equal(draft.sceneVersion, 8);
  assert.equal(calls[0].windowIds.length, 9);
  assert.deepEqual(draft.fieldSpans, { allowedActions: '北退' });
  assert.deepEqual(draft.unmappedPhrases, []);
  await assert.rejects(service.parse({ scene, text: '只允许北退，楼面至少760㎡' }), { code: 'AI_PROTOCOL_REJECTED' });
  assert.equal(calls[0].scene, undefined);
  assert.deepEqual(scene, preset());
});

test('服务端独立复算并绑定候选；篡改、旧快照、伪造字段与错链不触发模型', async () => {
  const { service, calls } = mocked(f => ({ recommendedCandidateId: f.selected.candidateId,
    focusSummary: '满足设定条件，保留局部退让。', riskAdvice: '请复核最不利窗的余量。',
    evidenceChips: f.chips.slice(0, 1) }));
  const r = await service.run(input), id = r.candidates[0].candidateId;
  const request = { ...input, snapshotId: r.snapshotId, selectedCandidateId: id };
  const response = await service.explain(request);
  assert.equal(response.recommendedCandidateId, id);
  assert.match(response.summary, /楼面 800→706 ㎡（-94 ㎡，保留 88.25%）/);
  assert.match(response.summary, /最不利窗 N1-1F-W2 182→246 分钟（\+64 分钟，余量 6 分钟）/);
  assert.equal(response.focusSummary, '满足设定条件，保留局部退让。');
  assert.equal(response.riskAdvice, '请复核最不利窗的余量。');
  assert.equal(response.snapshotId, r.snapshotId);
  assert.equal(calls[0].selected.worstWindow.minutes, 246);
  assert.equal(calls[0].targets.minDirectMinutes, 240);
  assert.equal(calls[0].selected.baselineArea, 800);
  assert.equal(calls[0].notes, undefined);
  assert.equal(calls[0].selected.building, undefined);
  for (const patch of [{ minutes: 999 }, { model: 'x' }, { apiKey: 'x' }, { url: 'x' },
    { scene: { ...scene, rank: 1 } }, { constraints: { ...constraints, area: 777 } }]) {
    await assert.rejects(service.explain({ ...request, ...patch }), RangeError);
  }
  await assert.rejects(service.explain({ ...request, scene: { ...scene, date: '2026-02-01' } }), { code: 'SNAPSHOT_MISMATCH' });
  await assert.rejects(service.explain({ ...request, selectedCandidateId: 'CAND_99' }), { code: 'CANDIDATE_MISMATCH' });
  await assert.rejects(service.negotiate({ ...input, snapshotId: r.snapshotId }), { status: 409, code: 'STATUS_MISMATCH' });
  assert.equal(calls.length, 1);
});

test('无解真实边界才进入谈判；非法回复拒收，程序事实仍可重取', async () => {
  const { service, calls } = mocked(f => ({ conflictDiagnosis: '面积与时长目标冲突，建议分开协商。', relaxationOptions: f.options.map(o => ({
    boundaryCandidateId: o.boundaryCandidateId, negotiationAdvice: o.gapToMinArea ? '协商楼面底线。' : '先和邻楼协商时长缺口。',
  })) }));
  const data = { ...input, constraints: { ...constraints, minArea: 760 } };
  const { snapshotId } = await service.run(data);
  const result = await service.negotiate({ ...data, snapshotId });
  assert.equal(result.relaxationOptions.length, 2);
  assert.match(result.summary, /CAND_00 保面积 800 ㎡ \/ 182 分（N1-1F-W2 直射条件差 58 分）。CAND_\d+ 保日照 706 ㎡ \/ 246 分（面积差 54 ㎡）/);
  assert.equal(result.relaxationOptions[1].negotiationAdvice, '协商楼面底线。');
  assert.equal(calls[0].options[1].area, 706);
  assert.equal(calls[0].options[0].worstWindow.minutes, 182);
  assert.equal(calls[0].targets.minArea, 760);
  assert.equal(calls[0].notes, undefined);
  const invalid = mocked(() => ({ summary: '已满足全部约束' })).service;
  await assert.rejects(invalid.negotiate({ ...data, snapshotId }), { code: 'AI_PROTOCOL_REJECTED' });
  assert.equal((await invalid.run(data)).infeasibleBoundary.bestMeetingSun.area, 706);
});

test('服务端仅用注入的可见事实：纯降层差值可用，模型杜撰数字与未下发窗位不能混入', async () => {
  const data = { ...input, constraints: { ...constraints, allowedActions: ['north_setback', 'lower_floors'], maxFloorCut: 2 } };
  let focusSummary = '建议先核对目标。';
  const { service, calls } = mocked(f => ({ recommendedCandidateId: f.selected.candidateId, focusSummary, riskAdvice: '关注余量。',
    evidenceChips: f.chips.slice(0, 1) }));
  const r = await service.run(data);
  const req = { ...data, snapshotId: r.snapshotId, selectedCandidateId: r.candidates[0].candidateId };
  assert.match((await service.explain(req)).summary, /较纯降层楼面差 \+106 ㎡/);
  assert.equal(calls[0].selected.loweringArea, 600);
  for (focusSummary of ['余量有 59 分钟。', '改成 8 分钟。', '额外的窗号 N1-3F-W1。', '增加 680 分钟。']) {
    await assert.rejects(service.explain(req), { code: 'AI_PROTOCOL_REJECTED' });
  }
  assert.equal((await service.run(data)).candidates[0].area, 706);
});

test('供应商只用注入的模拟传输：JSON、超时、取消、异常和非法响应不得回显', async () => {
  const client = fetchImpl => createAiClient({ apiKey: 'mock-only', fetchImpl, timeoutMs: 15 });
  const ok = client(async (_, req) => {
    assert.equal(req.redirect, 'error');
    assert.equal(JSON.parse(req.body).response_format.type, 'json_object');
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  });
  assert.deepEqual(await ok.complete('test', {}), { ok: true });
  const delayed = client((_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  await assert.rejects(delayed.complete('test', {}), { code: 'AI_TIMEOUT' });
  const cancel = new AbortController();
  const waiting = delayed.complete('test', {}, cancel.signal);
  cancel.abort();
  await assert.rejects(waiting, { code: 'AI_CANCELLED' });
  await assert.rejects(client(async () => { throw Error('sensitive detail'); }).complete('test', {}), { message: 'AI_UNAVAILABLE' });
  await assert.rejects(client(async () => Response.json({})).complete('test', {}), { code: 'AI_PROTOCOL_REJECTED' });
});

test('仅回环 HTTP：静态白名单、五条路由、JSON 类型、字节上限及离线错误码', async t => {
  const server = studioServer(createAiClient({ apiKey: '' }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, type = 'application/json') => fetch(base + '/api/' + path,
    { method: 'POST', headers: { 'Content-Type': type }, body: JSON.stringify(body) });
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/server/ai-client.js')).status, 404);
  assert.equal((await (await fetch(base + '/api/health')).json()).aiConfigured, false);
  assert.equal((await (await post('solver/run', input)).json()).candidates[0].area, 706);
  assert.equal((await post('solver/run', { ...input, area: 1 })).status, 400);
  assert.equal((await post('solver/run', input, 'text/plain')).status, 415);
  assert.equal((await post('solver/run', '窗'.repeat(22000))).status, 413);
  for (const path of ['parse-constraints', 'explain-comparison', 'negotiate-infeasible']) {
    const response = await post(`ai/${path}`, input);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'AI_UNAVAILABLE' });
  }
});

test('2D · 模型越界不可回显：回环接口两链仅返回统一 502，确定性事实不变', async t => {
  let invalid;
  const server = studioServer({ configured: true, model: 'local-mock', complete: async (_, facts) =>
    facts.selected ? { recommendedCandidateId: facts.selected.candidateId, focusSummary: invalid, riskAdvice: '核对余量。', evidenceChips: facts.chips.slice(0, 1) }
      : { conflictDiagnosis: '当前面积和时长存在冲突。', relaxationOptions: facts.options.map(o => ({
        boundaryCandidateId: o.boundaryCandidateId, negotiationAdvice: invalid })) }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const post = (path, data) => fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  for (const minArea of [680, 760]) {
    const data = { ...input, constraints: { ...constraints, minArea } };
    const initial = await (await post('solver/run', data)).json();
    const bound = { ...data, snapshotId: initial.snapshotId };
    if (minArea === 680) bound.selectedCandidateId = initial.candidates[0].candidateId;
    const route = minArea === 680 ? 'ai/explain-comparison' : 'ai/negotiate-infeasible';
    for (invalid of ['可以增加９９９分钟。', '请核对窗号 N9-1F-W9。', '提升售·价。', '已经全部过线。']) {
      const response = await post(route, bound);
      assert.equal(response.status, 502);
      assert.deepEqual(await response.json(), { error: 'AI_PROTOCOL_REJECTED' });
    }
    const after = await (await post('solver/run', data)).json();
    assert.equal(after.snapshotId, initial.snapshotId);
    assert.deepEqual(after.candidates, initial.candidates);
    assert.deepEqual(after.infeasibleBoundary, initial.infeasibleBoundary);
  }
});
