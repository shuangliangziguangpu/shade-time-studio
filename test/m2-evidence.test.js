// Replay the fixed acceptance sample without configuration or a provider call.
// This checks reproducibility, not the authenticity of the original transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { preset, trace, windows } from '../src/engine/index.js';
import { snapshotId, solve } from '../src/engine/solver.js';
import { validateDraft, comparisonFacts, validateComparison, negotiationFacts, validateNegotiation } from '../server/ai-protocol.js';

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
  for (const [i, record] of records.slice(0, 2).entries()) {
    const { snapshotId: id, sceneVersion, ...draft } = record.response;
    assert.equal(sceneVersion, 0);
    assert.equal(validateDraft(draft, scene, record.text).needsClarification, i === 1);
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
  validateComparison(explanation, best, comparisonFacts(best, comparison.constraints));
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
  assert.equal(validateNegotiation(advice, historical, facts).relaxationOptions.length, 2);
});
