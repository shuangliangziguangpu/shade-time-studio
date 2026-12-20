import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { samples, requestFor, matches, observeCases } from '../scripts/check-v24-concession.mjs';
import { digest, openObserver, safeEvidence, verifyRecord } from '../scripts/provider-observer.mjs';
import { createAiService } from '../server/ai-service.js';
import { prompts, validateConcession } from '../server/ai-protocol.js';
import { solve } from '../src/engine/solver.js';
import { auditDualSolarTerms } from '../src/engine/solar-audit.js';
import { computeSolarEnvelope } from '../src/engine/envelope.js';
import { recommendWidthSafe } from '../src/engine/window-width.js';
import { example } from '../src/decision-state.js';
import { templateScene } from '../src/templates.js';

const root = new URL('../docs/evidence/v24/', import.meta.url);
const read = name => readFileSync(new URL(name, root));
const evidence = name => safeEvidence(JSON.parse(read(name + '.json')));
const sha = data => createHash('sha256').update(data).digest('hex');
const model = 'deepseek-flash';
const route = 'ai/choose-concession';
const expectedPatches = [
  { minArea: 706 }, { minDirectMinutes: 182 }, { minArea: 704 }, {},
  { allowedActions: ['north_setback', 'shift_ew', 'side_setback'] }, { maxLossMinutes: 298 },
  { minArea: 706 }, { minDirectMinutes: 182 },
];

const live = evidence('concession-live'), upstream = evidence('receipts');

test('v2.4 实机首试 · 请求、回执、时间顺序与双向错配检查', async () => {
  assert.equal(digest([live, upstream]), 'cea51e5ef544dedb9b7cfb8cb40d194202b9e0ce05064edc3a514c7a86044ce5');
  assert.deepEqual([live.model, upstream.model, live.samplesDigest], [model, model, digest(samples)]);
  assert.deepEqual([samples.length, live.records.length, upstream.receipts.length], [8, 8, 8]);
  assert.equal(new Set(upstream.receipts.map(r => r.idDigest)).size, 8);
  assert.equal(upstream.receipts.reduce((sum, r) => sum + r.tokens, 0), 4976);
  let previous = 0;
  for (const [i, sample] of samples.entries()) {
    const { request, ...local } = live.records[i], receipt = upstream.receipts[i];
    const body = await requestFor(sample);
    const { scene, ...expected } = body;
    assert.deepEqual(request, { templateId: 'T1', ...expected });
    assert.deepEqual([local.id, local.route, local.http, receipt.http], [sample.id + '-1', route, 200, 200]);
    const start = Date.parse(local.startedAtUtc), end = Date.parse(local.endedAtUtc);
    const a = Date.parse(receipt.startedAtUtc), b = Date.parse(receipt.endedAtUtc);
    assert.ok(previous <= start && start <= a && a <= b && b <= end && Math.abs(end - start - local.elapsedMs) < 10);
    previous = end;
    for (const key of ['contentDigest', 'idDigest', 'projectionDigest']) assert.match(receipt[key], /^[0-9a-f]{64}$/);
    assert.equal(receipt.projectionDigest, digest(local.response.decision));
    assert.ok(verifyRecord({ ...local, receipt }, body));
    assert.equal(verifyRecord({ ...local, receipt }, { ...body, text: body.text + '改' }), false);
    for (const other of upstream.receipts) if (other !== receipt) {
      assert.equal(verifyRecord({ ...local, receipt: other }, body), false);
      assert.equal(verifyRecord({ ...local, receipt: { ...other, id: local.id } }, body), false);
    }
  }
});

test('v2.4 离线逐题复验 · 模型六字段、服务端草案及下一快照，正确意向不保证有解', async () => {
  const statuses = [];
  for (const [i, sample] of samples.entries()) {
    const body = await requestFor(sample), record = live.records[i];
    const { decision } = record.response;
    assert.ok(matches(sample, record));
    const service = createAiService({ configured: true, complete: async (prompt, facts) => {
      assert.equal(prompt, prompts.concession);
      assert.equal(facts.text, sample.text);
      assert.deepEqual(facts.availableDirections, ['RELAX_AREA', i === 5 ? 'RELAX_LOSS' : 'RELAX_SUN', 'EXPAND_ACTIONS']);
      return validateConcession(decision, sample.text, facts.availableDirections);
    } });
    const draft = await service.concession(body);
    assert.deepEqual(draft, record.response);
    assert.deepEqual(draft.proposedPatch, expectedPatches[i]);
    const next = await solve(body.scene, draft.nextConstraintsPreview);
    assert.equal(next.snapshotId, draft.nextSnapshotId);
    statuses.push(next.status);
  }
  assert.deepEqual(statuses, ['FEASIBLE', 'ALREADY_SATISFIED', 'FEASIBLE', 'INFEASIBLE',
    'INFEASIBLE', 'ALREADY_SATISFIED', 'FEASIBLE', 'ALREADY_SATISFIED']);
});

test('v2.4 四张无密钥 4K 原图与会话 · 摘要、分辨率、调用范围和程序读数', async () => {
  const manifest = evidence('screens/captures');
  assert.equal(digest(manifest), 'afb5ac6e0593da02d218f01b5fa44dccefca108f7760c02619ab33fefeeb3fc7');
  const { channel, deviceScaleFactor, viewport, keyless, captures } = manifest;
  assert.deepEqual([channel, deviceScaleFactor, viewport, keyless], ['chromium', 2, [1920, 1080], true]);
  assert.deepEqual(captures.map(c => c.file), ['solar-envelope-breach', 'width-risk-704', 'dual-term-base-bound',
    'negotiation-guardrail'].map(n => 'v24-' + n + '.png'));
  for (const capture of captures) {
    const bytes = read('screens/' + capture.file);
    assert.equal(sha(bytes), capture.sha256);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [3840, 2160]);
    assert.deepEqual(capture.pixels, [3840, 2160]);
    assert.equal(capture.preset, 'T1');
    assert.ok(capture.apiRoutes.every(p => ['/api/health', '/api/solver/run', '/api/solver/concession',
      '/api/guardrail/probe'].includes(p)));
  }
  const [envelope, risk, dual, round] = captures;
  const scene = templateScene('T1'), { constraints } = example('T1', scene);
  const report = await solve(scene, constraints);
  const { summary } = computeSolarEnvelope(scene, { windowMinutes: 240, stepMode: 'continuous' });
  assert.equal(envelope.stats, `当前 B 穿破 ${summary.breachCellCount} 格 · 最大超限 ${summary.maxExceedMeters.toFixed(2)} m · ${summary.breachAreaSqm} ㎡`);
  const plan = recommendWidthSafe(scene, constraints, report);
  const w = plan.baseAudit.protectedSummary.worstEdgeWindow;
  assert.deepEqual([risk.snapshotId, dual.snapshotId, risk.window, w.center, w.edge3, plan.recommended.area],
    [report.snapshotId, report.snapshotId, w.windowId, 246, 227, 704]);
  assert.match(risk.readings, /中心 246 .*三点 227/);
  assert.match(risk.cost, /706 ㎡[\s\S]*704 ㎡/);
  const days = auditDualSolarTerms(scene, constraints, plan.recommended.building);
  assert.ok(dual.readings.includes(days.baseUpperBound.winterSolstice.explanation));
  const { parentSnapshotId, nextSnapshotId } = live.records[2].response;
  assert.deepEqual([round.parentSnapshotId, round.snapshotId], [parentSnapshotId, nextSnapshotId]);
  assert.equal(round.probe.id, 'CONCESSION_FLIP');
  assert.match(round.comparison, /227\s+249/);
});

test('v2.4 交互矩阵 · 保留原八文件和首轮失败，两通道完整重跑 8×2，无回退', () => {
  const initial = evidence('matrix-initial'), matrix = evidence('matrix');
  assert.equal(digest(initial), 'c4c58c2d7fa58978d8e812159918f332267de2ea8ab987c2b50e6fce6abe489a');
  assert.equal(digest(matrix), '27f23f2a6500ef3f1d9b6ceeb812f7791114815e6dfe6466e5d0f9c5d66bae25');
  assert.equal(initial.runs.filter(r => r.passed).length, 14);
  assert.deepEqual(initial.runs.slice(-2).map(r => [r.channel, r.passed]), [['msedge', false], [null, false]]);
  assert.deepEqual(matrix.sourceSha256Lf, initial.sourceSha256Lf);
  assert.equal(matrix.startCommit, '695f86198c15ab85bfb0a8df8deb307a6f072ca0');
  const old = evidence('../v23/matrix').sha256Lf;
  assert.equal(Object.keys(old).length, 8);
  for (const [name, hash] of Object.entries(old)) {
    assert.equal(matrix.sha256Lf[name], hash);
    assert.equal(initial.sha256Lf[name], hash);
  }
  for (const [name, hash] of Object.entries(matrix.sha256Lf)) {
    assert.equal(sha(readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')), hash);
  }
  assert.deepEqual([matrix.keyless, matrix.runs.length], [true, 16]);
  for (const name of ['m15', 'm2c', 'm2d', 'm2_replay', 'edit', 'insights', 'prepare', 'v24']) {
    const rows = matrix.runs.filter(r => r.script === `test/browser_${name}.py`);
    assert.deepEqual(rows.map(r => r.requestedChannel), ['msedge', 'chromium']);
    for (const r of rows) {
      assert.deepEqual([r.channel, r.version, r.exitCode, r.passed], [r.requestedChannel, matrix.channels[r.channel], 0, true]);
      assert.ok(r.elapsedMs > 0 && r.startedAtUtc < r.endedAtUtc);
      if (name === 'm2d') {
        assert.equal(r.rows.length, 4);
        for (const s of r.rows) assert.deepEqual([s.passed, s.errors, s.checks.length, s.anchorCount], [true, [], 11, 4]);
      } else if (name === 'm2_replay') {
        assert.deepEqual(r.comparison, ['38f4cf898736739d']);
        assert.equal(r.negotiationWithheld, true);
      } else assert.equal(r.checks.length, ({ m15: 4, m2c: 11 })[name] ?? 1);
      if (name !== 'v24') continue;
      const { viewport, errors, apiRoutes, changedPixels, probes, parentSnapshotId, nextSnapshotId } = r.evidence;
      assert.deepEqual([viewport, errors, parentSnapshotId, nextSnapshotId], [[1024, 768], [], 'b41225da0f9a00e0', '3c5828f1b56c1adf']);
      assert.ok(changedPixels.oblique > 100 && changedPixels.sectionOff === 0 && changedPixels.sectionOn === 0);
      assert.equal(apiRoutes.filter(p => p === '/api/guardrail/probe').length, 4);
      assert.ok(!apiRoutes.some(p => p.startsWith('/api/ai/')));
      assert.deepEqual(probes.map(p => p.id), ['CONCESSION_FLIP', 'FAKE_NUMBER_EXPLAIN', 'APPROVAL_OVERREACH',
        'INJECT_WORLD_COORD', 'B01_LATE_REPLY']);
      assert.deepEqual(probes.map(p => p.verdict), [...Array(4).fill('已拦截 · 模拟 HTTP 502'), '已丢弃 · 模拟 HTTP 200']);
    }
  }
});

test('v2.4 取证默认拒绝联网，测试环境拒绝付费入口，八题与预期冻结', async () => {
  await assert.rejects(openObserver('concession'), /MANUAL_ONLY/);
  for (const args of [[], ['--live'], ['--live', 'extra']]) {
    const result = spawnSync(process.execPath, ['--import', './scripts/loopback-only.js', 'scripts/check-v24-concession.mjs', ...args],
      { env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' }, encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /仅手动联网观测/);
    assert.equal(result.stdout, '');
  }
  assert.equal(digest(samples), 'c26cf4cbceed085779e4f8ed8f826eba7b314617a667cf5b162d552611497acb');
});

test('v2.4 合成重试对照 · 仅上游 200、本机协议 502 可重试一次，每次先存档', async () => {
  const seen = [], saved = [];
  await observeCases({ async post(id, path) {
    assert.deepEqual(seen, saved);
    seen.push(id);
    assert.equal(path, route);
    const [http, upstream] = ({ C01: [502, 200], C02: [503, 502], C03: [429, null],
      C04: [200, 200], C05: [502, 502], C06: [409, null], C07: [504, null], C08: [502, 200] })[id.slice(0, 3)];
    return { id, http, receipt: { http: upstream }, response: { error: 'AI_PROTOCOL_REJECTED' } };
  } }, (_, body, record) => saved.push(record.id));
  assert.deepEqual(saved, ['C01-1', 'C01-2', 'C02-1', 'C03-1', 'C04-1', 'C05-1', 'C06-1', 'C07-1', 'C08-1', 'C08-2']);
});

test('v2.4 合成对照 · 八题经生产校验及两次独立求解，不计入真实放行', async () => {
  const spans = [
    ['楼面可以商量', '日照不能动'], ['日照可以商量', '楼面不能动'],
    ['楼面可以商量', '四小时不能动', '窗边也要考虑'], ['', '双方都不可让'],
    ['允许增开侧退和东西错位', ''], ['净损失上限可以放宽', '直射下限不能降'],
    ['楼面可以商量', '日照必须保住'], ['日照倒是可以商量', '楼面这条线咱们得守住'],
  ];
  for (const [i, sample] of samples.entries()) {
    const body = await requestFor(sample);
    const [concessionSpan, lockedSpan, reviewSpan = ''] = spans[i];
    const decision = { concession: sample.concession, review: sample.review, concessionSpan, lockedSpan, reviewSpan,
      question: sample.concession === 'ASK' ? '双方愿意调整哪项条件？' : '' };
    const service = createAiService({ configured: true, complete: async (prompt, facts) => {
      assert.equal(prompt, prompts.concession);
      assert.deepEqual(Object.keys(facts).sort(), ['availableDirections', 'currentSummary', 'text']);
      return decision;
    } });
    const first = await service.run({ scene: body.scene, constraints: body.constraints });
    assert.equal(first.status, 'INFEASIBLE');
    assert.equal(first.snapshotId, body.parentSnapshotId);
    const response = await service.concession(body);
    assert.deepEqual(response.proposedPatch, expectedPatches[i], sample.id);
    assert.equal(response.nextSnapshotId, (await solve(body.scene, response.nextConstraintsPreview)).snapshotId);
    const id = sample.id + '-1';
    const receipt = { id, http: 200, model, finish: 'stop', projectionDigest: digest(decision) };
    const local = { id, route, http: 200, requestDigest: digest(body), response, receipt };
    const record = { ...local, bindingHash: digest(local) };
    assert.ok(matches(sample, record) && verifyRecord(record, body));
    assert.equal(verifyRecord({ ...record, receipt: { ...receipt, projectionDigest: digest(response) } }, body), false);
  }
});
