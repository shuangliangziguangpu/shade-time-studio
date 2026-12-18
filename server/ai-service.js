import { validate, windows } from '../src/engine/index.js';
import { solve, snapshotId } from '../src/engine/solver.js';
import { materializeIntent, intentDigest } from '../src/scene-draft.js';
import { cities, solarTerms, templateNames } from '../src/templates.js';
import { AiError, fields, prompts, validateDraft, validateComparison, validateNegotiation,
  comparisonFacts, negotiationFacts, comparisonSummary, negotiationSummary, validatePrepareIntent } from './ai-protocol.js';

function input(data, keys) {
  if (!fields(data, [...keys, 'sceneVersion'], keys)) throw new RangeError('请求字段无效');
  validate(data.scene);
  const version = data.sceneVersion === undefined ? 0 : data.sceneVersion;
  if (!Number.isSafeInteger(version) || version < 0) throw new RangeError('场景版本无效');
  return version;
}

export function createAiService(client) {
  function requireAI() {
    if (!client.configured) throw new AiError('AI_UNAVAILABLE', 503);
  }
  function health() {
    return { ok: true, mode: 'studio-m2', aiConfigured: client.configured, modelConfigured: client.model };
  }
  async function run(data) {
    const version = input(data, ['scene', 'constraints']);
    return solve(data.scene, data.constraints, version);
  }
  async function prepare(data, signal) {
    requireAI();
    const sceneVersion = input(data, ['scene', 'text']);
    const { scene, text } = data;
    if (typeof text !== 'string' || !text.trim() || text.length > 800) throw new RangeError('诉求文本无效');
    const value = await client.complete(prompts.prepare, { text, templateNames, cities: Object.keys(cities),
      solarTerms: Object.keys(solarTerms), hasProject: Boolean(scene.b), buildingIds: scene.neighbors.map(neighbor => neighbor.id) }, signal);
    const draft = validatePrepareIntent(value, scene, text);
    let materialized;
    try { materialized = materializeIntent(scene, draft.intent); }
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new AiError('AI_PROTOCOL_REJECTED', 502, error.message);
    }
    return { sceneVersion, intentDigest: await intentDigest({ scene, sceneVersion, text }, draft), draft, materialized };
  }
  async function parse(data, signal) {
    requireAI();
    const sceneVersion = input(data, ['scene', 'text']);
    const { scene, text } = data;
    if (typeof text !== 'string' || !text.trim() || text.length > 800) throw new RangeError('诉求文本无效');
    const windowIds = windows(scene).filter(w => !w.excluded).map(w => w.id);
    if (!windowIds.length || !(scene.a || scene.b)) throw new RangeError('请先设置楼体与窗位');
    const defaults = { basePlan: scene.a ? 'a' : 'b', protectedWindowIds: [], minDirectMinutes: scene.threshold,
      maxLossMinutes: null, minArea: 0, lockedEdges: [], allowedActions: ['north_setback', 'shift_ew'],
      maxFloorCut: 2, preference: 'preserve_area' };
    const value = await client.complete(prompts.parse, { text, windowIds, defaults, date: scene.date }, signal);
    const draft = validateDraft(value, scene, text, defaults);
    return { ...draft, sceneVersion, snapshotId: await snapshotId(scene, draft.constraints) };
  }
  async function recompute(data, comparison) {
    requireAI();
    const keys = ['scene', 'constraints', 'snapshotId'];
    if (comparison) keys.push('selectedCandidateId');
    const version = input(data, keys);
    const report = await solve(data.scene, data.constraints, version);
    if (report.snapshotId !== data.snapshotId) throw new AiError('SNAPSHOT_MISMATCH', 409);
    if (comparison === (report.status === 'INFEASIBLE') || (!comparison && report.stats.feasibleCount !== 0))
      throw new AiError('STATUS_MISMATCH', 409);
    return report;
  }
  async function explain(data, signal) {
    const report = await recompute(data, true);
    const item = report.candidates.find(o => o.candidateId === data.selectedCandidateId);
    if (!item) throw new AiError('CANDIDATE_MISMATCH', 409);
    const binding = { snapshotId: report.snapshotId, sceneVersion: report.sceneVersion };
    const facts = comparisonFacts(item, data.constraints);
    const value = await client.complete(prompts.explain, { ...binding, preference: data.constraints.preference, ...facts }, signal);
    return { ...binding, ...validateComparison(value, item, facts), summary: comparisonSummary(item) };
  }
  async function negotiate(data, signal) {
    const report = await recompute(data, false);
    const binding = { snapshotId: report.snapshotId, sceneVersion: report.sceneVersion };
    const boundary = report.infeasibleBoundary;
    const facts = negotiationFacts(boundary, data.constraints);
    const value = await client.complete(prompts.negotiate, { ...binding, preference: data.constraints.preference, ...facts }, signal);
    return { ...binding, ...validateNegotiation(value, boundary, facts), summary: negotiationSummary(boundary) };
  }
  return { health, run, parse, explain, negotiate, prepare };
}
