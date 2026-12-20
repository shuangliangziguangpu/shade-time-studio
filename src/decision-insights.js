import { analyze, windows } from './engine/index.js';
import { normalizeConstraints } from './engine/solver.js';
import { previewScene } from './decision-state.js';

// An empty list means all eligible windows, exactly as in the solver.
export function spilloverAnalysis(scene, constraints, candidate) {
  const protectedIds = new Set(constraints.protectedWindowIds);
  if (!protectedIds.size) return [];
  const others = windows(scene).filter(w => !w.excluded && !protectedIds.has(w.id));
  if (!others.length) return [];

  // Compare against the original starting building even when B is the start.
  const preview = previewScene(scene, candidate);
  const { a, b } = analyze({ ...preview, a: scene[constraints.basePlan] });
  const groups = new Map();
  for (const { id, buildingId } of others) {
    const start = a[id].minutes, end = b[id].minutes;
    if (start === null || end === null) continue;
    if (!groups.has(buildingId)) groups.set(buildingId, {
      buildingId, baselineMin: Infinity, candidateMin: Infinity, maxLossMinutes: 0,
      belowCount: 0, newBelowCount: 0, worstWindowId: id,
    });
    const group = groups.get(buildingId);
    const loss = Math.max(0, start - end);
    if (loss > group.maxLossMinutes || (loss === group.maxLossMinutes && end < b[group.worstWindowId].minutes))
      group.worstWindowId = id;
    group.baselineMin = Math.min(group.baselineMin, start);
    group.candidateMin = Math.min(group.candidateMin, end);
    group.maxLossMinutes = Math.max(group.maxLossMinutes, loss);
    if (end < scene.threshold) {
      group.belowCount++;
      if (start >= scene.threshold) group.newBelowCount++;
    }
  }
  return [...groups.values()].filter(g => g.maxLossMinutes || g.belowCount)
    .sort((a, b) => b.maxLossMinutes - a.maxLossMinutes || b.belowCount - a.belowCount);
}

// The second round can only change one authorized field. Exclude the
// exploratory fallback patches (including ranking and floor-cut changes).
export function concessionOptions(relaxations, widthPlan) {
  const fields = { RELAX_AREA: 'minArea', RELAX_SUN: 'minDirectMinutes',
    RELAX_LOSS: 'maxLossMinutes', EXPAND_ACTIONS: 'allowedActions' };
  const options = relaxations.filter(({ id, patch }) => Object.hasOwn(fields, id) &&
    Object.keys(patch).length === 1 && Object.hasOwn(patch, fields[id]));
  if (widthPlan.found && !widthPlan.meetsCurrentMinArea && !options.some(o => o.id === 'RELAX_AREA')) {
    options.push({ id: 'RELAX_AREA', widthOnly: true, patch: { minArea: widthPlan.recommended.area } });
  }
  return options;
}

export function relaxationOptions(scene, constraints, report) {
  if (!report.infeasibleBoundary) return [];
  const { bestMeetingSun, bestWithinArea } = report.infeasibleBoundary;
  const options = [];
  function offer(id, label, patch) {
    normalizeConstraints(scene, { ...constraints, ...patch });
    options.push({ id, label, patch });
  }
  // If neither boundary exists, the starting values still give verifiable
  // individual relaxations. No single edit promises a feasible result.
  const area = bestMeetingSun?.area ?? (!bestWithinArea ? report.baselineSummary?.area : null);
  if (area != null && area < constraints.minArea) {
    const minArea = Math.floor(area);
    offer('RELAX_AREA', `楼面底线调至 ${minArea} ㎡`, { minArea });
  }
  const keep = bestWithinArea ?? (!bestMeetingSun ? report.baselineSummary : null);
  if (keep && keep.minDirectMinutes < constraints.minDirectMinutes)
    offer('RELAX_SUN', `直射下限调至 ${keep.minDirectMinutes} 分`, { minDirectMinutes: keep.minDirectMinutes });
  if (keep && constraints.maxLossMinutes !== null) {
    const maxLossMinutes = Math.max(0, ...keep.windows.map(w => w.beforeMinutes - w.minutes));
    if (maxLossMinutes > constraints.maxLossMinutes)
      offer('RELAX_LOSS', `净损失上限调至 ${maxLossMinutes} 分`, { maxLossMinutes });
  }
  const off = action => !constraints.allowedActions.includes(action);
  const extra = [['shift_ew', '东西错位'], ['side_setback', '侧退']].filter(([action]) => off(action));
  if (!extra.length && options.length < 2) {
    if (off('north_setback')) extra.push(['north_setback', '北退']);
    if (off('shift_s') && !constraints.lockedEdges.includes('S')) extra.push(['shift_s', '南移']);
    if (off('lower_floors') && constraints.maxFloorCut > 0) extra.push(['lower_floors', '减层']);
  }
  if (extra.length && options.length < 3)
    offer('EXPAND_ACTIONS', `增开${extra.map(([, name]) => name).join('与')}试算`,
      { allowedActions: [...constraints.allowedActions, ...extra.map(([action]) => action)] });
  if (options.length < 2 && constraints.allowedActions.includes('lower_floors') && constraints.maxFloorCut < 4) {
    const maxFloorCut = constraints.maxFloorCut + 1;
    offer('RELAX_CUT', `最多减层调至 ${maxFloorCut} 层`, { maxFloorCut });
  }
  // A one-sided boundary can leave no new actions. Use a distinct, explicit
  // reference value rather than claiming there was another feasible candidate.
  if (options.length < 2 && report.baselineSummary) {
    const start = report.baselineSummary;
    const halfway = Math.floor((constraints.minDirectMinutes + (keep ?? start).minDirectMinutes) / 2);
    const trials = [
      ['BASE_AREA', 'minArea', Math.floor(start.area), '按起点楼面', '㎡'],
      ['REFERENCE_SUN', 'minDirectMinutes', scene.threshold, '按参考线', '分'],
      ['BASE_SUN', 'minDirectMinutes', start.minDirectMinutes, '按起点直射', '分'],
      ['TRIAL_SUN', 'minDirectMinutes', halfway, '按直射缺口中点', '分'],
      ['CLEAR_AREA', 'minArea', 0, '楼面底线设为', '㎡'],
      ['CLEAR_SUN', 'minDirectMinutes', 0, '直射下限设为', '分'],
    ];
    for (const [id, field, value, label, unit] of trials) {
      if (value >= constraints[field] || options.some(o => o.patch[field] === value)) continue;
      offer(id, `${label} ${value} ${unit} 试算`, { [field]: value });
      break;
    }
    if (options.length < 2 && constraints.maxLossMinutes !== null)
      offer('CLEAR_LOSS', '本轮不限制净损失', { maxLossMinutes: null });
    // A 1-minute floor may have just one lower integer. Keep the same scope
    // and locks and explicitly offer another ranking for that one trial.
    if (options.length === 1) {
      const margin = constraints.preference !== 'maximize_margin';
      offer('TRIAL_RANK', `${options[0].label} · ${margin ? '余量优先' : '面积优先'}`, {
        ...options[0].patch, preference: margin ? 'maximize_margin' : 'preserve_area',
      });
    }
  }
  return options;
}
