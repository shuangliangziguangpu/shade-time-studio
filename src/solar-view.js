import * as T from 'three';
import { trace } from './engine/index.js';
import { minuteOfDay } from './engine/scene.js';
import { lines, dot, beam, outline } from './model.js';
import { fmt } from './ui.js';

const V = T.Vector3;
const rayColor = (id) => (!id ? 0xe9a021 : id === 'P_TOP' ? 0xcc4523 : 0x6c8d88);
const startAt = (win) => new V(win.x, win.y, win.z);
function endAt(p, r) {
  return r.hit ?? p.clone().addScaledVector(r.direction, 28);
}

export function solarFan(group, s, tag) {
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
        q = endAt(p, r);
      if (!rays.has(color)) rays.set(color, { strokes: [], panels: [], rim: [] });
      const coll = rays.get(color);
      coll.strokes.push(p, q);
      if (r.hit) dot(group, q, 0.095, color);
      if (prev && prev.id === r.blockerId) {
        coll.panels.push(...p, ...prev.q, ...q);
        coll.rim.push(prev.q, q);
      }
      const tick = p.clone().addScaledVector(r.direction, 28);
      if (prev) lines(group, [prev.tick, tick], 0xbb8626, r.hit ? 0.42 : 0.75, r.hit ? 0.18 : 0);
      if ((m - start) % 120 === 0 || m === end) {
        if (!r.hit) {
          dot(group, tick, 0.12, 0xd89920);
          tag(
            tick,
            `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
            'tlabel',
            { dy: -14 }
          );
        } else
          tag(
            tick,
            `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
            'tlabel',
            { dy: -10 }
          );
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
        opacity: 0.165,
        depthWrite: false,
      })
    );
    group.add(mesh);
  }
}

export function mainRay(group, s, objects, tag) {
  if (!s.win) return;
  const p = startAt(s.win),
    ray = s.ray,
    edge = s.edge;
  const obj = objects.find((b) => b.id === ray.blockerId);
  const marker = dot(group, p, 0.28, 0xfffdfa);
  marker.renderOrder = 20;
  marker.material.depthTest = false;
  const center = dot(group, p, 0.175, 0x115e43);
  center.renderOrder = 21;
  center.material.depthTest = false;
  if (!obj && ray.blockerId) return;
  const q = endAt(p, ray);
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
    core.material.depthTest = false;
  }
  const hit = dot(group, q, 0.19, color);
  hit.renderOrder = 9;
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
