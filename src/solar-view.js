import * as T from 'three';
import { sunAt, trace, windowWidthPoints } from './engine/index.js';
import { minuteOfDay } from './engine/scene.js';
import { lines, dot, beam, outline, sharedCanvasTexture } from './model.js';
import { fmt, label } from './ui.js';

const V = T.Vector3;
const rayColor = (id) => (!id ? 0xe9a021 : id === 'P_TOP' ? 0xcc4523 : 0x6c8d88);
const startAt = (win) => win ? new V(win.x, win.y, win.z) : new V();
const groundY = 0.025;
const clock = (m) => [Math.floor(m / 60), m % 60].map(v => String(v).padStart(2, '0')).join(':');
const endAt = (p, r, radius) => r.hit?.clone() ?? p.clone().addScaledVector(r.direction, radius);

export function sunPath(group, s, tag, radius = 28) {
  const origin = startAt(s.win), { scene } = s;
  const start = minuteOfDay(scene.start), end = minuteOfDay(scene.end);
  const low = [], outside = [], active = [], projection = [], samples = [];
  // Include exact interval ends, even when the analysis starts between ten-minute marks.
  const times = new Set([start, end]);
  for (let m = 0; m <= 1440; m += 10) times.add(m);
  let prev;
  for (const minute of [...times].sort((a, b) => a - b)) {
    const { altitude, direction, limit } = sunAt(scene, minute);
    if (altitude <= 0) {
      prev = null; // Do not bridge a night when daylight straddles midnight.
      continue;
    }
    const point = origin.clone().addScaledVector(direction, radius);
    const foot = point.clone().setY(groundY);
    if (prev) {
      const segment = prev.minute >= start && minute <= end ? active : outside;
      if (limit === prev.limit) (limit ? low : segment).push(prev.point, point);
      else {
        // Split the short interval at the engine's LOW transition on the same sphere.
        let a = prev.minute, b = minute;
        for (let i = 0; i < 12; i++) {
          const mid = (a + b) / 2;
          if (sunAt(scene, mid).limit === limit) b = mid;
          else a = mid;
        }
        const cross = origin.clone().addScaledVector(sunAt(scene, b).direction, radius);
        (limit ? segment : low).push(prev.point, cross);
        (limit ? low : segment).push(cross, point);
      }
      projection.push(prev.foot, foot);
    }
    if (!limit && minute >= start && minute <= end && minute % 120 === 0) {
      dot(group, point, radius * 0.005, 0xd59624);
      tag(point, clock(minute), 'sun-tlabel', { dy: -24 });
    }
    prev = { minute, point, foot, altitude, limit };
    samples.push(prev);
  }
  const ring = [], ticks = [];
  const at = (degrees, r) => {
    const angle = T.MathUtils.degToRad(degrees);
    return new V(origin.x + Math.sin(angle) * r, groundY, origin.z - Math.cos(angle) * r);
  };
  for (let a = 0; a < 360; a += 2) ring.push(at(a, radius), at(a + 2, radius));
  for (let a = 0; a < 360; a += 15) {
    const length = radius * (a % 90 ? 0.018 : 0.036);
    ticks.push(at(a, radius - length), at(a, radius));
  }
  dot(group, at(0, radius), radius * 0.006, 0x356559);
  for (const [points, color, opacity, dash] of [
    [ring, 0x948664, 0.32], [ticks, 0x7d704a, 0.54], [projection, 0xaa8036, 0.42, 0.012],
    [low, 0xa79b7d, 0.64, 0.009], [outside, 0xd4a355, 0.78, 0.018], [active, 0xe39a13, 1],
  ]) {
    if (points.length) lines(group, points, color, opacity, dash ? dash * radius : 0);
  }
  return samples;
}

const glow = sharedCanvasTexture(64, (ctx, size) => {
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, '#fff2afed');
  gradient.addColorStop(0.24, '#ffbe3dac');
  gradient.addColorStop(0.50, '#f5a22346');
  gradient.addColorStop(1, '#ec8f1400');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
});

// One persistent sphere, halo and plumb line per viewport. No geometry churn when scrubbing.
export function sunOrb() {
  const group = new T.Group();
  const disk = dot(group, new V(), 1, 0xffc745);
  Object.assign(disk.material, {
    fog: false, toneMapped: false, transparent: true, depthWrite: false, depthTest: false,
  });
  disk.renderOrder = 10;
  const halo = new T.Sprite(new T.SpriteMaterial({
    map: glow, transparent: true, depthWrite: false, depthTest: false, fog: false,
    blending: T.NormalBlending, toneMapped: false,
  }));
  halo.renderOrder = 11;
  group.add(halo);
  const drop = lines(group, [new V(), new V(0, -1, 0)], 0xc28c31, 0.3, 0.35);
  function update(s, radius = 28) {
    group.visible = s.sunpath !== false && s.view !== 'section' && s.ray.altitude > 0;
    if (!group.visible) return;
    const low = s.ray.altitude < T.MathUtils.degToRad(5);
    const r = T.MathUtils.clamp(radius * 0.032, 0.85, 2.4);
    group.position.copy(startAt(s.win)).addScaledVector(s.ray.direction, radius);
    disk.scale.setScalar(r);
    disk.material.color.setHex(low ? 0xd68941 : 0xffc745);
    disk.material.opacity = low ? 0.65 : 1;
    halo.scale.setScalar(8 * r);
    halo.material.opacity = low ? 0.44 : 1;
    drop.visible = s.view === 'oblique' && group.position.y > groundY;
    drop.material.scale = drop.scale.y = group.position.y - groundY;
  }
  return { group, update };
}

export function solarFan(group, s, tag, radius = 28) {
  if (!s.win || !s.fan || s.view === 'section') return;
  const p = startAt(s.win),
    start = minuteOfDay(s.scene.start),
    end = minuteOfDay(s.scene.end);
  const rays = new Map();
  let prev = null;
  for (let m = start; m <= end; m = Math.min(end, m + 10)) {
    const r = trace(s.scene, s.shown, s.win, m);
    if (!r.blockerId || r.hit) {
      const color = rayColor(r.blockerId),
        q = endAt(p, r, radius);
      if (!rays.has(color)) rays.set(color, { strokes: [], panels: [], rim: [] });
      const coll = rays.get(color);
      coll.strokes.push(p, q);
      if (r.hit) dot(group, q, 0.095, color);
      if (prev && prev.id === r.blockerId) {
        coll.panels.push(...p, ...prev.q, ...q);
        if (r.hit) coll.rim.push(prev.q, q);
      }
      const tick = p.clone().addScaledVector(r.direction, radius);
      if (prev && !s.sunpath)
        lines(group, [prev.tick, tick], 0xbb8626, r.hit ? 0.42 : 0.75, r.hit ? 0.18 : 0);
      if ((m - start) % 120 === 0 || m === end) {
        if (!s.sunpath && !r.hit) dot(group, tick, 0.12, 0xd89920);
        tag(tick, clock(m), 'tlabel', { dy: -24 });
      }
      prev = { id: r.blockerId, tick, q };
    } else prev = null;
    if (m === end) break;
  }
  for (const [color, r] of rays) {
    const stroke = lines(group, r.strokes, color, 0.89);
    stroke.renderOrder = 3;
    if (r.rim.length) lines(group, r.rim, color, 0.9);
    if (!r.panels.length) continue;
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(r.panels, 3));
    const mesh = new T.Mesh(
      geometry,
      new T.MeshBasicMaterial({
        side: T.DoubleSide,
        color,
        transparent: true,
        opacity: 0.12,
        toneMapped: false,
        depthWrite: false,
      })
    );
    group.add(mesh);
  }
}

export function edgeRays(group, s, tag, radius = 10) {
  const { win, edgeEvidence } = s;
  if (!edgeEvidence || !win || win.excluded || edgeEvidence.windowId !== win.id || s.view === 'section') return;
  const points = windowWidthPoints(s.scene, win);
  if (!points) return;
  const ends = ['S', 'N'].includes(win.face) ? ['西端', '东端'] : ['北端', '南端'];
  const sign = ['S', 'W'].includes(win.face) ? 1 : -1;
  let reach = radius;
  function highlight(mesh) {
    if (!mesh) return;
    mesh.renderOrder = 15;
    Object.assign(mesh.material, { transparent: true, depthTest: false, depthWrite: false });
  }
  for (const [i, point] of [points[0], points[2]].entries()) {
    const ray = trace(s.scene, s.shown, point, s.minute);
    if (ray.blockerId && !ray.hit) continue;
    const color = ray.hit ? 0xcc4523 : 0xf0b429;
    const origin = startAt(point), distance = ray.hit ? origin.distanceTo(ray.hit) : Infinity;
    const end = origin.clone().addScaledVector(ray.direction, Math.min(distance, radius));
    highlight(beam(group, origin, end, 0.065, color));
    highlight(dot(group, origin, 0.13, color));
    if (ray.hit) {
      // Keep the short stroke legible without putting a false hit at its tip.
      reach = Math.max(reach, distance);
      if (distance > radius) highlight(lines(group, [end, ray.hit], color, 0.9, 0.22));
      highlight(dot(group, ray.hit, 0.2, color));
    }
    const blocker = ray.blockerId === 'P_BASE' ? '基座' : label(ray.blockerId);
    const text = ends[i] + ' · ' + (ray.hit ? blocker + '遮挡' : '直射');
    tag(origin.clone().lerp(end, 0.25), text, 'edge-ray ' + (ray.hit ? 'blocked' : 'direct'),
      { priority: 12, dx: (i ? 54 : -54) * sign, dy: -15, endpoint: true });
  }
  return reach;
}

export function mainRay(group, s, objects, tag, radius = 28) {
  if (!s.win) return;
  const p = startAt(s.win),
    ray = s.ray,
    edge = s.edge;
  const obj = objects.find((b) => b.id === ray.blockerId);
  const marker = dot(group, p, 0.28, 0xfffdfa);
  marker.renderOrder = 20;
  marker.material.transparent = true;
  marker.material.depthTest = false;
  const center = dot(group, p, 0.175, 0x115e43);
  center.renderOrder = 21;
  center.material.transparent = true;
  center.material.depthTest = false;
  if (!obj && ray.blockerId) return;
  const q = endAt(p, ray, radius);
  if (ray.hit && s.sunpath && s.view !== 'section') {
    const orb = p.clone().addScaledVector(ray.direction, radius);
    lines(group, [q, orb], 0xbd8025, 0.22, 0.32).material.depthTest = false;
  }
  if (s.view === 'section') {
    // Project the measured line onto a plane in front of the east-facing section.
    const x = Math.max(s.win.x, ...objects.map((b) => b.maxX)) + 0.5;
    p.x = q.x = x;
    marker.position.copy(p);
    center.position.copy(p);
  }
  const color = ray.blockerId ? (obj.id === 'P_TOP' ? 0xc44627 : 0x376d64) : 0xe49a0b;
  const core = beam(group, p, q, 0.078, color);
  if (core) {
    core.renderOrder = 6;
    core.material.transparent = true;
    core.material.depthTest = false;
  }
  const hit = dot(group, q, 0.19, color);
  hit.renderOrder = 9;
  hit.material.transparent = true;
  hit.material.depthTest = false;
  if (obj) {
    const highlight = outline(group, obj, color);
    highlight.material.depthTest = false;
    highlight.renderOrder = 5;
    const corners = [obj.minX, obj.maxX].flatMap((x) =>
      [obj.minZ, obj.maxZ].map((z) => new V(x, obj.maxY + 0.07, z))
    );
    for (const [i, j] of [
      [0, 1],
      [1, 3],
      [3, 2],
      [2, 0],
    ])
      beam(group, corners[i], corners[j], 0.046, color);
  }
  if (edge) {
    const point = new V(s.view === 'section' ? p.x : edge.x, edge.height, edge.z),
      roof = new V(point.x, edge.roof, point.z);
    const guide = lines(
      group,
      [new V(point.x, 0, point.z), point.clone().setY(Math.max(edge.height, edge.roof) + 1.1)],
      0x194d41,
      0.77,
      0.24
    );
    guide.material.depthTest = false;
    guide.renderOrder = 7;
    const tone = edge.over ? 'clear' : edge.part === 'P_TOP' ? 'blocked' : 'lower';
    const guideColor = edge.over ? 0x134639 : color;
    if (Math.abs(edge.roof - edge.height) > 0.02) beam(group, point, roof, 0.045, guideColor);
    if (s.view === 'section') {
      tag(roof, `顶高 ${fmt(edge.roof)} m`, 'measurement', { priority: 7, dy: -28, dx: -55 });
      tag(point, `前缘 ${edge.height.toFixed(2)} m`, `level ${tone}`, {
        priority: 8,
        dy: -24,
        dx: 82,
      });
      tag(p, `窗点 ${fmt(s.win.y)} m`, 'measurement', { dy: 22, priority: 5 });
    }
  }
}
