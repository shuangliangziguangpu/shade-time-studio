import { prepareAnalysis, windows, windowWidthPoints } from './index.js';
import { minuteOfDay } from './scene.js';

// Store half-open clock ranges, never the full array of blockers in the report.
function appendMinute(ranges, minute) {
  const last = ranges.at(-1);
  if (last?.[1] === minute) last[1]++;
  else ranges.push([minute, minute + 1]);
}

function measure(readings, offset, start, evidence) {
  const left = readings[offset], center = readings[offset + 1], right = readings[offset + 2];
  if (left.minutes === null || center.minutes === null || right.minutes === null) return null;
  const directRanges = [], divergenceRanges = [];
  let edge3 = 0;
  for (let i = 0; i < center.blockers.length; i++) {
    if (center.blockers[i] !== null) continue;
    if (left.blockers[i] === null && right.blockers[i] === null) {
      edge3++;
      if (evidence) appendMinute(directRanges, start + i);
    } else if (evidence) appendMinute(divergenceRanges, start + i);
  }
  let divergenceMinute = null;
  if (divergenceRanges.length) {
    const [a, b] = divergenceRanges.reduce((p, q) => q[1] - q[0] > p[1] - p[0] ? q : p);
    const minute = Math.floor((a + b) / 2), i = minute - start;
    divergenceMinute = { minute, midpoint: minute + 0.5, leftBlocker: left.blockers[i],
      centerBlocker: center.blockers[i], rightBlocker: right.blockers[i] };
  }
  return { center: center.minutes, edge3, directRanges, divergenceRanges, divergenceMinute };
}

function summarize(rows) {
  let edgePass = 0, centerOnlyRisk = 0, worstEdgeWindow = null;
  for (const row of rows) {
    if (row.measurement !== 'VALID') continue;
    if (row.margin3 >= 0) edgePass++;
    if (row.status === 'CENTER_ONLY_RISK') centerOnlyRisk++;
    if (!worstEdgeWindow || row.margin3 < worstEdgeWindow.margin3) worstEdgeWindow = row;
  }
  // An unmeasurable protected window still prevents an all-window recommendation.
  return { total: rows.length, edgePass, centerOnlyRisk, worstEdgeWindow };
}

export function auditWindowWidth(scene, candidateBuilding, options = {}) {
  const { protectedWindowIds = [], minDirectMinutes = scene.threshold, maxLossMinutes = null } =
    options.constraints ?? options;
  const ids = new Set(protectedWindowIds), start = minuteOfDay(scene.start);
  const points = [], offsets = new Map();
  const rows = windows(scene).map(win => {
    const triple = win.excluded ? null : windowWidthPoints(scene, win, points.length);
    if (triple) {
      offsets.set(win.id, points.length);
      points.push(...triple);
    }
    const measurement = win.excluded ? 'EXCLUDED' : triple ? 'VALID' : 'OUT_OF_FACADE';
    return { windowId: win.id, buildingId: win.buildingId, floor: win.floor, column: Number(win.id.split('-W')[1]),
      protected: !win.excluded && (!ids.size || ids.has(win.id)), measurement, status: measurement,
      beforeCenter: null, before3: null, center: null, edge3: null, goalCenter: null, goal3: null, margin3: null,
      directRanges: [], divergenceRanges: [], divergenceMinute: null };
  });
  const run = prepareAnalysis(scene, points, 1);
  const before = run(null), after = candidateBuilding ? run(candidateBuilding) : before;
  const goal = minutes => Math.max(minDirectMinutes, maxLossMinutes === null ? 0 : minutes - maxLossMinutes);
  for (const row of rows) {
    if (row.measurement !== 'VALID') continue;
    const offset = offsets.get(row.windowId);
    const prior = measure(before, offset, start, false), current = measure(after, offset, start, true);
    if (!prior || !current) {
      row.measurement = row.status = 'INVALID';
      continue;
    }
    Object.assign(row, current, { beforeCenter: prior.center, before3: prior.edge3 });
    row.goalCenter = row.protected ? goal(row.beforeCenter) : scene.threshold;
    row.goal3 = row.protected ? goal(row.before3) : scene.threshold;
    row.margin3 = row.edge3 - row.goal3;
    // Separate loss baselines can also make only the center fall short.
    row.status = row.center >= row.goalCenter
      ? row.margin3 < 0 ? 'CENTER_ONLY_RISK' : 'OK'
      : row.margin3 < 0 ? 'BOTH_SHORT' : 'CENTER_SHORT';
  }
  const facades = scene.neighbors.map(({ id, face, fromFloor, toFloor }) => {
    const floors = [];
    for (let floor = toFloor; floor >= fromFloor; floor--) {
      floors.push({ floor, windows: rows.filter(w => w.buildingId === id && w.floor === floor) });
    }
    return { buildingId: id, face, floors };
  });
  return { windows: rows, facades, protectedSummary: summarize(rows.filter(w => w.protected)),
    unprotectedSummary: summarize(rows.filter(w => !w.protected && w.measurement !== 'EXCLUDED')) };
}

export function recommendWidthSafe(scene, constraints, report) {
  const pool = [...(report.sunPool ?? [])].sort((a, b) => b.area - a.area).slice(0, 5);
  const baseCandidate = report.candidates?.[0] ?? report.infeasibleBoundary?.bestMeetingSun ?? pool[0];
  let searchedCount = 0, baseAudit;
  for (const recommended of pool) {
    const recommendedAudit = auditWindowWidth(scene, recommended.building, { constraints });
    searchedCount++;
    if (recommended.candidateId === baseCandidate.candidateId) baseAudit = recommendedAudit;
    const { total, edgePass } = recommendedAudit.protectedSummary;
    if (!total || edgePass !== total) continue;
    baseAudit ??= auditWindowWidth(scene, baseCandidate.building, { constraints });
    // Compare the same window even when the limiting window changes.
    const old = baseAudit.protectedSummary.worstEdgeWindow;
    const next = recommendedAudit.windows.find(w => w.windowId === old.windowId);
    const gainedMinutesList = [];
    for (const [from, to] of next.directRanges) {
      for (let m = from; m < to; m++) {
        if (!old.directRanges.some(([a, b]) => a <= m && m < b)) gainedMinutesList.push(m);
      }
    }
    return { found: true, searchedCount, baseCandidate, recommended, baseAudit, recommendedAudit,
      meetsCurrentMinArea: recommended.area >= constraints.minArea,
      extraAreaCost: +(baseCandidate.area - recommended.area).toFixed(8),
      windowId: old.windowId, edgeGainMinutes: next.edge3 - old.edge3,
      gainedMinutesList, firstImprovedMinute: gainedMinutesList[0] ?? null };
  }
  return { found: false, searchedCount, note: '已复核候选中未找到全部满足三点参考目标的方案' };
}
