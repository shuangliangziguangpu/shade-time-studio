import * as T from 'three';
import { partBoxes } from './engine/index.js';
import { footprint } from './engine/scene.js';
import { diffBoxes } from './engine/diff.js';
import { flag, fmt, signed } from './ui.js';

const V = T.Vector3;
const unit = new T.BoxGeometry(1, 1, 1),
  frame = new T.EdgesGeometry(unit),
  ball = new T.SphereGeometry(1, 14, 10);
const shared = new Set([unit, frame, ball]);
const clay = new T.MeshStandardMaterial({ roughness: 0.94 });
const flat = new T.MeshBasicMaterial();
export function clear(group) {
  group.traverse((x) => {
    if (x.isInstancedMesh) x.dispose();
    if (x.geometry && !shared.has(x.geometry)) x.geometry.dispose();
    if (x.material && x.material !== clay && x.material !== flat) x.material.dispose();
  });
  group.clear();
}
export function lines(group, points, color, opacity = 1, dash = 0) {
  const material = dash
    ? new T.LineDashedMaterial({ color, dashSize: dash, gapSize: dash * 0.67 })
    : new T.LineBasicMaterial({ color });
  material.transparent = opacity < 1;
  material.opacity = opacity;
  material.depthWrite = false;
  const obj = new T.LineSegments(new T.BufferGeometry().setFromPoints(points), material);
  if (dash) obj.computeLineDistances();
  group.add(obj);
  return obj;
}
export function dot(g, p, r, color) {
  const o = new T.Mesh(ball, new T.MeshBasicMaterial({ color }));
  o.position.copy(p);
  o.scale.setScalar(r);
  g.add(o);
  return o;
}
export function beam(g, a, b, r, color) {
  const v = b.clone().sub(a),
    len = v.length();
  if (len < 1e-6) return;
  const tube = new T.Mesh(new T.CylinderGeometry(r, r, len, 8), new T.MeshBasicMaterial({ color }));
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
    scale = new V(...extent(b)).addScalar(0.025),
    p = center(b);
  for (let i = 0; i < vertices.count; i++)
    pts.push(new V().fromBufferAttribute(vertices, i).multiply(scale).add(p));
  return lines(group, pts, color, alpha, dash);
}
// All façade details are visual-only. Batching them keeps the model cheap to redraw while editing.
function batch(group, material) {
  const instances = [];
  const box = (x, y, z, w, h, d, color) => instances.push([x, y, z, w, h, d, color]);
  box.flush = () => {
    if (!instances.length) return;
    const mesh = new T.InstancedMesh(unit, material, instances.length),
      m = new T.Matrix4(),
      c = new T.Color();
    mesh.receiveShadow = material === clay;
    instances.forEach(([x, y, z, w, h, d, color], i) => {
      mesh.setMatrixAt(i, m.makeScale(w, h, d).setPosition(x, y, z));
      mesh.setColorAt(i, c.set(color));
    });
    group.add(mesh);
  };
  return box;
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
    new T.MeshStandardMaterial({ color: 0xf2eee5, roughness: 1 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.065;
  ground.receiveShadow = true;
  group.add(ground);
  const pad = batch(group, clay);
  pad(0, -0.04, 0, width, 0.064, depth, 0xebe6da);
  pad.flush();
  const grid = [],
    major = [];
  for (let i = -Math.floor(span); i <= span; i += span > 160 ? 5 : 1) {
    const list = i % 5 === 0 ? major : grid;
    list.push(new V(i, 0.001, -span), new V(i, 0.001, span), new V(-span, 0.001, i), new V(span, 0.001, i));
  }
  lines(group, grid, 0x948a70, 0.115);
  lines(group, major, 0x968c72, 0.19);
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
function facade(add, b, project, activeFace) {
  const [w, h, d] = extent(b),
    { x, z } = center(b);
  const stone = project ? 0xd2d9cf : 0xfffcf4,
    sill = project ? 0xe3e4da : 0xfffcf6;
  // Slim slab reveals, roof coping, mullions and recessed strips on the non-measured faces.
  for (let f = 0; f < b.floors; f++) {
    const y = b.minY + f * 3;
    add(x, y + 0.13, z, w + 0.115, 0.2, d + 0.115, sill);
    for (const face of ['W', 'E', 'N', 'S']) {
      if (face === activeFace) continue;
      const alongZ = ['W', 'E'].includes(face),
        len = alongZ ? d : w,
        sign = ['N', 'W'].includes(face) ? -1 : 1;
      const side = (t, y, off, span, height, depth, color) =>
        alongZ
          ? add(x + sign * (w / 2 + off), y, z + t, depth, height, span, color)
          : add(x + t, y, z + sign * (d / 2 + off), span, height, depth, color);
      const count = Math.max(1, Math.min(18, Math.round((len - 1) / (project ? 3.3 : 3.9))));
      const pitch = (len - 0.95) / count;
      for (let j = 0; j < count; j++) {
        const mid = (j - (count - 1) / 2) * pitch,
          width = pitch * (project ? 0.84 : 0.64);
        side(mid, y + 1.61, 0.022, width, 1.52, 0.048, project ? 0x768e88 : 0xb9c0b9);
        side(mid, y + 1.48, 0.056, width - 0.14, 1.15, 0.035, project ? 0x9fb3ac : 0xcfd4cd);
        side(mid + 0.13, y + 1.61, 0.078, 0.064, 1.54, 0.044, stone);
        side(mid, y + 0.82, 0.094, width + 0.14, 0.095, 0.18, sill);
      }
    }
  }
  add(x, b.maxY - 0.14, z, w + 0.13, 0.19, d + 0.13, sill);
  add(x, b.maxY + 0.014, z, w - 0.44, 0.024, d - 0.44, project ? 0xcad5cb : 0xe7e6dd);
  for (const s of [-1, 1]) {
    add(x + (s * (w - 0.12)) / 2, b.maxY + 0.025, z, 0.14, 0.06, d, sill);
    add(x, b.maxY + 0.025, z + (s * (d - 0.12)) / 2, w, 0.06, 0.14, sill);
  }
}
function windowGlyph(s, win, neighbor, add, paint, pick, tag, maxChange) {
  const side = ['W', 'E'].includes(win.face),
    n = normal[win.face];
  const w = Math.min(3.65, ((side ? neighbor.depth : neighbor.width) / neighbor.columns) * 0.76),
    y = (win.floor - 0.5) * 3;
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
  pane(paint, 0, 0, 0.042, w + 0.16, 2.1, 0.08, selected ? 0x154c3a : 0x8f988a);
  pane(paint, 0, 0, 0.09, w, 1.9, 0.05, color);
  pane(add, 0, -1.02, 0.12, w + 0.16, 0.095, 0.22, 0xfbf9ef);
  for (const d of [-1, 1]) pane(add, (d * w) / 4, 0, 0.14, 0.055, 1.91, 0.064, 0xfbf7e9);
  pane(paint, 0, -0.81, 0.187, w, 0.24, 0.02, 0x5b665b);
  if (fraction > 0 && !win.excluded)
    pane(paint, ((fraction - 1) * w) / 2, -0.81, 0.203, w * fraction, 0.16, 0.023, 0xffda71);
  const mid = local(0, 0, 0.155);
  pick(mid, side ? 0.34 : w + 0.22, 2.18, side ? w + 0.22 : 0.34, { window: win });
  if (selected) {
    for (const d of [-1, 1]) {
      pane(paint, (w / 2) * d, 0, 0.24, 0.13, 2.15, 0.08, 0x07593e);
      pane(paint, 0, d * 1.03, 0.24, w + 0.18, 0.13, 0.08, 0x07593e);
    }
  }
  if (s.changed && s.overlay && !win.excluded && (minutes !== a || selected)) {
    const delta = minutes - a;
    const priority = selected ? 9 : Math.abs(delta) === maxChange ? 8 : minutes < s.scene.threshold ? 7 : 2;
    tag(
      local(0, 1.16, 0.38),
      `${signed(delta)} 分`,
      'badge ' + (delta === 0 ? 'same' : delta < 0 ? 'bad' : ''),
      { face: n, windowId: win.id, priority }
    );
  }
}
export function buildModel(group, s, pick, tag) {
  const { scene } = s,
    building = scene[s.shown],
    parts = partBoxes(building);
  const add = batch(group, clay),
    paint = batch(group, flat);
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
    const mesh = new T.Mesh(
      unit,
      new T.MeshStandardMaterial({
        color: n ? 0xfffaf0 : b.id === 'P_TOP' ? 0xe4e5d9 : 0xcdd8d0,
        roughness: 0.94,
      })
    );
    mesh.scale.set(w, h, d);
    mesh.position.copy(pos);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    pick(pos, w, h, d, { part: b.id });
    facade(add, b, !n, n?.face);
    outline(group, b, n ? 0x776f5c : 0x53685e, 0, 0.33);
    if (n) {
      tag(new V(pos.x, b.maxY + 1.4, pos.z), `邻楼 ${n.id} · ${n.floors}F`, 'caption', { priority: 4 });
      for (const win of s.result.windows)
        if (win.buildingId === n.id) windowGlyph(s, win, n, add, paint, pick, tag, maxChange);
    }
  }
  add.flush();
  paint.flush();
  if (building) {
    const p = parts.at(-1),
      mid = center(p);
    tag(new V(mid.x, p.maxY + 1.7, mid.z), `拟建楼 · ${p.maxY / 3}F`, 'caption project', { priority: 3 });
    const n = scene.neighbors.find((b) => b.id === s.win?.buildingId);
    if (n) {
      const nb = footprint(n),
        pb = parts[0];
      const nearest = (a, b, c, d) =>
        b < c ? [b, c] : d < a ? [a, d] : Array(2).fill((Math.max(a, c) + Math.min(b, d)) / 2);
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
