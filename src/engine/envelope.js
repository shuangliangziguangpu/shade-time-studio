import { partBoxes, prepareAnalysis, solarOffsetMinutes, sunAt, validate, windows } from './index.js';
import { minuteOfDay } from './scene.js';

const EPS = 1e-4;
const clock = m => [Math.floor(m / 60), m % 60].map(v => String(v).padStart(2, '0')).join(':');

// The last strip is clipped to the red line, even for a fractional site.
function strips(length, step) {
  return Array.from({ length: Math.ceil(length / step) }, (_, i) => ({
    min: i * step - length / 2, max: Math.min((i + 1) * step, length) - length / 2,
    enter: 0, exit: 0,
  }));
}

// Closed slabs: a ray along a shared edge constrains both adjacent cells.
function intersectAxis(strips, origin, direction) {
  for (const strip of strips) {
    if (direction === 0) {
      strip.enter = 0;
      strip.exit = origin >= strip.min && origin <= strip.max ? Infinity : -1;
    } else {
      const a = (strip.min - origin) / direction, b = (strip.max - origin) / direction;
      strip.enter = Math.max(0, Math.min(a, b));
      strip.exit = Math.max(a, b);
    }
  }
}

function constrain(cells, xs, zs, w, d, minute) {
  intersectAxis(xs, w.x, d.x);
  intersectAxis(zs, w.z, d.z);
  for (let j = 0; j < zs.length; j++) {
    const z = zs[j];
    if (z.exit <= 0) continue;
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i], exit = Math.min(x.exit, z.exit);
      const enter = Math.max(x.enter, z.enter);
      if (exit <= 0 || exit < enter) continue;
      // dy > 0 for every direct sample. Its lowest height over this cell
      // is therefore the entry height, including a corner-only intersection.
      const h = w.y + enter * d.y, cell = cells[j * xs.length + i];
      if (h < cell.entryH) {
        cell.entryH = h;
        cell.windowId = w.id;
        cell.minute = minute;
      }
    }
  }
}

function cutBuilding(cells, building) {
  const parts = partBoxes(building), breaches = [], breachBoxes = [];
  let maxExceedMeters = 0, breachAreaSqm = 0;
  for (const cell of cells) {
    if (cell.unconstrained) continue;
    // The display ceiling must never manufacture a physical breach.
    const limit = cell.limitH;
    let buildingH = 0, areaSqm = 0;
    for (const part of parts) {
      if (part.maxY <= limit + EPS) continue;
      const minX = Math.max(part.minX, cell.minX), maxX = Math.min(part.maxX, cell.maxX);
      const minZ = Math.max(part.minZ, cell.minZ), maxZ = Math.min(part.maxZ, cell.maxZ);
      if (minX >= maxX || minZ >= maxZ) continue;
      const minY = Math.max(part.minY, limit);
      breachBoxes.push({ minX, maxX, minZ, maxZ, minY, maxY: part.maxY, partId: part.id });
      // Successive parts are nested: count the widest cut footprint only once.
      if (!buildingH) areaSqm = (maxX - minX) * (maxZ - minZ);
      buildingH = part.maxY;
    }
    if (!buildingH) continue;
    const exceedMeters = buildingH - limit;
    maxExceedMeters = Math.max(maxExceedMeters, exceedMeters);
    breachAreaSqm += areaSqm;
    breaches.push({ ...cell, buildingH, exceedMeters, areaSqm });
  }
  return { breaches, summary: { breachCellCount: breaches.length, maxExceedMeters, breachAreaSqm, breachBoxes } };
}

export function computeSolarEnvelope(scene, options = {}) {
  validate(scene);
  const { scope = 'all', windowMinutes = Math.min(240, Math.max(60, scene.threshold || 120)),
    centerMinute = scene.timeMode === 'trueSolar' ? 720 : 720 - solarOffsetMinutes(scene),
    stepMode = 'continuous', maxHeight = 36 } = options;
  if (!Number.isInteger(windowMinutes) || windowMinutes <= 0 || !Number.isFinite(centerMinute) ||
      !Number.isFinite(maxHeight) || maxHeight <= 0 || !['continuous', 'floors'].includes(stepMode))
    throw new RangeError('包络时段或高度参数无效');
  const start = minuteOfDay(scene.start), end = minuteOfDay(scene.end);
  const duration = Math.min(end - start, windowMinutes);
  const startMinute = Math.max(start, Math.min(end - duration, Math.round(centerMinute - duration / 2)));
  const endMinute = startMinute + duration;
  const { width, depth } = scene.site;
  let step = Math.max(width, depth) <= 30 ? 1 : 2;
  while (Math.ceil(width / step) * Math.ceil(depth / step) > 900) step += 0.5;
  const xs = strips(width, step), zs = strips(depth, step);
  const cells = zs.flatMap((z, j) => xs.map((x, i) => ({
    i, j, minX: x.min, maxX: x.max, minZ: z.min, maxZ: z.max,
    entryH: Infinity, windowId: null, minute: null,
  })));
  const points = windows(scene).filter(w => !w.excluded && (scope === 'all' || scope === w.id));
  const core = { ...scene, start: clock(startMinute), end: clock(endMinute) };
  // Reuse the exact one-minute midpoint, 5° guard, outward normal, invalid
  // origin and neighbor visibility tests. A and B are absent from this pass.
  const before = prepareAnalysis(core, points, 1)(null);
  const columns = new Map();
  let directSamples = 0;
  for (const w of points) {
    directSamples += before[w.id].minutes ?? 0;
    const key = w.x + ',' + w.z;
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push(w);
  }
  // Rays from the same (x,z) have identical slab intervals. At each minute
  // only the lowest *already sunlit* member can tighten a cell's minimum.
  for (const column of columns.values()) column.sort((a, b) => a.y - b.y);
  for (let index = 0; index < duration; index++) {
    const minute = startMinute + index;
    const { direction } = sunAt(scene, minute + 0.5);
    for (const column of columns.values()) {
      const w = column.find(p => before[p.id].blockers[index] === null);
      if (w) constrain(cells, xs, zs, w, direction, minute);
    }
  }
  let unconstrainedCount = 0;
  const ceiling = stepMode === 'floors' ? Math.floor(maxHeight / 3) * 3 : maxHeight;
  for (const cell of cells) {
    cell.unconstrained = cell.entryH === Infinity;
    if (cell.unconstrained) {
      unconstrainedCount++;
      cell.entryH = cell.limitH = null;
      cell.capH = maxHeight;
    } else {
      const safe = Math.max(0, cell.entryH - EPS);
      cell.limitH = stepMode === 'floors' ? Math.floor(safe / 3) * 3 : safe;
      cell.capH = Math.min(ceiling, cell.limitH);
    }
  }
  const { summary, breaches } = cutBuilding(cells, scene.b);
  return { cols: xs.length, rows: zs.length, cellW: step, cellD: step, minX: -width / 2, minZ: -depth / 2,
    startMinute, endMinute, scope, stepMode, maxHeight, cells, breaches,
    summary: { ...summary, windowCount: points.length, directSamples, unconstrainedCount } };
}
