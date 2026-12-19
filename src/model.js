import * as T from 'three';
import { partBoxes } from './engine/index.js';
import { footprint } from './engine/scene.js';
import { diffBoxes } from './engine/diff.js';
import { flag, fmt, signed } from './ui.js';
import { bayGrid, plainGrid, windowSize } from './facade-layout.js';

const V = T.Vector3;
const unit = new T.BoxGeometry(1, 1, 1),
  frame = new T.EdgesGeometry(unit),
  ball = new T.SphereGeometry(1, 14, 10);
const clay = new T.MeshStandardMaterial({ roughness: 0.94 });
const glazing = new T.MeshStandardMaterial({ roughness: 0.24, metalness: 0.18 });
const flat = new T.MeshBasicMaterial({ toneMapped: false });
// Keep the six faces of the physical shadow caster, but let the viewer see
// the inset membrane through its +Y face. Only the colour pass uses this material.
const roofMask = new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const shared = new Set([unit, frame, ball, clay, glazing, flat, roofMask]);
// Module-lifetime maps survive every edit, including disposal of their users.
export function sharedCanvasTexture(size, draw) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  shared.add(map);
  return map;
}
const contact = new T.MeshBasicMaterial({
  map: sharedCanvasTexture(96, (ctx) => {
    ctx.filter = 'blur(9px)';
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(20, 20, 56, 56, 9);
    ctx.fill();
  }),
  color: 0x352f26, transparent: true, opacity: 0.52, depthWrite: false, toneMapped: false,
});
shared.add(contact);

function contactShadow(group, b) {
  const [w, , d] = extent(b), { x, z } = center(b);
  // Stretch only the opaque centre. The soft edge stays 14.8 cm wide, even at 200 m.
  const plane = new T.PlaneGeometry(w + 0.296, d + 0.296, 3, 3);
  const pos = plane.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(pos.getX(i)) < w / 2) pos.setX(i, Math.sign(pos.getX(i)) * w / 2);
    if (Math.abs(pos.getY(i)) < d / 2) pos.setY(i, Math.sign(pos.getY(i)) * d / 2);
  }
  const patch = new T.Mesh(plane, contact);
  patch.userData.partId = b.id;
  patch.rotation.x = -Math.PI / 2;
  patch.position.set(x, 0.003, z);
  patch.castShadow = false;
  group.add(patch);
}

export function clear(group) {
  group.traverse((x) => {
    if (x.isInstancedMesh) x.dispose();
    if (x.geometry && !x.isSprite && !shared.has(x.geometry)) x.geometry.dispose();
    if (!x.material) return;
    for (const material of Array.isArray(x.material) ? new Set(x.material) : [x.material]) {
      if (material.map && !shared.has(material.map)) material.map.dispose();
      if (!shared.has(material)) material.dispose();
    }
  });
  group.clear();
}
export function lines(group, points, color, opacity = 1, dash = 0) {
  const material = dash
    ? new T.LineDashedMaterial({ color, dashSize: dash, gapSize: dash * 0.67 })
    : new T.LineBasicMaterial({ color });
  // Keep overlays in the same render pass as the translucent work surface.
  material.transparent = true;
  material.opacity = opacity;
  material.depthWrite = false;
  material.toneMapped = false;
  const obj = new T.LineSegments(new T.BufferGeometry().setFromPoints(points), material);
  if (dash) obj.computeLineDistances();
  group.add(obj);
  return obj;
}
export function dot(g, p, r, color) {
  const o = new T.Mesh(ball, new T.MeshBasicMaterial({ color, toneMapped: false }));
  o.position.copy(p);
  o.scale.setScalar(r);
  g.add(o);
  return o;
}
export function beam(g, a, b, r, color) {
  const v = b.clone().sub(a),
    len = v.length();
  if (len < 1e-6) return;
  const tube = new T.Mesh(new T.CylinderGeometry(r, r, len, 8), new T.MeshBasicMaterial({ color, toneMapped: false }));
  tube.position.lerpVectors(a, b, 0.5);
  tube.quaternion.setFromUnitVectors(new V(0, 1, 0), v.normalize());
  g.add(tube);
  return tube;
}
export function extent(b) {
  return [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ];
}
export function center(b) {
  return new V((b.maxX + b.minX) / 2, (b.maxY + b.minY) / 2, (b.maxZ + b.minZ) / 2);
}
export function outline(group, b, color, dash = 0, alpha = 1) {
  const pts = [],
    vertices = frame.getAttribute('position'),
    scale = new V(...extent(b)).add(new V(0.025, 0, 0.025)),
    p = center(b);
  for (let i = 0; i < vertices.count; i++)
    pts.push(new V().fromBufferAttribute(vertices, i).multiply(scale).add(p));
  return lines(group, pts, color, alpha, dash);
}
// All façade details are visual-only. Batching them keeps the model cheap to redraw while editing.
function batch(group, material, partId) {
  const instances = [];
  const box = (x, y, z, w, h, d, color) => instances.push([x, y, z, w, h, d, color]);
  box.flush = () => {
    if (!instances.length) return;
    const mesh = new T.InstancedMesh(unit, material, instances.length),
      m = new T.Matrix4(),
      c = new T.Color();
    mesh.userData.partId = partId;
    mesh.castShadow = false;
    mesh.receiveShadow = material === clay || material === glazing;
    instances.forEach(([x, y, z, w, h, d, color], i) => {
      mesh.setMatrixAt(i, m.makeScale(w, h, d).setPosition(x, y, z));
      mesh.setColorAt(i, c.set(color));
    });
    group.add(mesh);
  };
  return box;
}
// Split street runs along their long axis. Keep a clear apron around even
// oblique corners of neighboring footprints and never draw a curb through them.
function streets(group, { site, neighbors }) {
  const add = batch(group, clay);
  const sidewalk = 0.9, roadway = 4.6, reach = sidewalk + roadway;
  for (const alongX of [true, false]) {
    const half = (alongX ? site.width : site.depth) / 2;
    const edge = (alongX ? site.depth : site.width) / 2;
    const end = half + (alongX ? reach : sidewalk);
    for (const sign of [-1, 1]) {
      let runs = [[-end, end]];
      for (const n of neighbors) {
        const across = sign * (alongX ? n.z : n.x) - edge;
        const margin = (alongX ? n.depth : n.width) / 2 + 0.35;
        if (across + margin <= 0 || across - margin >= reach) continue;
        const mid = alongX ? n.x : n.z, r = (alongX ? n.width : n.depth) / 2 + 0.35;
        runs = runs.flatMap(([a, b]) => [[a, Math.min(b, mid - r)], [Math.max(a, mid + r), b]])
          .filter(([a, b]) => b > a + 0.01);
      }
      for (const [a, b] of runs) {
        const strip = (offset, span, top, color, mid = (a + b) / 2, len = b - a) => {
          const pos = sign * (edge + offset);
          add(alongX ? mid : pos, top - 0.03, alongX ? pos : mid,
            alongX ? len : span, 0.06, alongX ? span : len, color);
        };
        const corner = half + (alongX ? sidewalk : 0);
        const left = Math.max(a, -corner), right = Math.min(b, corner);
        if (left < right) {
          strip(sidewalk / 2, sidewalk, -0.01, 0xe5e1d7, (left + right) / 2, right - left);
          strip(sidewalk - 0.09, 0.18, 0.013, 0xf7f4ea, (left + right) / 2, right - left);
        }
        strip(sidewalk + roadway / 2, roadway, -0.036, 0xbec3c1);
        strip(reach - 0.075, 0.15, -0.011, 0xdddcd3);
        for (let t = a + 2; t < b - 1; t += 3.6)
          strip(sidewalk + roadway / 2, 0.075, -0.027, 0xe4e3da, t, 1.5);
      }
    }
  }
  add.flush();
}

export function buildPlate(group, scene) {
  const { width, depth } = scene.site;
  const span = Math.max(
    64,
    width * 1.2,
    depth * 1.2,
    ...scene.neighbors.map((n) => Math.max(Math.abs(n.x) + n.width, Math.abs(n.z) + n.depth) + 10)
  );
  const ground = new T.Mesh(
    new T.PlaneGeometry(span * 12, span * 12),
    new T.MeshStandardMaterial({ color: 0xfff3da, roughness: 1, transparent: true, opacity: 0.86 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.065;
  ground.receiveShadow = true;
  ground.renderOrder = -5;
  group.add(ground);
  const pad = batch(group, clay);
  pad(0, -0.04, 0, width, 0.064, depth, 0xf2eee3);
  pad.flush();
  streets(group, scene);
  const grid = [], joints = [];
  const step = span > 160 ? 10 : 5;
  for (let i = 0; i <= span; i += step) {
    for (const t of i ? [i, -i] : [0])
      grid.push(new V(t, -0.048, -span), new V(t, -0.048, span),
        new V(-span, -0.048, t), new V(span, -0.048, t));
  }
  lines(group, grid, 0x908970, 0.1);
  for (let x = 2 - width / 2; x < width / 2; x += 2)
    joints.push(new V(x, 0.001, -depth / 2), new V(x, 0.001, depth / 2));
  for (let z = 2 - depth / 2; z < depth / 2; z += 2)
    joints.push(new V(-width / 2, 0.001, z), new V(width / 2, 0.001, z));
  lines(group, joints, 0x867e67, 0.095);
  const path = [],
    corners = [];
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const x = (width * sx) / 2,
        z = (depth * sz) / 2,
        p = new V(x, 0.035, z);
      path.push(p, sx === sz ? new V(-x, 0.035, z) : new V(x, 0.035, -z));
      corners.push(p, new V(x - 0.8 * sx, 0.035, z), p, new V(x, 0.035, z - 0.8 * sz));
    }
  lines(group, path, 0x225448, 0.85, 0.65);
  for (let i = 0; i < corners.length; i += 2) beam(group, corners[i], corners[i + 1], 0.038, 0x285a50);
}

export const normal = { S: new V(0, 0, 1), N: new V(0, 0, -1), E: new V(1, 0, 0), W: new V(-1, 0, 0) };
// Only the glazing receives the state tint. The thin, unlit frame stays legible in shade.
function opening(pane, add, glass, w, project, tint) {
  const frame = project ? 0xd5ded9 : 0xede8db;
  const mix = (base) => tint ? new T.Color(base).lerp(new T.Color(tint), 0.27) : base;
  const slim = w < 1.05;
  pane(add, 0, 0, 0.018, w + 0.08, 1.96, 0.04, frame);
  pane(glass, 0, 0, 0.046, w, 1.86, 0.022, mix(project ? 0x486766 : 0x637380));
  pane(glass, 0, -0.12, 0.065, w - 0.08, 1.44, 0.022, mix(project ? 0x829f9e : 0x9caeb6));
  if (!slim) {
    pane(add, 0, 0.61, 0.081, w, 0.05, 0.026, frame);
    for (const k of w > 2.3 ? [-0.23, 0.23] : [0])
      pane(add, k * w, 0, 0.083, 0.06, 1.87, 0.038, frame);
  }
  pane(add, 0, -1, 0.072, w + (slim ? 0.08 : 0.16), 0.085, 0.144, project ? 0xe1e5db : 0xfff9ed);
}

function entrance(pane, add, glass, width, project) {
  const w = Math.min(2.4, width), frame = project ? 0xbacac6 : 0xdad4c6;
  pane(add, 0, -0.2, 0.035, w + 0.24, 2.6, 0.07, 0x485553);
  pane(glass, 0, -0.27, 0.077, w - 0.12, 2.34, 0.02, project ? 0x526f72 : 0x657781);
  for (const k of [-1, 0, 1])
    pane(add, k * w / 2, -0.24, 0.104, k ? 0.105 : 0.055, 2.48, 0.054, frame);
  pane(add, 0, 0.72, 0.11, w, 0.07, 0.035, frame);
  pane(add, 0, 1.08, 0.072, w + 0.36, 0.14, 0.146, frame);
}

function roof(add, b, coping) {
  const [w, , d] = extent(b), { x, z } = center(b), y = b.maxY;
  add(x, y - 0.21, z, w, 0.17, d, b.neighbor ? 0xd2d1c7 : 0xbcc7c5);
  const nx = Math.ceil(w / 4), nz = Math.ceil(d / 4);
  for (let i = 1; i < nx; i++)
    add(b.minX + w * i / nx, y - 0.125, z, 0.035, 0.018, d - 0.42, 0x949e99);
  for (let i = 1; i < nz; i++)
    add(x, y - 0.125, b.minZ + d * i / nz, w - 0.42, 0.018, 0.035, 0x949e99);
  // Binary fractions keep the coping exactly at maxY after Float32 instancing.
  for (const sign of [-1, 1]) {
    add(x + sign * (w / 2 - 0.08), y - 0.09375, z, 0.32, 0.1875, d + 0.16, coping);
    add(x, y - 0.09375, z + sign * (d / 2 - 0.08), w - 0.48, 0.1875, 0.32, coping);
  }
}

function facade(add, glass, b) {
  const [w, h, d] = extent(b), { x, z } = center(b);
  const n = b.neighbor, project = !n;
  const sill = project ? 0xdce3de : 0xfff9ee;
  const pier = project ? 0xb2c5c4 : 0xede6d9;
  const entranceFace = n?.face === 'S' ? 'E' : 'S';
  let measured;
  for (const [face, dir] of Object.entries(normal)) {
    const alongZ = dir.x !== 0, len = alongZ ? d : w;
    const active = face === n?.face;
    const grid = active ? bayGrid(len, n.columns) : plainGrid(len, project ? 3.3 : 3.6);
    if (active) measured = windowSize(grid);
    const side = (fn, t, y, off, span, height, depth, color) =>
      alongZ
        ? fn(x + dir.x * (w / 2 + off), y, z + t, depth, height, span, color)
        : fn(x + t, y, z + dir.z * (d / 2 + off), span, height, depth, color);
    const width = active ? measured.width : Math.min(3.1, grid.pitch * (project ? 0.82 : 0.71));
    const units = active ? n.columns : grid.bays.length;
    const columnWidth = Math.min(0.23, len / units * 0.1);
    for (let i = 0; i <= units; i++) {
      const t = len * (i / units - 0.5);
      side(add, t, b.minY + h / 2 + 0.12, 0.04, columnWidth, h - 0.68, 0.088, pier);
    }
    for (let floor = 1; floor <= b.floors; floor++) {
      const y = b.minY + (floor - 0.5) * 3;
      for (const bay of grid.bays) {
        if (bay.measured && floor >= n.fromFloor && floor <= n.toFloor) continue;
        const pane = (fn, dx, dy, ...args) => side(fn, bay.mid + dx, y + dy, ...args);
        if (b.minY === 0 && floor === 1 && face === entranceFace && bay === grid.bays[Math.floor(grid.bays.length / 2)])
          entrance(pane, add, glass, width, project);
        else opening(pane, add, glass, width, project);
      }
    }
  }
  if (b.minY === 0) add(x, 0.225, z, w + 0.08, 0.45, d + 0.08, project ? 0x738887 : 0x938f84);
  else add(x, b.minY - 0.06, z, w, 0.14, d, pier);
  for (let f = 0; f < b.floors; f++) {
    const base = b.minY + f * 3;
    if (base > 0) add(x, base + 0.035, z, w + 0.14, 0.12, d + 0.14, pier);
    add(x, base + 0.44, z, w + 0.12, 0.105, d + 0.12, sill);
  }
  roof(add, b, sill);
  return measured;
}

function windowGlyph(s, win, size, add, glass, paint, pick, tag, maxChange) {
  const side = ['W', 'E'].includes(win.face),
    n = normal[win.face];
  const { width: w, pickWidth } = size, y = (win.floor - 0.5) * 3;
  const local = (t, dy, d) =>
    new V(win.x + n.x * d + (side ? 0 : t), y + dy, win.z + n.z * d + (side ? t : 0));
  function pane(fn, dx, dy, offset, width, height, depth, color) {
    const p = local(dx, dy, offset);
    fn(p.x, p.y, p.z, side ? depth : width, height, side ? width : depth, color);
  }
  const selected = win.id === s.winId,
    color = flag(s, win)[0];
  const a = s.result.a[win.id].minutes,
    minutes = s.result[s.shown][win.id].minutes;
  const fraction = minutes / Math.max(1, s.result.before[win.id].minutes);
  opening(pane, add, glass, w, false, color);
  const ring = Math.min(0.11, w * 0.12);
  for (const sign of [-1, 1]) {
    pane(paint, sign * (w - ring) / 2, 0, 0.107, ring, 1.92, 0.024, color);
    pane(paint, 0, sign * (1.92 - ring) / 2, 0.107, w - 2 * ring, ring, 0.024, color);
  }
  const bar = w - ring * 2;
  pane(paint, 0, -0.75, 0.11, bar, 0.18, 0.024, 0x495755);
  if (fraction > 0 && !win.excluded)
    pane(paint, ((fraction - 1) * bar) / 2, -0.75, 0.13, bar * fraction, 0.11, 0.012, 0xe2b552);
  pick(local(0, 0, 0.075), side ? 0.16 : pickWidth, 2.18, side ? pickWidth : 0.16, { window: win });
  if (selected) {
    const border = Math.min(0.13, (pickWidth - w) / 2);
    for (const sign of [-1, 1]) {
      pane(paint, sign * (w + border) / 2, 0, 0.13, border, 2.16, 0.032, 0x07593e);
      pane(paint, 0, sign * 1.02, 0.13, w, 0.12, 0.032, 0x07593e);
    }
  }
  // Dense views also need a zero-delta tag ready for a hovered window.
  if (s.changed && s.overlay && !win.excluded && (minutes !== a || selected || s.result.windows.length > 24)) {
    const delta = minutes - a;
    const priority = selected ? 9 : Math.abs(delta) === maxChange ? 8 : minutes < s.scene.threshold ? 7 : 2;
    tag(
      local(0, 1.16, 0.38),
      `${signed(delta)} 分`,
      'badge ' + (delta === 0 ? 'same' : delta < 0 ? 'bad' : ''),
      { face: n, windowId: win.id, priority, delta, minutes }
    );
  }
}
const nearest = (a, b, c, d) =>
  b < c ? [b, c] : d < a ? [a, d] : Array(2).fill((Math.max(a, c) + Math.min(b, d)) / 2);

export function boundaryCue(group, scene, { kind, blockerId, targetId }, tag) {
  const color = 0xde8610;
  const mark = (a, b, r) => {
    const obj = beam(group, a, b, r, color);
    if (!obj) return;
    Object.assign(obj.material, { transparent: true, depthTest: false, depthWrite: false });
    obj.renderOrder = 22;
  };
  if (kind === 'site') {
    const x = scene.site.width / 2, z = scene.site.depth / 2;
    const edge = blockerId.at(-1), sign = 'NW'.includes(edge) ? -1 : 1;
    if ('NS'.includes(edge)) mark(new V(-x, 0.08, sign * z), new V(x, 0.08, sign * z), 0.1);
    else mark(new V(sign * x, 0.08, -z), new V(sign * x, 0.08, z), 0.1);
  } else if (kind === 'clearance') {
    const rect = id => footprint(id === 'A' ? scene.a : id === 'B' ? scene.b : scene.neighbors.find(n => n.id === id));
    const a = rect(targetId), b = rect(blockerId);
    if (blockerId === 'A') {
      for (const part of partBoxes(scene.a)) {
        const ghost = outline(group, part, color, 0.42, 0.9);
        ghost.material.depthTest = false;
        ghost.renderOrder = 21;
      }
    }
    const x = nearest(a.minX, a.maxX, b.minX, b.maxX), z = nearest(a.minZ, a.maxZ, b.minZ, b.maxZ);
    const p = new V(x[0], 0.32, z[0]), q = new V(x[1], 0.32, z[1]);
    const cap = q.clone().sub(p).normalize().cross(new V(0, 1, 0)).multiplyScalar(0.5);
    mark(p, q, 0.09);
    for (const v of [p, q]) mark(v.clone().sub(cap), v.clone().add(cap), 0.07);
    tag(p.clone().lerp(q, 0.5), '净距 0.5 m', 'measurement contact', { dy: -24, priority: 11 });
  }
}

export function buildModel(group, s, pick, tag) {
  const { scene } = s,
    building = scene[s.shown],
    parts = partBoxes(building);
  const maxChange = s.changed && s.overlay ? s.result.windows.reduce((largest, win) => {
    if (win.excluded) return largest;
    return Math.max(largest, Math.abs(s.result.b[win.id].minutes - s.result.a[win.id].minutes));
  }, 0) : 0;
  const objects = scene.neighbors
    .map((n) => ({ ...footprint(n), minY: 0, maxY: n.floors * 3, floors: n.floors, id: n.id, neighbor: n }))
    .concat(parts);
  for (const b of objects) {
    const [w, h, d] = extent(b),
      pos = center(b),
      n = b.neighbor;
    const wall = new T.MeshStandardMaterial({
      color: n ? 0xfffaf0 : b.id === 'P_TOP' ? 0xdbe2dd : 0xc0d0cc,
      roughness: 0.94,
    });
    const mesh = new T.Mesh(unit, [wall, wall, roofMask, wall, wall, wall]);
    mesh.scale.set(w, h, d);
    mesh.position.copy(pos);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    pick(pos, w, h, d, { part: b.id });
    if (b.minY === 0) contactShadow(group, b);
    const add = batch(group, clay, b.id), glass = batch(group, glazing, b.id),
      paint = batch(group, flat, b.id);
    const size = facade(add, glass, b);
    outline(group, b, n ? 0x776f5c : 0x53685e, 0, 0.33);
    if (n) {
      tag(new V(pos.x, b.maxY + 1.4, pos.z), `邻楼 ${n.id} · ${n.floors}F`, 'caption', { priority: 4 });
      for (const win of s.result.windows)
        if (win.buildingId === n.id) windowGlyph(s, win, size, add, glass, paint, pick, tag, maxChange);
    }
    add.flush();
    glass.flush();
    paint.flush();
  }
  if (building) {
    const p = parts.at(-1),
      mid = center(p);
    tag(new V(mid.x, p.maxY + 1.7, mid.z), `拟建楼 · ${p.maxY / 3}F`, 'caption project', { priority: 3 });
    const n = scene.neighbors.find((b) => b.id === s.win?.buildingId);
    if (n) {
      const nb = footprint(n),
        pb = parts[0];
      const x = nearest(nb.minX, nb.maxX, pb.minX, pb.maxX),
        z = nearest(nb.minZ, nb.maxZ, pb.minZ, pb.maxZ);
      if (x[0] === x[1]) x.fill(Math.min(nb.maxX, pb.maxX) + 0.7);
      if (z[0] === z[1]) z.fill(Math.min(nb.maxZ, pb.maxZ) + 0.7);
      const start = new V(x[0], 0.12, z[0]),
        end = new V(x[1], 0.12, z[1]);
      const tick = new V()
        .subVectors(start, end)
        .normalize()
        .cross(new V(0, 1, 0))
        .multiplyScalar(0.45);
      lines(
        group,
        [start, end, ...[start, end].flatMap((x) => [x.clone().add(tick), x.clone().sub(tick)])],
        0x274e41
      );
      tag(start.clone().lerp(end, 0.5), `净距 ${fmt(start.distanceTo(end))} m`, 'measurement', {
        priority: 3,
      });
    }
  }
  if (s.overlay && s.changed) {
    for (const p of partBoxes(scene.a)) outline(group, p, 0x294c43, 0.46, 0.86);
    const { removed, added } = diffBoxes(scene.a, scene.b);
    // Either tag can be hidden by label collision. A two-sided difference
    // describes where floor area moved, not the net change in the masthead.
    const twoSided = removed.length > 0 && added.length > 0;
    for (const [list, loss] of [
      [removed, true],
      [added, false],
    ]) {
      let most,
        largest = 0,
        total = 0;
      for (const p of list) {
        const size = extent(p),
          m2 = size.reduce((a, b) => a * b) / 3;
        total += m2;
        if (m2 > largest) {
          largest = m2;
          most = p;
        }
        const glass = new T.Mesh(
          unit,
          new T.MeshBasicMaterial({
            color: loss ? 0x3b8c7a : 0xf19b46,
            transparent: true,
            opacity: loss ? 0.25 : 0.31,
            depthWrite: false,
          })
        );
        glass.position.copy(center(p));
        glass.scale.set(...size).addScalar(0.09);
        group.add(glass);
        outline(group, p, loss ? 0x195948 : 0xbc742c, 0.36, 0.8);
      }
      if (most) {
        const anchor = center(most);
        anchor.y = most.maxY + 0.48;
        const prefix = twoSided ? (loss ? '移出 ' : '移入 ') : (loss ? '−' : '+');
        tag(anchor, `${prefix}${fmt(total)} ㎡`, 'caption ' + (loss ? 'muted' : 'added'), {
          priority: 6,
          dy: s.view === 'section' ? -67 : -10,
        });
      }
    }
  }
  return objects;
}
