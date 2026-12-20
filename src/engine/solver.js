import { area, clearance, footprint, minuteOfDay, partBoxes, validate, windows } from './scene.js';
import { prepareAnalysis, trace } from './index.js';
import { diffBoxes } from './diff.js';
import { computeParetoFrontier } from './pareto.js';

export const actions = ['north_setback', 'side_setback', 'shift_ew', 'shift_s', 'lower_floors'];
const keys = ['basePlan', 'protectedWindowIds', 'minDirectMinutes', 'maxLossMinutes', 'minArea',
  'lockedEdges', 'allowedActions', 'maxFloorCut', 'preference'];

function check(ok, message) {
  if (!ok) throw new RangeError(message);
}

export function normalizeConstraints(scene, input) {
  validate(scene);
  check(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).every(k => keys.includes(k)), '约束包含未知字段或类型错误');
  const c = { basePlan: 'a', preference: 'preserve_area', ...input };
  check(['a', 'b'].includes(c.basePlan) && scene[c.basePlan], '请选择已放置的起点方案');
  const ids = windows(scene).filter(w => !w.excluded).map(w => w.id);
  check(ids.length, '请至少保留一个未排除的窗位');
  for (const [key, choices] of [['protectedWindowIds', ids], ['lockedEdges', ['N', 'E', 'W', 'S']], ['allowedActions', actions]]) {
    const list = c[key];
    check(Array.isArray(list) && new Set(list).size === list.length &&
      [...list].every(v => choices.includes(v)), `${key} 存在无效或重复项`);
    c[key] = [...list].sort();
  }
  check(c.allowedActions.length, '请至少允许一种退让操作');
  const integer = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
  check(integer(c.minDirectMinutes, 1440), '直射下限须为 0–1440 整数');
  check(c.maxLossMinutes === null || integer(c.maxLossMinutes, 1440), '净损失上限须为空或 0–1440 整数');
  check(Number.isFinite(c.minArea) && c.minArea >= 0, '最低面积须为非负数');
  check(integer(c.maxFloorCut, 4), '最多可减 0–4 层');
  check(['preserve_area', 'maximize_margin', 'minimal_change'].includes(c.preference), '排序偏好无效');
  return c;
}

function canonical(key, value) {
  // A legacy scene with no timeMode has the same clock and fingerprint.
  if (key === 'timeMode' && value === 'beijing') return undefined;
  if (key === 'excluded') return [...value].sort();
  if (key === 'neighbors') return [...value].sort((a, b) => a.id < b.id ? -1 : 1);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]));
}

export async function snapshotId(scene, constraints) {
  const text = JSON.stringify({ scene, constraints: normalizeConstraints(scene, constraints) }, canonical);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash, 0, 8), n => n.toString(16).padStart(2, '0')).join('');
}

// Existing segment boundaries are intentional. A 3+1 baseline may not silently
// retreat its base. A single block, or a taller top with a free slot, can split.
function* setbacks(base, side) {
  const top = base.segments.at(-1), box = partBoxes(base).at(-1);
  const length = side ? box.maxX - box.minX : box.maxZ - box.minZ;
  for (let d = 1; d <= length - 4 + 1; d++) {
    for (const floors of [1, 2]) {
      if (floors > top.floors || (floors === top.floors && base.segments.length === 1) ||
        (floors < top.floors && base.segments.length === 3)) continue;
      for (const edge of side ? ['w', 'e'] : ['n']) {
        const building = structuredClone(base), parts = building.segments;
        if (floors < top.floors) {
          parts.at(-1).floors -= floors;
          parts.push({ floors, n: 0, s: 0, e: 0, w: 0 });
        }
        const direction = { n: '北', w: '西', e: '东' }[edge];
        function at(distance) {
          const next = structuredClone(building);
          next.segments.at(-1)[edge] += distance;
          return { building: next, title: `顶${floors === 1 ? '段' : '部 2 层'}${direction}退 ${distance} m` };
        }
        yield { ...at(d), series: edge + floors, d, at };
      }
    }
  }
}

function* shifts(scene, base, south) {
  const { width, depth } = scene.site;
  const limit = south ? (depth - base.depth) / 2 - base.z : (width - base.width) / 2 + Math.abs(base.x);
  const step = south ? 1 : 2;
  for (let d = step; d <= limit + step; d += step) {
    for (const sign of south ? [1] : [-1, 1]) {
      function at(distance) {
        const building = structuredClone(base);
        building[south ? 'z' : 'x'] += sign * distance;
        return { building, title: `整栋${south ? '南' : sign < 0 ? '西' : '东'}移 ${distance} m` };
      }
      yield south ? { ...at(d), series: 'south', d, at } : at(d);
    }
  }
}

function* combinations(base) {
  for (const { building, title } of setbacks(base, false)) {
    for (const dx of [-2, 2]) yield { building: { ...building, x: building.x + dx }, title: `${dx < 0 ? '西' : '东'}移 2 m + ${title}` };
  }
}

function* lowering(base, maxCut) {
  const floors = partBoxes(base).at(-1).maxY / 3;
  const building = structuredClone(base);
  for (let cut = 1; cut <= Math.min(maxCut, floors - 1); cut++) {
    if (--building.segments.at(-1).floors === 0) building.segments.pop();
    yield { building: structuredClone(building), title: `整栋降至 ${floors - cut} 层`, lowering: true };
  }
}

function geometryKey(building) {
  return JSON.stringify(partBoxes(building).flatMap(p =>
    Array(p.floors).fill([p.minX, p.maxX, p.minZ, p.maxZ])));
}

export function enumerate(scene, constraints, evaluate) {
  const c = normalizeConstraints(scene, constraints), base = scene[c.basePlan];
  const enabled = name => c.allowedActions.includes(name);
  const streams = [
    enabled('lower_floors') && lowering(base, c.maxFloorCut),
    enabled('north_setback') && setbacks(base, false),
    enabled('shift_ew') && shifts(scene, base, false),
    enabled('shift_s') && shifts(scene, base, true),
    enabled('side_setback') && setbacks(base, true),
    enabled('north_setback') && enabled('shift_ew') && combinations(base),
  ].filter(Boolean);
  const seen = new Set(), legal = [], original = footprint(base);
  const previous = new Map();
  const gaps = scene.neighbors.map(n => Math.max(6, clearance(base, n) / 2));
  const rejectedReasons = { outOfSite: 0, clearance: 0, minSegment: 0, lockedEdge: 0 };
  function consider(option) {
    const b = option.building, key = geometryKey(b);
    if (seen.has(key)) return;
    seen.add(key);
    try {
      validate({ ...scene, b });
    } catch (e) {
      if (/红线/.test(e.message)) rejectedReasons.outOfSite++;
      else if (/间距/.test(e.message)) rejectedReasons.clearance++;
      else if (/退台超限/.test(e.message)) rejectedReasons.minSegment++;
      else throw e;
      return;
    }
    if ((b.x !== base.x || b.z !== base.z) && scene.neighbors.some((n, i) => clearance(b, n) < gaps[i] - 1e-8)) {
      rejectedReasons.clearance++;
      return;
    }
    const box = footprint(b);
    const moves = { N: original.minZ - box.minZ, S: box.maxZ - original.maxZ,
      W: original.minX - box.minX, E: box.maxX - original.maxX };
    if (c.lockedEdges.some(k => moves[k] > 1e-8)) {
      rejectedReasons.lockedEdge++;
      return;
    }
    const item = { ...option, candidateId: `CAND_${String(legal.length).padStart(2, '0')}` };
    const result = evaluate ? evaluate(item, legal.length) : item;
    legal.push(result);
    return result;
  }
  consider({ building: structuredClone(base), title: `起点方案 ${c.basePlan.toUpperCase()}` });
  // Keep each side and split height separate. A sunlight flip also matters
  // when neither integer endpoint meets both the area and sunlight targets.
  function sample({ series, d, at, ...option }) {
    const right = consider(option);
    if (!evaluate || !series) return;
    const left = d === 1 ? legal[0] : previous.get(series);
    previous.set(series, right);
    if (!left) return;
    const meetsSun = o => o.minSafetyMargin >= 0;
    const feasible = o => meetsSun(o) && o.area >= c.minArea;
    if (right && meetsSun(left) === meetsSun(right) && feasible(left) === feasible(right)) return;
    // A rejected upper endpoint may straddle a fractional site or segment limit.
    for (let i = 1; i < 10 && legal.length < 96; i++) {
      if (!consider(at((d * 10 - 10 + i) / 10)) && !right) break;
    }
  }
  // Round-robin prevents a long axis from crowding out a whole action family.
  while (streams.length && legal.length < 96) {
    for (const stream of [...streams]) {
      const { done, value } = stream.next();
      if (done) streams.splice(streams.indexOf(stream), 1);
      else sample(value);
      if (legal.length === 96) break;
    }
  }
  return { legal, stats: { examinedCount: seen.size, legalCount: legal.length, rejectedReasons,
    capped: streams.length > 0 } };
}

function compare(preference) {
  return (a, b) => {
    const area = b.area - a.area, margin = b.minSafetyMargin - a.minSafetyMargin;
    const change = a.changedVolume - b.changedVolume;
    const order = preference === 'minimal_change' ? change || area || margin
      : preference === 'maximize_margin' ? margin || area || change : area || margin || change;
    return order || (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0);
  };
}

function score(option, readings, points, before, baseline, base, c) {
  const rows = points.map(({ id: windowId }) => {
    const minutes = readings[windowId].minutes, beforeMinutes = before[windowId].minutes;
    const baselineMinutes = baseline[windowId].minutes;
    const goal = Math.max(c.minDirectMinutes, c.maxLossMinutes === null ? 0 : beforeMinutes - c.maxLossMinutes);
    return { windowId, minutes, beforeMinutes, baselineMinutes, deltaVsBaseline: minutes - baselineMinutes,
      marginMinutes: minutes - goal };
  });
  const worstWindow = rows.reduce((a, b) => a.marginMinutes <= b.marginMinutes ? a : b);
  const { removed, added } = diffBoxes(base, option.building);
  const volume = removed.concat(added).reduce((v, p) =>
    v + (p.maxX - p.minX) * (p.maxY - p.minY) * (p.maxZ - p.minZ), 0);
  const total = area(option.building), original = area(base);
  return { ...option, actionsSummary: option.title, area: total, areaDelta: +(total - original).toFixed(8),
    areaRetentionPct: +(100 * total / original).toFixed(2), changedVolume: +volume.toFixed(8),
    worstWindow, minDirectMinutes: Math.min(...rows.map(w => w.minutes)),
    minSafetyMargin: worstWindow.marginMinutes, windows: rows,
    zeroMarginWindows: rows.filter(w => w.marginMinutes >= 0 && w.marginMinutes <= 10) };
}

// Measured contiguous intervals are half-open. The slider uses whole minutes,
// so re-trace its exact clock before advertising a midpoint run as clickable.
function obstructions(blockers, start, directRanges) {
  const totals = new Map();
  for (let i = 0, j; i < blockers.length; i = j) {
    const id = blockers[i];
    for (j = i + 1; j < blockers.length && blockers[j] === id; j++);
    if (id === null) directRanges?.push([start + i, start + j]);
    if (!id || !/^(P_|N\d)/.test(id)) continue;
    const entry = totals.get(id) ?? { id, count: 0, longest: 0 };
    entry.count += j - i;
    if (entry.longest < j - i) {
      entry.longest = j - i;
      entry.range = [start + i, start + j];
    }
    totals.set(id, entry);
  }
  return [...totals.values()].sort((a, b) => b.count - a.count);
}

function evidence(scene, win, mode, runs, reasonTag) {
  const anchors = [];
  for (const { id, range: [from, to] } of runs) {
    const minute = Math.floor((from + to) / 2);
    const ray = trace(scene, mode, win, minute);
    if (!ray.hit || ray.blockerId !== id) continue;
    const roof = partBoxes(scene[mode]).find(p => p.id === id)?.maxY ??
      scene.neighbors.find(n => n.id === id).floors * 3;
    anchors.push({ windowId: win.id, minute, blockerPartId: id, mode, edgeHeight: ray.hit.y,
      roofHeight: roof, reasonTag });
  }
  return anchors;
}

export async function solve(scene, constraints, sceneVersion = 0) {
  const started = performance.now();
  check(Number.isSafeInteger(sceneVersion) && sceneVersion >= 0, '场景版本无效');
  const c = normalizeConstraints(scene, constraints), base = scene[c.basePlan];
  const fingerprint = snapshotId(scene, c);
  const points = windows(scene).filter(w => !w.excluded &&
    (!c.protectedWindowIds.length || c.protectedWindowIds.includes(w.id))).sort((a, b) => a.id < b.id ? -1 : 1);
  const run = prepareAnalysis(scene, points), before = run(null), baseline = run(base);
  const { legal: options, stats } = enumerate(scene, c, (o, i) =>
    score(o, i ? run(o.building) : baseline, points, before, baseline, base, c));
  const withinArea = options.filter(o => o.area >= c.minArea);
  const meetingSun = options.filter(o => o.minSafetyMargin >= 0).sort(compare('preserve_area'));
  const feasible = meetingSun.filter(o => o.area >= c.minArea).sort(compare(c.preference));
  const lowering = meetingSun.find(o => o.lowering);
  stats.feasibleCount = feasible.length;
  const status = feasible.includes(options[0]) ? 'ALREADY_SATISFIED' : feasible.length ? 'FEASIBLE' : 'INFEASIBLE';
  const start = minuteOfDay(scene.start);
  const detailed = new Set();
  function details(o) {
    if (!o) return null;
    if (detailed.has(o)) return o;
    detailed.add(o);
    const readings = o === options[0] ? baseline : run(o.building);
    const preview = { ...scene, b: o.building };
    o.savedAreaVsLowering = lowering ? +(o.area - lowering.area).toFixed(8) : null;
    o.evidenceAnchors = [];
    for (const [i, row] of o.windows.entries()) {
      if (row === o.worstWindow) row.directRanges = [];
      const runs = obstructions(readings[row.windowId].blockers, start, row.directRanges);
      row.primaryBlockerId = runs[0]?.id ?? null;
      row.blockedRange = runs[0]?.range ?? null;
      if (row !== o.worstWindow && !o.zeroMarginWindows.includes(row)) continue;
      const reason = row === o.worstWindow ? 'WORST' : 'NEAR_LIMIT';
      o.evidenceAnchors.push(...evidence(preview, points[i], 'b', runs, reason));
      if (c.basePlan === 'a' && row.deltaVsBaseline !== 0) {
        const prior = obstructions(baseline[row.windowId].blockers, start);
        o.evidenceAnchors.push(...evidence(preview, points[i], 'a', prior, 'BASELINE'));
      }
    }
    return o;
  }
  const top = status === 'ALREADY_SATISFIED' ? [options[0]] : feasible.slice(0, 5);
  const report = { sceneVersion, status, stats, baselineSummary: details(options[0]),
    candidates: top.map(details), loweringComparison: details(lowering) };
  if (!feasible.length) {
    const keep = details(withinArea.sort((a, b) => b.minDirectMinutes - a.minDirectMinutes ||
      compare('maximize_margin')(a, b))[0]);
    const sun = details(meetingSun[0]);
    const bottleneckWindows = [];
    for (const [i, w] of (keep ?? options[0]).windows.entries()) {
      if (w.marginMinutes >= 0) continue;
      const best = options.reduce((a, b) => a.windows[i].minutes >= b.windows[i].minutes ? a : b);
      const row = details(best).windows[i];
      bottleneckWindows.push({ windowId: w.windowId, bestPossibleMinutes: row.minutes,
        primaryBlockerId: row.primaryBlockerId, blockedRange: row.blockedRange, candidateId: best.candidateId });
    }
    report.infeasibleBoundary = {
      bestWithinArea: keep && { ...keep, gapToSunTargetMinutes: -keep.minSafetyMargin },
      bestMeetingSun: sun && { ...sun, gapToMinArea: +(c.minArea - sun.area).toFixed(8) },
      sunTargetPhysicallyUnreachable: !sun, bottleneckWindows,
    };
  }
  report.sunPool = meetingSun.slice(0, 5).map(o => ({
    candidateId: o.candidateId, title: o.title, area: o.area, minDirectMinutes: o.minDirectMinutes,
    minSafetyMargin: o.minSafetyMargin, building: o.building, worstWindow: o.worstWindow,
  }));
  Object.defineProperty(report, 'pareto', {
    value: computeParetoFrontier(options, c, stats.capped), enumerable: true,
  });
  report.snapshotId = await fingerprint;
  stats.elapsedMs = +(performance.now() - started).toFixed(2);
  return report;
}
