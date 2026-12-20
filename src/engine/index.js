import { Box3, Ray, Vector3 } from 'three';
import SunCalc from 'suncalc';
import { footprint, minuteOfDay, partBoxes, validate, windows } from './scene.js';
export { preset, partBoxes, area, windows, validate, serialize, deserialize, clockName } from './scene.js';

// True solar time minus Beijing time. Only round for display, never for rays.
export function solarOffsetMinutes(scene) {
  const noon = new Date(`${scene.date}T12:00:00+08:00`);
  const { solarNoon } = SunCalc.getTimes(noon, scene.lat, scene.lon);
  return (noon - solarNoon) / 60000;
}

function midnight(scene) {
  const offset = scene.timeMode === 'trueSolar' ? solarOffsetMinutes(scene) : 0;
  return Date.parse(`${scene.date}T00:00:00+08:00`) - offset * 60000;
}

// The coordinate frame, 5° guard and ray offset come from v1.5-provincial
// (ff2a530, src/core/{sun,geometry}.js). Only analytical boxes cast shadows.
function sun(scene, minute, origin = midnight(scene)) {
  const instant = origin + minute * 60000;
  const { altitude, azimuth } = SunCalc.getPosition(new Date(instant), scene.lat, scene.lon);
  const direction = new Vector3(
    -Math.cos(altitude) * Math.sin(azimuth),
    Math.sin(altitude),
    Math.cos(altitude) * Math.cos(azimuth)
  );
  const limit = altitude <= 0 ? 'NIGHT' : altitude < (5 * Math.PI) / 180 ? 'LOW' : null;
  return { direction, altitude, limit };
}

function block({ id, minX, minY, minZ, maxX, maxY, maxZ }) {
  return { id, box: new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ)) };
}

function obstacles(scene, mode) {
  const others = scene.neighbors.map((n) =>
    block({
      ...footprint(n),
      id: n.id,
      minY: 0,
      maxY: n.floors * 3,
    })
  );
  if (mode === 'before') return others;
  if (mode !== 'a' && mode !== 'b') throw new RangeError('未知对比方案');
  return others.concat(partBoxes(scene[mode]).map(block));
}

// A window is ON its own façade: exclude exactly that owner from the origin
// check, and require the sun to be in front of its plane. Any other solid at
// the origin invalidates the measurement, even if the sun is below the horizon.
const NORMALS = {
  S: new Vector3(0, 0, 1),
  N: new Vector3(0, 0, -1),
  E: new Vector3(1, 0, 0),
  W: new Vector3(-1, 0, 0),
};

function caster(win, blocks) {
  const origin = new Vector3(win.x, win.y, win.z);
  const normal = NORMALS[win.face];
  const others = blocks.filter((b) => b.id !== win.buildingId);
  const invalid = others.some((b) => b.box.containsPoint(origin));
  // After the origin check, every admissible ray rises and travels strictly
  // outwards. Discard boxes entirely below or behind the point once per run.
  const candidates = others.filter(({ box }) => box.max.y > origin.y &&
    (win.face === 'S' ? box.max.z > origin.z : win.face === 'N' ? box.min.z < origin.z :
      win.face === 'E' ? box.max.x > origin.x : box.min.x < origin.x));
  const ray = new Ray(),
    hit = new Vector3();
  return function cast({ direction, limit }, witness) {
    if (invalid) return 'INVALID_ORIGIN';
    if (limit) return limit;
    if (direction.dot(normal) <= 0) return 'BACK';
    if (!candidates.length) return null;
    ray.direction.copy(direction);
    ray.origin.copy(origin).addScaledVector(direction, 1e-4);
    let nearest = Infinity,
      id = null;
    for (const b of candidates) {
      if (!ray.intersectBox(b.box, hit)) continue;
      const distanceSq = hit.distanceToSquared(ray.origin);
      if (distanceSq > 0 && distanceSq < nearest) {
        nearest = distanceSq;
        id = b.id;
        if (witness) witness.copy(hit);
      }
    }
    return id;
  };
}

// Exact clock time is used for the moving ray and light fan. A timeline hover
// can pass a half minute to read the very same midpoint used in the totals.
export function trace(scene, mode, win, minute) {
  if (!Number.isFinite(minute) || minute < 0 || minute > 1440) throw new RangeError('时刻无效');
  const now = sun(scene, minute);
  const hit = new Vector3(NaN, NaN, NaN);
  const blockerId = caster(win, obstacles(scene, mode))(now, hit);
  return {
    direction: now.direction,
    altitude: now.altitude,
    blockerId,
    hit: Number.isFinite(hit.x) ? hit : null,
  };
}

function evaluate(points, blocks, samples, duration) {
  const result = {};
  for (const win of points) {
    const cast = caster(win, blocks);
    const blockers = new Array(duration);
    let minutes = 0;
    for (const sample of samples) {
      const id = cast(sample);
      if (sample.span === 1) blockers[sample.index] = id;
      else blockers.fill(id, sample.index, sample.index + sample.span);
      if (id === null) minutes += sample.span;
      if (id === 'INVALID_ORIGIN') minutes = null;
    }
    result[win.id] = { minutes, blockers };
  }
  return result;
}

// Reuse the identical midpoint rays across validated building alternatives.
export function prepareAnalysis(scene, points, step = 1) {
  if (step !== 1 && step !== 5) throw new RangeError('仅支持 1 分钟或拖动时 5 分钟中点采样');
  const start = minuteOfDay(scene.start),
    duration = minuteOfDay(scene.end) - start;
  const samples = [], origin = midnight(scene);
  for (let index = 0; index < duration; index += step) {
    const span = Math.min(step, duration - index);
    samples.push({ index, span, ...sun(scene, start + index + span / 2, origin) });
  }
  const neighbors = obstacles(scene, 'before');
  return building => evaluate(points, neighbors.concat(partBoxes(building).map(block)), samples, duration);
}

// The point ids must also be unique when several windows share one analysis.
export function windowWidthPoints(scene, win, firstId = 0) {
  const alongX = win.face === 'S' || win.face === 'N';
  const axis = alongX ? 'x' : 'z', owner = scene.neighbors.find(n => n.id === win.buildingId);
  if (Math.abs(win[axis] - owner[axis]) + 0.75 > (alongX ? owner.width : owner.depth) / 2 + 1e-8) return null;
  return [-0.75, 0, 0.75].map((d, id) => ({ ...win, id: firstId + id, [axis]: win[axis] + d }));
}

export function windowEdgeMinutes(scene, mode, win, step = 1) {
  if (!['before', 'a', 'b'].includes(mode)) throw new RangeError('未知对比方案');
  const points = windowWidthPoints(scene, win);
  if (!points) return null;
  const run = prepareAnalysis(scene, points, step);
  const rows = Object.values(run(mode === 'before' ? null : scene[mode]));
  if (rows.some(r => r.minutes === null)) return null;
  let minutes = 0;
  for (let i = 0; i < rows[0].blockers.length; i++) {
    if (rows.every(r => r.blockers[i] === null)) minutes++;
  }
  return minutes;
}

export function analyze(scene, step = 1) {
  validate(scene);
  const points = windows(scene), run = prepareAnalysis(scene, points, step);
  const before = run(null);
  const a = scene.a ? run(scene.a) : before;
  const b = JSON.stringify(scene.a) === JSON.stringify(scene.b) ? a : scene.b ? run(scene.b) : before;
  return { windows: points, before, a, b };
}
export const sunAt = (scene, minute) => sun(scene, minute);
