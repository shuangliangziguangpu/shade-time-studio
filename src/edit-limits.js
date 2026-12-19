import { clearance, footprint, partBoxes, validate } from './engine/scene.js';

export const total = b => b.segments.reduce((sum, part) => sum + part.floors, 0);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const round = v => Math.round(v * 1e9) / 1e9;
const snap = (v, step) => step ? round(Math.round(v / step) * step) : v;
const gap = 0.5;
const reason = (kind, blockerId = null) => ({ kind, blockerId });
const isProject = id => id === 'B' || id === 'b' || id.startsWith('P_');
const owner = (scene, id) => isProject(id) ? scene.b : scene.neighbors.find(n => n.id === id);

// All changes run on the application's draft. Never shrink the reference A with the edited B.
export function changeField(scene, path, value) {
  if (path === 'b.total') {
    const parts = scene.b.segments;
    // A reduction removes floors from the roof first, including any empty upper section.
    while (parts.length > 1 && total(scene.b) - parts.at(-1).floors >= value) parts.pop();
    parts.at(-1).floors += value - total(scene.b);
    return;
  }
  const keys = path.split('.');
  const key = keys.pop();
  const obj = keys.reduce((a, k) => a[k], scene);
  if (keys[0] === 'neighbors') {
    if (key === 'floors') {
      obj.toFloor = obj.toFloor === obj.floors ? value : Math.min(obj.toFloor, value);
      obj.fromFloor = Math.min(obj.fromFloor, obj.toFloor);
    }
    if (key === 'face' && value !== obj.face) obj.excluded = [];
    if (key === 'floors' || key === 'columns') {
      obj.excluded = obj.excluded.filter((id) => {
        const [, floor, column] = /-(\d+)F-W(\d+)$/.exec(id);
        return (key === 'floors' ? +floor : +column) <= value;
      });
    }
  }
  obj[key] = value;
}

export function canMerge(building) {
  const parts = building.segments;
  return parts.length > 1 && parts.at(-1).floors + parts.at(-2).floors <= 12;
}

function blockers(scene, target) {
  const list = scene.neighbors.filter(n => n !== target).map(n => [n.id, n]);
  if (target !== scene.b) {
    if (scene.b) list.push(['B', scene.b]);
    if (scene.a) list.push(['A', scene.a]);
  }
  return list;
}

const axes = {
  x: ['width', 'z', 'depth', 'SITE_W', 'SITE_E'],
  z: ['depth', 'x', 'width', 'SITE_N', 'SITE_S'],
};
const stack = reason('stack');
const segment = reason('segment');
const interval = (min, max, minReason = stack, maxReason = stack) => ({ min, max, minReason, maxReason });

// The connected interval containing the current value. A field cannot jump
// across a forbidden band, even if its requested endpoint would be legal.
export function limitsForField(scene, path) {
  const keys = path.split('.'), [root, index] = keys, key = keys.at(-1);
  const b = scene.b, n = scene.neighbors[index];
  if (key === 'lat') return interval(-90, 90);
  if (key === 'lon') return interval(-180, 180);
  if (key === 'total') return interval(1, total(b) - b.segments.at(-1).floors + 12);
  if (key === 'floors') return interval(1, 12);
  if (key === 'fromFloor') return interval(1, n.toFloor);
  if (key === 'toFloor') return interval(n.fromFloor, n.floors);
  if (key === 'columns') return interval(1, 6);
  if (key === 'refHeight') return interval(0.5, 2.2);
  if (index === 'segments') {
    const i = +keys[2], top = partBoxes(b).at(-1);
    const span = 'ns'.includes(key) ? top.maxZ - top.minZ : top.maxX - top.minX;
    return interval(0, i ? b.segments[i][key] + Math.max(0, span - 4) : 0, segment, segment);
  }

  const axis = key === 'x' || key === 'width' ? 'x' : 'z';
  const [size, cross, breadth, neg, pos] = axes[axis];
  const edge = obj => reason('site', obj[axis] < 0 ? neg : pos);
  if (root === 'site') {
    const range = interval(4, 200);
    for (const obj of [scene.a, b]) {
      if (!obj) continue;
      const min = 2 * Math.abs(obj[axis]) + obj[size];
      if (min > range.min) Object.assign(range, { min, minReason: edge(obj) });
    }
    range.min = Math.min(range.min, scene.site[size]);
    return range;
  }
  const obj = root === 'b' ? b : n, moving = key === axis;
  const range = moving ? interval(-500, 500) : interval(4, 200);
  if (obj === b) {
    if (moving) {
      const r = (scene.site[size] - b[size]) / 2;
      Object.assign(range, interval(-r, r, reason('site', neg), reason('site', pos)));
    } else {
      const top = partBoxes(b).at(-1);
      const span = axis === 'x' ? top.maxX - top.minX : top.maxZ - top.minZ;
      Object.assign(range, interval(round(b[size] - span + 4), scene.site[size] - 2 * Math.abs(b[axis]), segment, edge(b)));
    }
  }
  for (const [id, other] of blockers(scene, obj)) {
    const lateral = Math.max(0, Math.abs(obj[cross] - other[cross]) - (obj[breadth] + other[breadth]) / 2);
    if (lateral >= gap - 1e-8) continue;
    const margin = Math.sqrt(gap * gap - lateral * lateral);
    const half = (obj[size] + other[size]) / 2 + margin;
    if (moving && obj[axis] > other[axis]) {
      const min = other[axis] + half;
      if (min > range.min) Object.assign(range, { min, minReason: reason('clearance', id) });
    } else {
      const max = moving ? other[axis] - half : 2 * (Math.abs(obj[axis] - other[axis]) - margin) - other[size];
      if (max < range.max) Object.assign(range, { max, maxReason: reason('clearance', id) });
    }
  }
  // The engine accepts 1e-8 m tolerance. A segment and a neighbour can pin
  // a dimension from both sides. Always retain the already validated value.
  range.min = Math.min(range.min, obj[key]);
  range.max = Math.max(range.max, obj[key]);
  return range;
}

function bisect(safe, blocked, valid) {
  for (let i = 0; i < 18; i++) {
    const mid = (safe + blocked) / 2;
    if (valid(mid)) safe = mid;
    else blocked = mid;
  }
  return safe;
}

export function constrainField(scene, path, desired, step = 0.1) {
  if (!Number.isFinite(desired)) throw new RangeError('请填写有效数值');
  const { min, max, minReason, maxReason } = limitsForField(scene, path);
  const integer = /\.(total|floors|columns|fromFloor|toFloor)$/.test(path);
  const v = snap(desired, integer ? 1 : step);
  let value = desired <= min ? min : desired >= max ? max : clamp(v, min, max);
  const limit = value === min && desired <= max ? minReason : value === max ? maxReason : null;
  const draft = structuredClone(scene);
  if (limit?.kind === 'clearance') {
    const [root, i] = path.split('.'), target = root === 'b' ? draft.b : draft.neighbors[i];
    const other = blockers(draft, target).find(([id]) => id === limit.blockerId)[1];
    const key = path.split('.').at(-1), sign = limit === minReason ? -1 : 1;
    // Refine only a narrow bracket around the first analytical contact.
    value = bisect(value - sign * 0.001, value + sign * 0.001, candidate => {
      target[key] = candidate;
      return clearance(target, other) >= gap;
    });
  }
  value = clamp(round(value), min, max);
  changeField(draft, path, value);
  validate(draft);
  return { value, reason: limit === stack && desired === value ? null : limit };
}

// Distance to an axis-aligned rectangle is piecewise quadratic when squared.
// Split at the four faces, then check the minimum on *each* piece. Sampling
// just the endpoints misses high-speed crossings and grazing corner contacts.
function entry(target, other, start, dx, dz) {
  const box = footprint(other);
  const minX = box.minX - target.width / 2, maxX = box.maxX + target.width / 2;
  const minZ = box.minZ - target.depth / 2, maxZ = box.maxZ + target.depth / 2;
  const cuts = [0, 1];
  if (dx) cuts.push((minX - start.x) / dx, (maxX - start.x) / dx);
  if (dz) cuts.push((minZ - start.z) / dz, (maxZ - start.z) / dz);
  cuts.sort((a, b) => a - b);
  const at = t => clearance({ ...target, x: start.x + t * dx, z: start.z + t * dz }, other);
  let a = 0;
  for (const b of cuts) {
    if (b <= a || b > 1) continue;
    const x = start.x + (a + b) / 2 * dx, z = start.z + (a + b) / 2 * dz;
    const vx = x < minX || x > maxX ? dx : 0, vz = z < minZ || z > maxZ ? dz : 0;
    const speed2 = vx * vx + vz * vz;
    const slope = (x - clamp(x, minX, maxX)) * vx + (z - clamp(z, minZ, maxZ)) * vz;
    const closest = speed2 ? clamp((a + b) / 2 - slope / speed2, a, b) : a;
    if (at(closest) < gap - 1e-8) {
      const safe = speed2 ? Math.max(a, closest - gap / Math.sqrt(speed2)) : a;
      return bisect(safe, closest, t => at(t) >= gap);
    }
    a = b;
  }
  return Infinity;
}

export function constrainMove(scene, targetId, from, to, step = 0.1) {
  const obj = owner(scene, targetId), others = blockers(scene, obj);
  const cuts = [1], delta = {}, end = {};
  let limit = null;
  for (const axis of ['x', 'z']) {
    const [size, , , neg, pos] = axes[axis];
    const max = obj === scene.b ? Math.max(0, (scene.site[size] - obj[size]) / 2) : 500;
    const wanted = snap(to[axis], step);
    if (!Number.isFinite(wanted)) throw new RangeError('移动坐标无效');
    delta[axis] = wanted - from[axis];
    end[axis] = clamp(wanted, -max, max);
    if (Math.abs(wanted) >= max && delta[axis]) {
      cuts.push((end[axis] - from[axis]) / delta[axis]);
      limit = obj === scene.b ? reason('site', wanted < 0 ? neg : pos) : stack;
    }
  }
  // An axis stops at its red line. Continue the remaining motion along it.
  let start = { x: from.x, z: from.z };
  for (const t of cuts.sort((a, b) => a - b)) {
    const pos = {};
    for (const k of ['x', 'z'])
      pos[k] = clamp(from[k] + delta[k] * t, Math.min(from[k], end[k]), Math.max(from[k], end[k]));
    const dx = pos.x - start.x, dz = pos.z - start.z;
    if (!dx && !dz) continue;
    let first = Infinity;
    for (const [id, other] of others) {
      const hit = entry(obj, other, start, dx, dz);
      if (hit < first) {
        first = hit;
        limit = reason('clearance', id);
      }
    }
    if (first !== Infinity)
      return { x: round(start.x + first * dx), z: round(start.z + first * dz), reason: limit };
    start = pos;
  }
  for (const [id, other] of others)
    if (clearance({ ...obj, ...end }, other) <= gap + 1e-9) limit = reason('clearance', id);
  return { ...end, reason: limit };
}

export function proportionWarning(scene, targetId) {
  const obj = owner(scene, targetId);
  if (!obj) return '';
  const small = Math.min(obj.width, obj.depth), tall = (obj.floors ?? total(obj)) * 3 / small;
  const long = Math.max(obj.width, obj.depth) / small;
  const ratio = tall > 4 ? '细高比 ' + tall.toFixed(1) : long > 8 ? '长宽比 ' + long.toFixed(1) : '';
  return ratio ? ratio + ':1 · 非常规体型，仍可试算' : '';
}
