// Manual, opt-in only. The local server owns configuration; never log bodies.
import { preset } from '../src/engine/index.js';

const task = process.argv[2];
if (process.env.NODE_TEST_CONTEXT || !['--connect', '--business'].includes(task)) {
  console.error('仅供本机手动核验：node scripts/check-ai-business.js --connect 或 --business（会请求模型）');
  process.exit(2);
}
const origin = `http://127.0.0.1:${Number(process.env.PORT || 43151)}/api/`;
async function check(route, body, expected = 200) {
  const response = await fetch(origin + route, { redirect: 'error', ...(body && { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const result = await response.json();
  console.log(route, response.status, result.status ?? result.error ?? 'OK', result.snapshotId ?? '');
  if (response.status !== expected) throw Error('CHECK_FAILED');
  return result;
}

try {
  const health = await check('health');
  if (!health.aiConfigured) throw Error('AI_UNAVAILABLE');
  const scene = preset();
  const draft = await check('ai/parse-constraints', { scene, text: '北楼首层三窗至少240分钟，楼面至少680㎡，只允许北退。' });
  if (draft.needsClarification || draft.constraints.minDirectMinutes !== 240 || draft.constraints.minArea !== 680)
    throw Error('DRAFT_MISMATCH');
  if (task === '--business') {
    const ambiguous = await check('ai/parse-constraints', { scene, text: '保留日照并离地铁更近，可以预测房价吗？' });
    if (!ambiguous.needsClarification) throw Error('CLARIFICATION_MISSING');
    for (const minArea of [680, 760]) {
      const data = { scene, constraints: { basePlan: 'a', protectedWindowIds: [], minDirectMinutes: 240, minArea,
        maxLossMinutes: null, lockedEdges: ['S'], allowedActions: ['north_setback'], maxFloorCut: 0, preference: 'preserve_area' } };
      const report = await check('solver/run', data);
      const bound = { ...data, snapshotId: report.snapshotId };
      if (minArea === 680) {
        await check('ai/explain-comparison', { ...bound, selectedCandidateId: report.candidates[0].candidateId });
        await check('ai/explain-comparison', { ...bound, selectedCandidateId: 'CAND_99' }, 409);
      } else await check('ai/negotiate-infeasible', bound);
    }
  }
} catch {
  console.error('核验未通过，请检查本机服务与各链状态码。');
  process.exitCode = 1;
}
