// Local metres: +X east, +Y up, +Z south. Each setback is measured from
// the footprint immediately below it, not from the original site boundary.
const FLOOR_HEIGHT = 3;
const EPS = 1e-8;

export function preset(id = 1) {
  const segment = (floors) => ({ floors, n: 0, s: 0, e: 0, w: 0 });
  const neighbor = (id, x, z, width, floors) => ({
    id,
    x,
    z,
    width,
    depth: 8,
    floors,
    face: 'S',
    columns: 3,
    refHeight: 1.5,
    fromFloor: 1,
    toFloor: floors,
    excluded: [],
  });
  const scene = {
    site: { width: 36, depth: 24 },
    lat: 38.914,
    lon: 121.614,
    date: '2026-01-20',
    timeMode: 'beijing',
    start: '08:00',
    end: '16:00',
    threshold: 120,
    neighbors: [],
    a: null,
    b: null,
  };
  if (id === 1) {
    scene.neighbors = [neighbor('N1', 0, -22, 18, 3)];
    scene.b = { x: 0, z: 0, width: 20, depth: 10, segments: [segment(3), segment(1)] };
  } else if (id === 2) {
    scene.site = { width: 34, depth: 18 };
    scene.neighbors = [neighbor('N1', -9, -19, 16, 3), neighbor('N2', 9, -21, 16, 5)];
    scene.b = { x: 0, z: 2, width: 24, depth: 14, segments: [segment(4), segment(2)] };
  } else if (id !== 3) {
    throw new RangeError('未知预设场景');
  }
  scene.a = structuredClone(scene.b);
  return scene;
}

export function footprint({ x, z, width, depth }) {
  return { minX: x - width / 2, maxX: x + width / 2, minZ: z - depth / 2, maxZ: z + depth / 2 };
}

export function partBoxes(building) {
  if (!building) return [];
  let { minX, maxX, minZ, maxZ } = footprint(building);
  let maxY = 0;
  return building.segments.map(({ floors, n, s, e, w }, i, all) => {
    const id = i === 0 ? 'P_BASE' : i === all.length - 1 ? 'P_TOP' : 'P_MID';
    minX += w;
    maxX -= e;
    minZ += n;
    maxZ -= s;
    const minY = maxY;
    maxY += floors * FLOOR_HEIGHT;
    return { id, minX, maxX, minY, maxY, minZ, maxZ, floors };
  });
}

export function area(building) {
  const total = partBoxes(building).reduce(
    (sum, p) => sum + (p.maxX - p.minX) * (p.maxZ - p.minZ) * p.floors,
    0
  );
  return Number(total.toFixed(8));
}

export function windows(scene) {
  const result = [];
  for (const b of scene.neighbors) {
    const alongX = b.face === 'S' || b.face === 'N';
    const sign = b.face === 'S' || b.face === 'E' ? 1 : -1;
    const excluded = new Set(b.excluded);
    for (let floor = b.fromFloor; floor <= b.toFloor; floor++) {
      for (let column = 1; column <= b.columns; column++) {
        const id = `${b.id}-${floor}F-W${column}`;
        const offset = (column - 0.5 - b.columns / 2) / b.columns;
        result.push({
          id,
          buildingId: b.id,
          floor,
          face: b.face,
          excluded: excluded.has(id),
          x: b.x + b.width * (alongX ? offset : sign / 2),
          y: (floor - 1) * FLOOR_HEIGHT + b.refHeight,
          z: b.z + b.depth * (alongX ? sign / 2 : offset),
        });
      }
    }
  }
  return result;
}

function check(valid, message) {
  if (!valid) throw new RangeError(message);
}

function fields(obj, list, name) {
  const names = list.split(' ');
  check(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).length === names.length &&
      names.every((k) => Object.hasOwn(obj, k)),
    `${name}存在未知或缺失字段`
  );
}

function range(n, low, high, name, integral = false) {
  check(
    Number.isFinite(n) && n >= low && n <= high && (!integral || Number.isInteger(n)),
    `${name}须为 ${low}–${high} 之间的${integral ? '整数' : '数值'}`
  );
}

function dimensions(b, name) {
  range(b.width, 4, 200, `${name}宽度`);
  range(b.depth, 4, 200, `${name}进深`);
}

function position(b, name) {
  dimensions(b, name);
  range(b.x, -500, 500, `${name}东西坐标`);
  range(b.z, -500, 500, `${name}南北坐标`);
}

export function clearance(first, second) {
  const dx = Math.max(0, Math.abs(first.x - second.x) - (first.width + second.width) / 2);
  const dz = Math.max(0, Math.abs(first.z - second.z) - (first.depth + second.depth) / 2);
  return Math.hypot(dx, dz);
}

function checkClearance(first, second, name) {
  check(clearance(first, second) >= 0.5 - EPS, `${name}与邻楼 ${second.id} 间距不足，至少保留 0.5 米`);
}

function validateBuilding(b, scene, name) {
  if (b === null) return;
  fields(b, 'x z width depth segments', name);
  position(b, name);
  check(
    2 * Math.abs(b.x) + b.width <= scene.site.width + EPS &&
      2 * Math.abs(b.z) + b.depth <= scene.site.depth + EPS,
    `${name}超出用地红线`
  );
  check(
    Array.isArray(b.segments) && b.segments.length >= 1 && b.segments.length <= 3,
    '拟建楼须由 1–3 段组成'
  );
  for (const [i, segment] of b.segments.entries()) {
    fields(segment, 'floors n s e w', `第 ${i + 1} 段`);
    range(segment.floors, 1, 12, '分段层数', true);
    for (const k of ['n', 's', 'e', 'w']) range(segment[k], 0, i ? 200 : 0, i ? '退台量' : '基座退台量');
  }
  for (const p of partBoxes(b)) {
    check(p.maxX - p.minX >= 4 - EPS && p.maxZ - p.minZ >= 4 - EPS, '退台超限，各段净宽及净深均须至少 4 米');
  }
  for (const neighbor of scene.neighbors) checkClearance(b, neighbor, name);
}

function validateNeighbor(b) {
  fields(b, 'id x z width depth floors face columns refHeight fromFloor toFloor excluded', '邻楼');
  check(typeof b.id === 'string' && /^N[1-4]$/.test(b.id), '邻楼编号须为 N1–N4');
  position(b, b.id);
  range(b.floors, 1, 12, '邻楼层数', true);
  range(b.fromFloor, 1, b.floors, '起始楼层', true);
  range(b.toFloor, b.fromFloor, b.floors, '截止楼层', true);
  range(b.columns, 1, 6, '每层窗位数', true);
  range(b.refHeight, 0.5, 2.2, '窗位参考点高');
  check(['S', 'N', 'E', 'W'].includes(b.face), '受测立面朝向无效');
  check(
    Array.isArray(b.excluded) &&
      b.excluded.length <= b.floors * b.columns &&
      new Set(b.excluded).size === b.excluded.length,
    '排除窗位过多或重复'
  );
  for (const id of b.excluded) {
    const m = typeof id === 'string' && /^(N[1-4])-([1-9]|1[0-2])F-W([1-6])$/.exec(id);
    check(
      m && m[1] === b.id && Number(m[2]) <= b.floors && Number(m[3]) <= b.columns,
      `${b.id} 存在未知排除窗位`
    );
  }
}

export function minuteOfDay(value) {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

export function validate(scene) {
  const hasMode = scene && Object.hasOwn(scene, 'timeMode');
  fields(scene, 'site lat lon date start end threshold neighbors a b' + (hasMode ? ' timeMode' : ''), '场景');
  check(!hasMode || ['beijing', 'trueSolar'].includes(scene.timeMode), '时间口径无效');
  fields(scene.site, 'width depth', '用地红线');
  dimensions(scene.site, '用地');
  range(scene.lat, -90, 90, '纬度');
  range(scene.lon, -180, 180, '经度');
  range(scene.threshold, 0, 1440, '参考时长', true);
  const { date, start, end, neighbors } = scene;
  check(
    typeof date === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      !date.startsWith('0000') &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date),
    '日期无效'
  );
  const isTime = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  check(isTime(start) && (isTime(end) || end === '24:00') && start < end, '时段无效，结束时间须晚于开始时间');
  check(Array.isArray(neighbors) && neighbors.length <= 4, '最多设置 4 栋邻楼');
  for (const [i, b] of neighbors.entries()) {
    validateNeighbor(b);
    for (const previous of neighbors.slice(0, i)) {
      check(previous.id !== b.id, '邻楼编号重复');
      checkClearance(b, previous, b.id);
    }
  }
  validateBuilding(scene.a, scene, '基线 A');
  validateBuilding(scene.b, scene, '当前拟建楼');
  return scene;
}

export const clockName = scene => scene.timeMode === 'trueSolar' ? '真太阳时' : '北京时间';
const note = scene => `城市近似坐标；${clockName(scene)}，1 分钟中点采样；简化正交盒体直射试算，非现场实测或法定审批结论。`;
export function serialize(scene) {
  validate(scene);
  return JSON.stringify(
    { format: 'ShadeTime-Studio', version: 1, note: note(scene), scene },
    null,
    2
  );
}

export function deserialize(text) {
  check(typeof text === 'string' && text.length <= 65536, '请选择小于 64K 字符的场景文件');
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new SyntaxError('无法读取 JSON，请检查场景文件是否完整');
  }
  check(doc?.format === 'ShadeTime-Studio' && doc.version === 1, '场景格式或版本不受支持');
  fields(doc, 'format version note scene', '场景文件');
  const scene = validate(doc.scene);
  check(doc.note === note(scene), '场景计算口径不一致');
  return scene;
}
