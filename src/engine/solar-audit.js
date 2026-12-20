import { solarTerms } from '../templates.js';
import { analyze } from './index.js';
import { minuteOfDay } from './scene.js';
import { auditWindowWidth } from './window-width.js';

// The solver can split/retreat the top or lower it. A cut through the last
// segment, a translation, or any unknown action invalidates this proof.
function fixedBase(scene, c, candidate) {
  const base = scene[c.basePlan ?? 'a'], actions = c.allowedActions;
  if (!base || base.segments.length < 2 || !actions?.length ||
      !actions.every(a => ['north_setback', 'side_setback', 'lower_floors'].includes(a))) return null;
  if (actions.includes('lower_floors') && (!Number.isInteger(c.maxFloorCut) ||
      c.maxFloorCut < 0 || c.maxFloorCut > base.segments.at(-1).floors)) return null;
  const lower = structuredClone(base);
  lower.segments.pop();
  if (!candidate || ['x', 'z', 'width', 'depth'].some(k => candidate[k] !== lower[k]) ||
      lower.segments.some((p, i) => Object.keys(p).some(k => candidate.segments[i]?.[k] !== p[k]))) return null;
  return lower;
}

function blockedMidpoint(blockers, start) {
  let best = 0, minute = null;
  for (let i = 0, j; i < blockers.length; i = j) {
    for (j = i + 1; j < blockers.length && blockers[j] === blockers[i]; j++);
    if (blockers[i]?.startsWith('P_') && j - i > best) {
      best = j - i;
      minute = start + Math.floor((i + j) / 2) + 0.5;
    }
  }
  return minute;
}

function minimum(rows, key) {
  return rows.reduce((best, w) => w[key] != null && (!best || w[key] < best[key]) ? w : best, null);
}

function evaluateDay(scene, constraints, building, term, baseOnly = false) {
  const day = structuredClone({ ...scene, date: solarTerms[term], b: building });
  const results = analyze(day);
  const audit = auditWindowWidth(day, day.b, { constraints });
  const windows = audit.windows.filter(w => w.protected).map(w => {
    // Endpoints can be out of bounds while the center remains measurable.
    const center = results.b[w.windowId].minutes, before = results.before[w.windowId].minutes;
    const goalCenter = Math.max(constraints.minDirectMinutes,
      constraints.maxLossMinutes == null ? 0 : before - constraints.maxLossMinutes);
    const centerMargin = center - goalCenter, edgeMargin = w.margin3;
    return { windowId: w.windowId, center, goalCenter, centerMargin, before3: w.before3,
      edge3: w.edge3, goal3: w.goal3, edgeMargin, directRanges: w.directRanges,
      margin: Math.min(centerMargin, edgeMargin ?? Infinity) };
  });
  if (!windows.length) throw new RangeError('请至少保留一个保护窗位');
  const center = minimum(windows, 'center'), edge = minimum(windows, 'edge3');
  const worstCenter = minimum(windows, 'centerMargin'), worstEdge = minimum(windows, 'edgeMargin');
  const worst = minimum(windows, 'margin');
  const missing = windows.filter(w => w.edge3 === null).length;
  // When loss limits vary by window, the absolute minimum and the smallest
  // margin need not belong to the same window. Keep both readings explicit.
  const result = { term, date: day.date, windows, missing, worstWindowId: worst.windowId,
    minCenter: center.center, minCenterWindowId: center.windowId,
    minEdge3: missing ? null : edge.edge3, minEdgeWindowId: missing ? null : edge.windowId,
    centerMargin: worstCenter.centerMargin, worstCenter, edgeMargin: missing ? null : worstEdge.edgeMargin, worstEdge };
  if (!baseOnly) return result;
  const unreachableByTopOnly = worst.margin < 0;
  const metric = worst.centerMargin <= (worst.edgeMargin ?? Infinity)
    ? `中心最多 ${worst.center} 分，低于目标 ${worst.goalCenter} 分`
    : `三点同时直射最多 ${worst.edge3} 分，低于参考目标 ${worst.goal3} 分`;
  // Keeping the lower solids and all neighbors fixed, adding any top can
  // only remove direct minutes from each ray and from their intersection.
  return { ...result, unreachableByTopOnly, bottleneckWindowId: worst.windowId,
    baseCenterMax: worst.center, baseEdgeMax: worst.edge3, margin: worst.margin,
    evidenceMinute: blockedMidpoint(results.b[worst.windowId].blockers, minuteOfDay(day.start)),
    explanation: unreachableByTopOnly
      ? `${term}即使完全移除新增顶段，保留既有基座与原邻楼，${worst.windowId} ${metric}。单独退顶无法达到该目标。`
      : '已测上界未排除目标，具体方案仍需复核。' };
}

export function auditDualSolarTerms(scene, constraints, candidateBuilding) {
  const majorCold = evaluateDay(scene, constraints, candidateBuilding, '大寒');
  const winterSolstice = evaluateDay(scene, constraints, candidateBuilding, '冬至');
  const baseOnlyBuilding = fixedBase(scene, constraints, candidateBuilding);
  if (!baseOnlyBuilding) return { majorCold, winterSolstice, baseUpperBound: {
    applicable: false, reason: '当前动作允许移动或削减基座，不适用固定基座上界结论',
  } };
  const cold = evaluateDay(scene, constraints, baseOnlyBuilding, '大寒', true);
  const winter = evaluateDay(scene, constraints, baseOnlyBuilding, '冬至', true);
  const worst = winter.margin <= cold.margin ? winter : cold;
  return { majorCold, winterSolstice, baseUpperBound: {
    applicable: true, baseOnlyBuilding, majorCold: cold, winterSolstice: winter, term: worst.term,
    unreachableByTopOnly: worst.unreachableByTopOnly, bottleneckWindowId: worst.bottleneckWindowId,
    baseCenterMax: worst.baseCenterMax, baseEdgeMax: worst.baseEdgeMax, explanation: worst.explanation,
  } };
}
