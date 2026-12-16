import { area, footprint, partBoxes, validate, windows } from './scene.js';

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
  for (let d = side ? 2 : 1; d <= length - 4 + (side ? 2 : 1); d += side ? 2 : 1) {
    for (const floors of [1, 2]) {
      if (floors > top.floors || (floors === top.floors && base.segments.length === 1) ||
        (floors < top.floors && base.segments.length === 3)) continue;
      for (const edge of side ? ['w', 'e'] : ['n']) {
        const building = structuredClone(base), parts = building.segments;
        if (floors < top.floors) {
          parts.at(-1).floors -= floors;
          parts.push({ floors, n: 0, s: 0, e: 0, w: 0 });
        }
        parts.at(-1)[edge] += d;
        const direction = { n: '北', w: '西', e: '东' }[edge];
        yield { building, title: `顶${floors === 1 ? '段' : '部 2 层'}${direction}退 ${d} m` };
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
      const building = structuredClone(base);
      building[south ? 'z' : 'x'] += sign * d;
      yield { building, title: `整栋${south ? '南' : sign < 0 ? '西' : '东'}移 ${d} m` };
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

export function enumerate(scene, constraints) {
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
    const box = footprint(b);
    const moves = { N: original.minZ - box.minZ, S: box.maxZ - original.maxZ,
      W: original.minX - box.minX, E: box.maxX - original.maxX };
    if (c.lockedEdges.some(k => moves[k] > 1e-8)) return rejectedReasons.lockedEdge++;
    legal.push({ ...option, candidateId: `CAND_${String(legal.length).padStart(2, '0')}` });
  }
  consider({ building: structuredClone(base), title: `起点方案 ${c.basePlan.toUpperCase()}` });
  // Round-robin prevents a long axis from crowding out a whole action family.
  while (streams.length && legal.length < 96) {
    for (const stream of [...streams]) {
      const { done, value } = stream.next();
      if (done) streams.splice(streams.indexOf(stream), 1);
      else consider(value);
      if (legal.length === 96) break;
    }
  }
  return { legal, stats: { examinedCount: seen.size, legalCount: legal.length, rejectedReasons,
    capped: streams.length > 0 } };
}
