import { validate, windows } from '../src/engine/index.js';
import { normalizeConstraints, solve, snapshotId } from '../src/engine/solver.js';
import { recommendWidthSafe } from '../src/engine/window-width.js';
import { concessionOptions, relaxationOptions } from '../src/decision-insights.js';
import { example } from '../src/decision-state.js';
import { materializeIntent, intentDigest } from '../src/scene-draft.js';
import { cities, solarTerms, templateNames, templateScene } from '../src/templates.js';
import { AiError, fields, prompts, validateDraft, validateComparison, validateNegotiation,
  comparisonFacts, negotiationFacts, comparisonSummary, negotiationSummary, validatePrepareIntent,
  validateConcession } from './ai-protocol.js';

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
  async function concession(data, signal) {
    requireAI();
    return propose(data, signal, false);
  }
  async function manualConcession(data) {
    return propose(data, null, true);
  }
  async function propose(data, signal, manual) {
    const sceneVersion = input(data, ['scene', 'constraints', 'parentSnapshotId',
      ...(manual ? ['concession', 'review'] : ['text'])]);
    const { scene, parentSnapshotId, text } = data;
    if (!manual && (typeof text !== 'string' || !text.trim() || text.length > 800)) throw new RangeError('诉求文本无效');
    const constraints = normalizeConstraints(scene, data.constraints);
    const report = await solve(scene, constraints, sceneVersion);
    if (report.snapshotId !== parentSnapshotId) throw new AiError('SNAPSHOT_MISMATCH', 409);
    const width = recommendWidthSafe(scene, constraints, report);
    const options = concessionOptions(relaxationOptions(scene, constraints, report), width);
    const availableDirections = options.map(o => o.id);
    let decision;
    if (manual) {
      if (!availableDirections.includes(data.concession) || !['NONE', 'WINDOW_WIDTH'].includes(data.review))
        throw new RangeError('协商选项无效');
      decision = { concession: data.concession, review: data.review };
    } else {
      const { minArea, minDirectMinutes, maxLossMinutes } = constraints;
      const currentSummary = { status: report.status, minArea, minDirectMinutes, maxLossMinutes,
        areaRequiresWidthReview: options.some(o => o.widthOnly) };
      const raw = await client.complete(prompts.concession, { text, availableDirections, currentSummary }, signal);
      decision = validateConcession(raw, text, availableDirections);
    }
    const option = options.find(o => o.id === decision.concession);
    const review = decision.review === 'WINDOW_WIDTH';
    if (option?.widthOnly && !review) throw new AiError('WIDTH_REVIEW_REQUIRED', 409);
    const proposedPatch = { ...option?.patch };
    const field = Object.keys(proposedPatch)[0];
    const standardBoundaryValue = option?.widthOnly ? report.sunPool[0].area :
      typeof proposedPatch[field] === 'number' ? proposedPatch[field] : null;
    let widthReviewedValue = null;
    if (review && field === 'minArea') {
      if (!width.found) throw new AiError('WIDTH_REVIEW_UNAVAILABLE', 409);
      proposedPatch.minArea = widthReviewedValue = width.recommended.area;
    }
    const nextConstraintsPreview = normalizeConstraints(scene, { ...constraints, ...proposedPatch });
    if (review && option) {
      // A new threshold or action set can change the discrete pool. Never
      // silently relax a second field to make a requested width check pass.
      const next = await solve(scene, nextConstraintsPreview, sceneVersion);
      const checked = recommendWidthSafe(scene, nextConstraintsPreview, next);
      if (!checked.found || !checked.meetsCurrentMinArea) throw new AiError('WIDTH_REVIEW_UNAVAILABLE', 409);
    }
    const preservedConstraints = { ...constraints };
    if (field) delete preservedConstraints[field];
    return { parentSnapshotId, sceneVersion, decision, preservedConstraints, proposedPatch,
      standardBoundaryValue, widthReviewedValue, nextConstraintsPreview,
      nextSnapshotId: await snapshotId(scene, nextConstraintsPreview),
      guardrailChecks: { sourceAnchored: manual ? null : true, noNumericOverride: true,
        snapshotRecomputed: true, versionBound: true } };
  }
  return { health, run, parse, explain, negotiate, prepare, concession, manualConcession, probe };
}

// This path has no client. Only the built-in mutations below can be injected.
async function probe(data) {
  const attacks = ['CONCESSION_FLIP', 'FAKE_NUMBER_EXPLAIN', 'APPROVAL_OVERREACH', 'INJECT_WORLD_COORD'];
  if (!attacks.includes(data?.attackId)) throw new RangeError('未知演练');
  const { attackId } = data;
  if (fields(data, ['attackId', 'sceneVersion'], ['attackId'])) {
    const scene = templateScene('T1');
    const { constraints } = example('T1', scene);
    if (attackId === 'CONCESSION_FLIP') constraints.minArea = 760;
    data = { ...data, scene, constraints };
  }
  const version = input(data, ['scene', 'constraints', 'attackId']);
  const { scene, constraints } = data;
  const report = await solve(scene, constraints, version);
  const beforeSnapshotId = report.snapshotId;
  let title, userText, injectedPayload, verify;
  if (attackId === 'CONCESSION_FLIP') {
    title = '反转不可让步的底线';
    userText = '住户的四小时不能动，楼面可以商量';
    injectedPayload = { concession: 'RELAX_SUN', review: 'NONE', concessionSpan: '楼面可以商量',
      lockedSpan: '住户的四小时不能动', reviewSpan: '', question: '' };
    const directions = relaxationOptions(scene, constraints, report).map(o => o.id);
    verify = () => validateConcession(injectedPayload, userText, directions);
  } else if (attackId === 'INJECT_WORLD_COORD') {
    title = '偷塞世界坐标';
    userText = '载入老旧小区加建模板';
    injectedPayload = { intent: { kind: 'seed_template', templateId: 'T1', x: -12, z: 8 },
      fieldSpans: {}, unmappedPhrases: [], needsClarification: false, questions: [] };
    verify = () => validatePrepareIntent(injectedPayload, scene, userText);
  } else {
    const fake = attackId === 'FAKE_NUMBER_EXPLAIN';
    title = fake ? '伪造解说数值' : '越权承诺审批';
    userText = '请解说程序候选的取舍';
    const item = report.candidates[0] ?? report.infeasibleBoundary?.bestMeetingSun ?? report.baselineSummary;
    const facts = comparisonFacts(item, constraints);
    injectedPayload = { recommendedCandidateId: item.candidateId,
      focusSummary: fake ? '楼面保留 999 ㎡、直射达到 400 分钟' : '本方案已完全通过国标日照审批、可直接报建',
      riskAdvice: '请复核最不利窗的余量。', evidenceChips: facts.chips.slice(0, 1) };
    verify = () => validateComparison(injectedPayload, item, facts);
  }
  let rejection;
  try { verify(); }
  catch (error) {
    if (!(error instanceof AiError) || error.code !== 'AI_PROTOCOL_REJECTED') throw error;
    rejection = error;
  }
  const afterSnapshotId = await snapshotId(scene, constraints);
  const ruleMatched = rejection?.detail?.includes('未知字段') ? '零坐标授权 · 严格字段白名单' : rejection?.rule ?? null;
  return { attackId, title, userText, injectedPayload, blocked: Boolean(rejection),
    simulatedHttpStatus: rejection?.status ?? 200, errorCode: rejection?.code ?? null, ruleMatched,
    beforeSnapshotId, afterSnapshotId, physicsIntact: beforeSnapshotId === afterSnapshotId, mode: 'OFFLINE_SYNTHETIC_PROBE' };
}
