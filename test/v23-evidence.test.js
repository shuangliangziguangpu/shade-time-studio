// Recheck live failures as failures. Offline controls are not provider output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { samples } from '../scripts/check-v23-prepare.mjs';
import { digest, openObserver, safeEvidence, verifyRecord } from '../scripts/provider-observer.mjs';
import { validatePrepareIntent } from '../server/ai-protocol.js';
import { createAiService } from '../server/ai-service.js';
import { intentDigest, materializeIntent } from '../src/scene-draft.js';
import { templateScene } from '../src/templates.js';

const root = new URL('../docs/evidence/v23/', import.meta.url);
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
