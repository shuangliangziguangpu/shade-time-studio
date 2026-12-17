// Manual, opt-in only. The local server owns configuration; never log bodies.
import { mkdir, writeFile } from 'node:fs/promises';
import { preset, trace, windows } from '../src/engine/index.js';
import { snapshotId } from '../src/engine/solver.js';
import { validateComparison, validateDraft, validateNegotiation, comparisonFacts, negotiationFacts } from '../server/ai-protocol.js';

const task = process.argv[2];
if (process.env.NODE_TEST_CONTEXT || !['--connect', '--business'].includes(task)) {
  console.error('仅供本机手动核验：node scripts/check-ai-business.js --connect 或 --business（会请求模型）');
  process.exit(2);
}
const evidence = process.argv.includes('--evidence') && task === '--business';
const origin = `http://127.0.0.1:${Number(process.env.PORT || 43151)}/api/`;
const scene = preset();
const stamp = new Date().toISOString().replaceAll(':', '-');
const records = [];
function verify(ok) {
  if (!ok) throw Error('CHECK_FAILED');
}
async function check(route, body, expected = 200) {
  const started = performance.now();
  const response = await fetch(origin + route, { redirect: 'error', ...(body && { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const result = await response.json();
  const code = ['AI_PROTOCOL_REJECTED', 'AI_TIMEOUT', 'AI_UNAVAILABLE', 'CANDIDATE_MISMATCH'].includes(result.error) ? result.error : '';
  console.log(route, response.status, code);
  verify(response.status === expected);
  if (route.startsWith('ai/')) records.push({ route, http: response.status, elapsedMs: Math.round(performance.now() - started) });
  return result;
}

async function parse(text, clarify) {
  const { snapshotId: id, sceneVersion, ...value } = await check('ai/parse-constraints', { scene, text });
  const draft = validateDraft(value, scene, text);
  verify(sceneVersion === 0 && id === await snapshotId(scene, draft.constraints) && draft.needsClarification === clarify);
  const c = draft.constraints;
  if (!clarify) verify(c.minDirectMinutes === 240 && c.minArea === 680 && c.basePlan === 'a' && c.lockedEdges.join() === 'S' && c.preference === 'preserve_area' &&
    c.allowedActions.join() === 'north_setback' && c.protectedWindowIds.join() === 'N1-1F-W1,N1-1F-W2,N1-1F-W3');
  else verify(['地铁', '房价'].every(word => draft.questions.join('').includes(word)));
  Object.assign(records.at(-1), { text, response: { snapshotId: id, sceneVersion, ...draft } });
}

async function decision(minArea) {
  const constraints = { basePlan: 'a', protectedWindowIds: [], minDirectMinutes: 240, minArea,
    maxLossMinutes: null, lockedEdges: ['S'], allowedActions: ['north_setback'], maxFloorCut: 0, preference: 'preserve_area' };
  const report = await check('solver/run', { scene, constraints });
  const bound = { scene, constraints, snapshotId: await snapshotId(scene, constraints) };
  verify(report.snapshotId === bound.snapshotId && report.sceneVersion === 0);
  if (minArea === 680) {
    const best = report.candidates[0];
    verify(report.status === 'FEASIBLE' && best.area === 700 && best.worstWindow.minutes === 298 && best.building.segments.at(-1).n === 5);
    const selectedCandidateId = best.candidateId;
    const result = await check('ai/explain-comparison', { ...bound, selectedCandidateId });
    const { snapshotId: id, sceneVersion, ...reply } = result;
    verify(id === bound.snapshotId && sceneVersion === 0);
    validateComparison(reply, best, comparisonFacts(best, constraints));
    verify(reply.evidenceChips.length > 0);
    const preview = { ...scene, b: best.building };
    for (const chip of reply.evidenceChips) {
      const win = windows(preview).find(w => w.id === chip.windowId);
      verify(win && trace(preview, chip.mode, win, chip.minute).blockerId === chip.blockerPartId);
    }
    Object.assign(records.at(-1), { constraints, selectedCandidateId, status: report.status,
      facts: { area: best.area, minutes: best.worstWindow.minutes, verifiedChips: reply.evidenceChips.length }, response: result });
    const invalid = await check('ai/explain-comparison', { ...bound, selectedCandidateId: 'CAND_99' }, 409);
    verify(invalid.error === 'CANDIDATE_MISMATCH');
    Object.assign(records.at(-1), { snapshotId: id, selectedCandidateId: 'CAND_99', response: { error: invalid.error } });
  } else {
    const b = report.infeasibleBoundary;
    verify(report.status === 'INFEASIBLE' && report.stats.feasibleCount === 0 &&
      b.bestWithinArea.gapToSunTargetMinutes === 58 && b.bestMeetingSun.area === 700 && b.bestMeetingSun.gapToMinArea === 60);
    const result = await check('ai/negotiate-infeasible', bound);
    const { snapshotId: id, sceneVersion, ...reply } = result;
    verify(id === bound.snapshotId && sceneVersion === 0);
    validateNegotiation(reply, b, negotiationFacts(b, constraints));
    verify(reply.relaxationOptions.length === 2);
    Object.assign(records.at(-1), { constraints, status: report.status,
      facts: { feasibleCount: report.stats.feasibleCount, ...negotiationFacts(b, constraints) }, response: result });
  }
}

try {
  const health = await check('health');
  verify(health.mode === 'studio-m2' && health.aiConfigured);
  await parse('以基线 A 为起点，北楼 N1 首层三窗至少240分钟，楼面至少680㎡，锁定南侧，只允许北退，面积优先。', false);
  if (task === '--business') {
    await parse('保留日照并离地铁更近，可以预测房价吗？', true);
    // The fixtures are independently specified, not auto-applied model drafts.
    await decision(680);
    await decision(760);
  }
  if (evidence) {
    verify(/^deepseek-[a-z0-9.-]+$/i.test(health.modelConfigured) && records.length === 5);
    const json = JSON.stringify({ checkedAtUtc: new Date().toISOString(), model: health.modelConfigured,
      scenePreset: 1, records }, null, 2);
    verify(!/authorization|bearer|api[_-]?key|sk-[\w-]{12,}|[a-z]:[\\/]|https?:|file:|\/(?:users|home)\/|[\w.-]+@[\w.-]+/i.test(json));
    await mkdir('tmp/m2d', { recursive: true });
    await writeFile(`tmp/m2d/business-${stamp}.json`, json + '\n', { flag: 'wx' });
    console.log('已生成脱敏业务记录', stamp);
  }
} catch {
  console.error('核验未通过，请检查本机服务与各链状态码。');
  process.exitCode = 1;
}
