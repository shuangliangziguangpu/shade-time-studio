// Replay the archived live observations and keep the synthetic controls separate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { samples } from '../scripts/check-v23-prepare.mjs';
import { digest, openObserver, safeEvidence, verifyRecord } from '../scripts/provider-observer.mjs';
import { validatePrepareIntent } from '../server/ai-protocol.js';
import { createAiService } from '../server/ai-service.js';
import { example } from '../src/decision-state.js';
import { analyze, area, windows } from '../src/engine/index.js';
import { solve } from '../src/engine/solver.js';
import { intentDigest, materializeIntent } from '../src/scene-draft.js';
import { templateScene } from '../src/templates.js';

const root = new URL('../docs/evidence/v23/', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const evidence = file => safeEvidence(JSON.parse(readFileSync(new URL(file + '.json', root), 'utf8')));
const live = evidence('prepare-live'), upstream = evidence('receipts');
const { records } = live, { receipts } = upstream;
const bodyOf = ({ templateId, sceneVersion, text }) => ({ scene: templateScene(templateId), sceneVersion, text });

test('v2.3 手动观测：测试子进程即便给 --live 也不得打开配置或发请求', async () => {
  await assert.rejects(openObserver('prepare'), /MANUAL_ONLY/);
  for (const args of [[], ['--live'], ['--live', 'extra']]) {
    const result = spawnSync(process.execPath, ['--import', './scripts/loopback-only.js', 'scripts/check-v23-prepare.mjs', ...args],
      { env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8' }, encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /仅手动联网观测/);
    assert.equal(result.stdout, '');
  }
});

test('v2.3 首轮六条上游 400、本机 503：重建请求，校验时序和绑定，任意回执互换均失败', () => {
  assert.equal(live.model, 'deepseek-flash');
  assert.equal(upstream.model, live.model);
  assert.deepEqual([samples.length, records.length, receipts.length], [6, 6, 6]);
  let last = 0;
  for (const [i, { request, ...local }] of records.entries()) {
    const [id, templateId, text] = samples[i], receipt = receipts[i];
    assert.deepEqual(request, { templateId, sceneVersion: 0, text });
    assert.equal(local.id, `${id}-1`);
    assert.equal(local.route, 'ai/prepare-intent');
    assert.deepEqual([local.http, local.response, receipt.http], [503, { error: 'AI_UNAVAILABLE' }, 400]);
    assert.equal(receipt.tokens, undefined); // Not observed, not a count of zero.
    const start = Date.parse(local.startedAtUtc), end = Date.parse(local.endedAtUtc);
    const a = Date.parse(receipt.startedAtUtc), b = Date.parse(receipt.endedAtUtc);
    assert.ok(last <= start && start <= a && a <= b && b <= end && Math.abs(end - start - local.elapsedMs) < 10);
    last = end;
    const body = bodyOf(request);
    assert.ok(verifyRecord({ ...local, receipt }, body));
    assert.equal(verifyRecord({ ...local, receipt }, { ...body, text: text + '改' }), false);
    for (const other of receipts) if (other !== receipt) {
      assert.equal(verifyRecord({ ...local, receipt: other }, body), false);
      assert.equal(verifyRecord({ ...local, receipt: { ...other, id: local.id } }, body), false);
    }
  }
  assert.equal(digest([live, upstream]), 'dce30d0cb7435ec8562e4dc94b675ce907debeb6185e281aa4a30ec5a9f3f815');
});

test('v2.3 修后复测：六题全部尝试顺序、仅本机 502 可重试一次、逐条回执绑定及互换拒绝', () => {
  const batch = evidence('prepare-live-postfix'), provider = evidence('receipts-postfix');
  assert.equal(batch.model, 'deepseek-flash');
  assert.equal(provider.model, batch.model);
  assert.equal(provider.receipts.length, batch.records.length);
  assert.equal(new Set(provider.receipts.map(r => r.idDigest)).size, provider.receipts.length);
  let index = 0, lastEnd = Date.parse(records.at(-1).endedAtUtc);
  for (const [id, templateId, text] of samples) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const { request, ...local } = batch.records[index];
      const receipt = provider.receipts[index++];
      assert.deepEqual(request, { templateId, sceneVersion: 0, text });
      assert.equal(local.id, `${id}-${attempt}`);
      assert.equal(local.route, 'ai/prepare-intent');
      assert.equal(receipt.id, local.id);
      assert.match(receipt.idDigest, /^[a-f0-9]{64}$/);
      const start = Date.parse(local.startedAtUtc), end = Date.parse(local.endedAtUtc);
      const a = Date.parse(receipt.startedAtUtc), b = Date.parse(receipt.endedAtUtc);
      assert.ok(lastEnd <= start && start <= a && a <= b && b <= end, local.id);
      assert.ok(Math.abs(end - start - local.elapsedMs) < 10, local.id);
      lastEnd = end;
      const body = bodyOf(request);
      assert.ok(verifyRecord({ ...local, receipt }, body), local.id);
      for (const other of provider.receipts) if (other !== receipt) {
        assert.equal(verifyRecord({ ...local, receipt: other }, body), false, `${local.id} / ${other.id}`);
        assert.equal(verifyRecord({ ...local, receipt: { ...other, id: local.id } }, body), false, `${local.id} / ${other.id}`);
      }
      if (local.http !== 502) break;
    }
  }
  assert.equal(index, batch.records.length);
  assert.equal(digest([batch, provider]), '67999d1115f4adfd8dda517c7148e68736321796e5fdba7d2ce7240c69b158dd');
});

test('v2.3 修后复测：按原请求复核每条本机 200 的草案协议、意图摘要与完整确定性物化预检', async () => {
  const accepted = evidence('prepare-live-postfix').records.filter(record => record.http === 200);
  assert.deepEqual(accepted.map(r => r.id), ['P01-2', 'P02-1', 'P03-1', 'P04-1', 'P05-1', 'P06-1']);
  for (const { id, request, response } of accepted) {
    const body = bodyOf(request), { scene, sceneVersion, text } = body;
    const draft = validatePrepareIntent(response.draft, scene, text);
    assert.deepEqual(response, { sceneVersion, intentDigest: await intentDigest(body, draft), draft,
      materialized: materializeIntent(scene, draft.intent) }, id);
  }
});

test('v2.3 六条原文的独立离线对照：协议、否定边界与确定性预检（不计入真实成功）', async () => {
  const mass = (city, solarTerm, width, depth, floors, neighborFloors, gapMeters) => ({
    kind: 'draft_massing', city, solarTerm, project: { width, depth, floors },
    neighbors: [{ side: 'N', floors: neighborFloors, gapMeters }],
  });
  const controls = [
    [mass('哈尔滨', '冬至', 22, 11, 4, 5, 15), 968, 15, 2, 117],
    [mass('大连', '大寒', 20, 10, 3, 4, 12), 600, 12, 0, 161],
    [{ kind: 'edit_action', actionId: 'ADD_ONE_TOP_FLOOR' }, 1000, 9, 0, 182],
    [{ kind: 'protect_scope', buildingId: 'N1', groundOnly: true }, 2016, 24, 7, 76],
    [{ kind: 'seed_template', templateId: 'T1' }, 800, 9, 0, 182],
    [{ kind: 'edit_action', actionId: 'REMOVE_ONE_TOP_FLOOR' }, 600, 9, 0, 321],
  ];
  for (const [i, [intent, projectArea, totalWindows, belowThresholdCount, minutes]] of controls.entries()) {
    const input = bodyOf(records[i].request), { scene, text, sceneVersion } = input;
    const draft = { intent, fieldSpans: {}, needsClarification: i === 1,
      unmappedPhrases: i === 1 ? ['保留露天棋桌', '避开古树'] : [], questions: i === 1 ? ['是否暂时搁置外部要求？'] : [] };
    const service = createAiService({ configured: true, complete: async () => draft });
    const result = await service.prepare(input);
    const materialized = materializeIntent(scene, validatePrepareIntent(draft, scene, text).intent);
    assert.deepEqual(result, { sceneVersion, intentDigest: await intentDigest(input, draft), draft, materialized });
    assert.deepEqual(materialized.previewStats, { buildingCount: i === 3 ? 3 : 2, projectArea, totalWindows,
      measuredWindows: totalWindows, threshold: 120, belowThresholdCount,
      worstWindow: { id: i === 3 ? 'N1-1F-W3' : 'N1-1F-W2', minutes } });
    if (i === 3) assert.deepEqual(materialized.nextScopeIds, ['N1-1F-W1', 'N1-1F-W2', 'N1-1F-W3']);
    if (i === 5) assert.throws(() => validatePrepareIntent({ ...draft, intent: controls[2][0] }, scene, text),
      { code: 'AI_PROTOCOL_REJECTED' });
  }
});

test('v2.3 矩阵：逐脚本核对两轮 7×2 实际通道、退出码、四视口和源文件摘要', () => {
  const { startCommit, keyless, runs, channels, sha256Lf } = evidence('matrix');
  const baseline = evidence('matrix-93ee3c0');
  assert.deepEqual([baseline.startCommit.slice(0, 7), startCommit.slice(0, 7)], ['93ee3c0', 'ebbedc2']);
  const outcomes = rows => rows.map(({ startedAtUtc, endedAtUtc, elapsedMs, ...result }) => result);
  assert.deepEqual(outcomes(runs), outcomes(baseline.runs));
  assert.deepEqual(baseline.sha256Lf, sha256Lf);
  const suites = ['m15', 'm2c', 'm2d', 'm2_replay', 'edit', 'insights', 'prepare'];
  assert.equal(keyless, true);
  assert.equal(runs.length, 14);
  for (const suite of [...suites, 'support']) {
    const script = `test/browser_${suite}.py`;
    assert.equal(sha(readFileSync(new URL('../' + script, import.meta.url), 'utf8').replaceAll('\r\n', '\n')), sha256Lf[script]);
    if (suite === 'support') continue;
    for (const channel of ['msedge', 'chromium']) {
      const matches = runs.filter(r => r.script === script && r.requestedChannel === channel);
      assert.equal(matches.length, 1);
      const [r] = matches;
      assert.deepEqual([r.channel, r.version, r.exitCode, r.passed], [channel, channels[channel], 0, true]);
      assert.ok(r.elapsedMs > 0 && r.startedAtUtc < r.endedAtUtc);
      if (suite === 'm2d') {
        assert.deepEqual(r.rows.map(row => row.viewport), [[1024, 768], [1280, 800], [1440, 900], [1920, 1080]]);
        for (const row of r.rows) assert.deepEqual([row.passed, row.errors, row.checks.length, row.anchorCount], [true, [], 11, 4]);
      } else if (suite === 'm2_replay') {
        assert.deepEqual(r.comparison, ['38f4cf898736739d']);
        assert.equal(r.negotiationWithheld, true);
      } else assert.equal(r.checks.length, ({ m15: 4, m2c: 11 })[suite] ?? 1);
    }
  }
});

test('v2.3 五张实机 PNG：逐图验摘要、尺寸、模型配置、两次求解快照和叠影读数', async () => {
  const { captures, deviceScaleFactor } = evidence('screens/captures');
  const names = ['default-sunpath', 'extreme-200m-fixed', 'spillover-alert', 'old-community-custom', 'live-ai-builder'];
  assert.deepEqual(captures.map(c => c.file), names.map(name => `v23-${name}.png`));
  for (const [i, c] of captures.entries()) {
    const bytes = readFileSync(new URL('screens/' + c.file, root));
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(sha(bytes), c.sha256);
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], c.pixels);
    assert.deepEqual(c.pixels, c.viewport.map(px => px * deviceScaleFactor));
    assert.ok(c.pixels[0] >= 3840 && c.pixels[1] >= 2160);
    assert.equal(c.health.http, 200);
    assert.equal(c.health.response.aiConfigured, i === 4);
    assert.equal(c.health.response.modelConfigured, i === 4 ? live.model : null);
    const calls = i === 4 ? c.attempts.map(() => '/api/ai/prepare-intent') : i >= 2 ? ['/api/solver/run'] : [];
    assert.deepEqual(c.apiRoutes, ['/api/health', ...calls]);
  }
  const [standard, wall, shift, addition] = captures;
  const base = templateScene('1');
  base.b.segments.at(-1).n = standard.northSetbackMeters;
  assert.deepEqual([standard.northSetbackMeters, standard.area, standard.directMinutes],
    [4.7, area(base.b), analyze(base).b['N1-1F-W2'].minutes]);
  assert.deepEqual([wall.widthMeters, wall.floors, wall.columns, wall.windows], [200, 12, 3, 36]);
  for (const c of [shift, addition]) {
    const scene = templateScene(c.preset);
    const { constraints } = example(c === shift ? 'C' : 'T1', scene);
    if (c === shift) constraints.protectedWindowIds = windows(scene).filter(w => w.buildingId === 'N1').map(w => w.id);
    else scene.threshold = c.threshold;
    const result = await solve(scene, constraints), best = result.candidates[0];
    assert.deepEqual([c.snapshotId, c.candidateId, c.area, c.directMinutes],
      [result.snapshotId, best.candidateId, best.area, best.worstWindow.minutes]);
    if (c === shift) {
      assert.equal(best.building.x, c.eastShiftMeters);
      assert.match(c.warning, /跨楼栋利益转移告警.*76 → 147 分.*119 → 111 分.*单窗最大降幅 67 分/s);
    } else assert.equal(best.building.segments.at(-1).n, c.northSetbackMeters);
  }
});

test('v2.3 独立直连展图：空白沙盘仍待确认，回放原始报文摘要、字段依据和程序预检', async () => {
  const capture = evidence('screens/captures').captures.at(-1);
  assert.equal(capture.confirmed, false);
  assert.equal(capture.attempts.length, 1);
  const [{ http, request, response, requestSha256, responseSha256, elapsedMs }] = capture.attempts;
  assert.deepEqual([http, elapsedMs], [200, 2018]);
  assert.deepEqual(request, { scene: templateScene('3'), sceneVersion: 2, text: capture.text });
  assert.equal(sha(JSON.stringify(request)), requestSha256);
  assert.equal(sha(JSON.stringify(response)), responseSha256);
  const draft = validatePrepareIntent(response.draft, request.scene, request.text);
  assert.equal(Object.keys(draft.fieldSpans).length, 8);
  assert.equal(draft.needsClarification, false);
  assert.deepEqual(draft.intent, { kind: 'draft_massing', city: '哈尔滨', solarTerm: '冬至',
    project: { width: 22, depth: 11, floors: 4 }, neighbors: [{ side: 'N', gapMeters: 15, floors: 5 }] });
  const materialized = materializeIntent(request.scene, draft.intent);
  assert.deepEqual(response, { sceneVersion: request.sceneVersion, intentDigest: await intentDigest(request, draft), draft, materialized });
  assert.deepEqual(materialized.previewStats, { buildingCount: 2, projectArea: 968, totalWindows: 15,
    measuredWindows: 15, belowThresholdCount: 2, threshold: 120, worstWindow: { id: 'N1-1F-W2', minutes: 117 } });
});
