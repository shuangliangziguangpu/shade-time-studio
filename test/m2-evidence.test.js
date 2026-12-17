// Replay the fixed acceptance sample without configuration or a provider call.
// This checks reproducibility, not the authenticity of the original transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { preset, trace, windows } from '../src/engine/index.js';
import { snapshotId, solve } from '../src/engine/solver.js';
import { validateDraft, comparisonFacts, validateComparison, negotiationFacts, validateNegotiation } from '../server/ai-protocol.js';
import { digest } from '../scripts/provider-observer.mjs';

async function evidence(name) {
  const text = await readFile(new URL(`../docs/evidence/m2/${name}.json`, import.meta.url), 'utf8');
  assert.ok(!/authorization|bearer\s|api[_-]?key|sk-[\w-]{12,}|[a-z]:[\\/]|file:|https?:|\/(?:users|home)\//i.test(text), '归档不应含敏感字段或地址');
  return JSON.parse(text);
}

test('2D 离线重放：两份转译、候选与每枚整分证据、两条边界及本机拒收', async () => {
  const { records, scenePreset } = await evidence('business');
  const { receipts } = await evidence('receipts');
  const scene = preset(scenePreset);
  assert.deepEqual(records.map(r => r.http), [200, 200, 200, 409, 200]);
  assert.equal(new Set(receipts.map(r => r.idDigest)).size, 4);
  assert.ok(receipts.length === 4 && receipts.every(r => r.http === 200 && r.finish === 'stop'));
  // M2 did not record a content digest. Pin the published pairs in order,
  // without retrofitting metadata into the historical JSON or claiming a signature.
  const upstream = records.filter(r => r.http === 200);
  assert.deepEqual(upstream.map((record, i) => digest({ record, receipt: receipts[i] })), [
    '669d352f266f2a387f1a29da0aa0e95c469b5f8027dd52b8daec25c438ceb4a3',
    '205aa76af416098e4d4f14583056b3bac1226167d32d5c6a68317280fc48f901',
    '72a6b1b2a470ad197626a34744d82b7dee6977f055c5e64f783ac52a59eaac8a',
    '18124c51502dc7fe73e484b035d1aeebbf0347df0153ea56690639f9b141d7d7',
  ]);
  for (const [i, record] of records.slice(0, 2).entries()) {
    const { snapshotId: id, sceneVersion, ...draft } = record.response;
    assert.equal(sceneVersion, 0);
    // Historical replies lack M3 source spans. Recheck their constraints and
    // bindings independently; no live endpoint accepts the legacy schema.
    assert.throws(() => validateDraft(draft, scene, record.text), { code: 'AI_PROTOCOL_REJECTED' });
    assert.equal(draft.needsClarification, i === 1);
    assert.equal(draft.questions.length, i);
    assert.equal(await snapshotId(scene, draft.constraints), id);
  }
  const [, , comparison, rejected, negotiation] = records;
  const r = await solve(scene, comparison.constraints);
  // M2 chose the integer 5 m candidate. M3 ranks a finer setback ahead of it.
  const best = r.candidates.find(o => o.candidateId === comparison.selectedCandidateId);
  assert.ok(r.candidates[0].area > best.area);
  const { snapshotId: id, sceneVersion, ...explanation } = comparison.response;
  assert.equal(id, r.snapshotId);
  assert.equal(sceneVersion, r.sceneVersion);
  assert.equal(comparison.selectedCandidateId, best.candidateId);
  assert.equal(comparison.status, r.status);
  const projected = comparisonFacts(best, comparison.constraints);
  assert.throws(() => validateComparison(explanation, best, projected), { code: 'AI_PROTOCOL_REJECTED' });
  assert.equal(explanation.recommendedCandidateId, best.candidateId);
  assert.deepEqual(explanation.evidenceChips, projected.chips);
  assert.deepEqual(comparison.facts, { area: best.area, minutes: best.worstWindow.minutes, verifiedChips: explanation.evidenceChips.length });
  for (const chip of explanation.evidenceChips) {
    const win = windows(scene).find(w => w.id === chip.windowId);
    assert.equal(trace({ ...scene, b: best.building }, chip.mode, win, chip.minute).blockerId, chip.blockerPartId);
  }
  assert.equal(rejected.snapshotId, r.snapshotId);
  assert.ok(!r.candidates.some(c => c.candidateId === rejected.selectedCandidateId));
  assert.equal(rejected.response.error, 'CANDIDATE_MISMATCH');
  const conflict = await solve(scene, negotiation.constraints);
  const { snapshotId: bound, sceneVersion: version, ...advice } = negotiation.response;
  assert.equal(bound, conflict.snapshotId);
  assert.equal(version, conflict.sceneVersion);
  assert.equal(conflict.status, 'INFEASIBLE');
  assert.equal(conflict.stats.feasibleCount, 0);
  assert.ok(conflict.infeasibleBoundary.bestMeetingSun.area > best.area);
  const historical = { ...conflict.infeasibleBoundary, bestMeetingSun: { ...best, gapToMinArea: negotiation.constraints.minArea - best.area } };
  const facts = negotiationFacts(historical, negotiation.constraints);
  assert.deepEqual(negotiation.facts, { feasibleCount: 0, ...facts });
  assert.throws(() => validateNegotiation(advice, historical, facts), { code: 'AI_PROTOCOL_REJECTED' });
  assert.deepEqual(advice.relaxationOptions.map(o => o.boundaryCandidateId), facts.options.map(o => o.boundaryCandidateId));
});
