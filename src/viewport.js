import * as T from 'three';
import { OrbitControls } from '/lib/OrbitControls.js';
import { partBoxes } from './engine/index.js';
import { footprint } from './engine/scene.js';
import { clear, buildPlate, buildModel, center, boundaryCue } from './model.js';
import { solarFan, mainRay, edgeRays, sunOrb, sunPath } from './solar-view.js';
import { changeField, constrainField, constrainMove } from './edit-limits.js';
import { icon, fmt } from './ui.js';

const V = T.Vector3;
const top = new V(0, 1, 0);
const axes = { n: new V(0, 0, 1), s: new V(0, 0, -1), e: new V(-1, 0, 0), w: new V(1, 0, 0), floors: top };
const arrowName = { n: '北', s: '南', e: '东', w: '西' };
// Try the nearest screen-space slots first. Never move the 3D anchor or the picking geometry.
const handleSlots = [[0, 28], [0, -28], [0, 56], [0, -56]];
const badgeSlots = [
  [0, -12], [0, -23], [-16, -12], [16, -12], [-28, 0], [28, 0], [0, -36], [0, 23],
  [28, -23], [-28, -23], [28, 23], [-28, 23], [-46, -8], [46, -8], [0, 40], [0, -48],
];

export function createViewport(canvas, labels, { edit, select, toggleWindow, beginEdit }) {
  const renderer = new T.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.48;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene();
  scene.fog = new T.FogExp2(0xf6f4ec, 0.0025);
  const plate = new T.Group(),
    model = new T.Group(),
    sunTrack = new T.Group(),
    orb = sunOrb(),
    fan = new T.Group(),
    instant = new T.Group();
  const sky = new T.HemisphereLight(0xf8fbff, 0xe9e0d0, 1.24);
  const stage = document.querySelector('#stage');
  const dawn = new T.Color(0xffbd78), noon = new T.Color(0xfffbf2);
  const haze = new T.Color(0xffdfbc), clearSky = new T.Color(0xe0ebed);
  const sun = new T.DirectionalLight(0xfff6df, 1.72);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.00014;
  sun.shadow.normalBias = 0.025;
  const rim = new T.DirectionalLight(0xecf5ff, 0.52);
  rim.position.set(8, 15, -25);
  scene.add(plate, model, sunTrack, orb.group, fan, instant, sky, sun, sun.target, rim);
  const envelopeGroup = new T.Group();
  let envelopeCuts;
  envelopeGroup.visible = false;
  scene.add(envelopeGroup);
  const caster = new T.Raycaster(),
    pointer = new T.Vector2();
  const needle = document.querySelector('#needle'),
    scale = document.querySelector('#scale');
  let camera,
    control,
    s,
    objects = [],
    picks = [],
    drag = null,
    pending = 0,
    flight = 0,
    down = null,
    span = 1,
    space = 1,
    radius = 28,
    edgeReach = 0,
    unit = 1;
  let width = 1,
    height = 1,
    auto = true,
    hoveredWindow = null,
    oldPlate = '',
    oldTrack = '',
    oldComposition = '',
    oldView = '';
  const tagList = [];
  function addTag(layer) {
    return (point, text, cls, options = {}) => {
      const el = document.createElement(options.handle ? 'button' : 'div');
      el.className = 'tag ' + cls;
      if (options.windowId) el.dataset.windowId = options.windowId;
      el.textContent = text;
      labels.append(el);
      tagList.push({ el, point, text, layer, priority: 0, ...options });
      return el;
    };
  }
  function removeTags(layer) {
    for (let i = tagList.length - 1; i >= 0; i--) {
      if (tagList[i].layer === layer) {
        tagList[i].el.remove();
        tagList.splice(i, 1);
      }
    }
  }
  function screen(point) {
    const v = point.clone().project(camera);
    return new V((1 + v.x) * 0.5 * width, (1 - v.y) * 0.5 * height, v.z);
  }
  function positionLabels() {
    const placed = [];
    const bar = s.envelope && document.getElementById('envelope-bar');
    if (bar) for (const node of [bar, document.getElementById('navrose'), document.getElementById('tip')]) {
      placed.push([node.offsetLeft, node.offsetTop, node.offsetLeft + node.offsetWidth, node.offsetTop + node.offsetHeight]);
    }
    const overlay = document.querySelector('#evidence');
    if (!overlay.hidden && overlay.offsetWidth)
      placed.push([
        overlay.offsetLeft - 4,
        overlay.offsetTop - 3,
        overlay.offsetLeft + overlay.offsetWidth + 4,
        overlay.offsetTop + overlay.offsetHeight + 4,
      ]);
    const look = camera.getWorldDirection(new V());
    // Reserve the actual projected selection frame, including its outline thickness.
    const focus = picks.find((p) => p.window?.id === s.winId)?.bounds;
    const frame = new T.Box2();
    if (focus && s.overlay && s.changed) {
      for (const x of [focus.min.x, focus.max.x])
        for (const y of [focus.min.y, focus.max.y])
          for (const z of [focus.min.z, focus.max.z]) frame.expandByPoint(screen(new V(x, y, z)));
      frame.expandByScalar(3);
    }
    const dense = s.result.windows.length > 9;
    for (const t of tagList) {
      if (t.suppressed || (t.layer === 'sun' && (!sunTrack.visible || (s.fan && s.win)))) {
        t.el.style.visibility = 'hidden';
        continue;
      }
      const v = screen(t.point);
      let x = v.x + (t.dx || 0), y = v.y + (t.dy || 0);
      if (!t.width) {
        t.width = t.el.offsetWidth;
        t.height = t.el.offsetHeight;
      }
      const hw = t.width / 2, hh = t.height / 2;
      const gap = t.windowId && dense ? 5 : 1;
      function fits(cx, cy) {
        if (cx - hw < 1 || cx + hw > width || cy - hh < 52 || cy + hh > height - 6) return false;
        if (t.windowId && cx + hw > frame.min.x && cx - hw < frame.max.x &&
            cy + hh > frame.min.y && cy - hh < frame.max.y) return false;
        return !placed.some(([left, top, right, bottom]) =>
          cx + hw + gap > left && cx - hw - gap < right && cy + hh + gap > top && cy - hh - gap < bottom);
      }
      let visible = Math.abs(v.z) <= 1 && (t.pinned || !t.face || t.face.dot(look) <= -0.03);
      if (visible && !fits(x, y)) {
        // Keep small scenes readable; in a dense view only important badges can seek a nearby slot.
        const important = t.windowId && (!dense || t.priority >= 7 || t.windowId === hoveredWindow || t.summary);
        const offsets = t.handle ? handleSlots : important || t.endpoint ? badgeSlots : [];
        let slot = offsets.find(([dx, dy]) => fits(x + dx, y + dy));
        if (!slot && bar && t.handle) {
          // Slide only the handle label to a nearby free edge of the panel.
          slot = [[0, bar.offsetTop - hh - 5 - y], [0, bar.offsetTop + bar.offsetHeight + hh + 5 - y],
            [bar.offsetLeft + bar.offsetWidth + hw + 5 - x, 0]]
            .sort((a, b) => Math.hypot(...a) - Math.hypot(...b))
            .find(([dx, dy]) => fits(x + dx, y + dy));
        }
        if (slot) {
          x += slot[0];
          y += slot[1];
        } else visible = !!t.handle && x >= hw && x + hw <= width && y >= 52 + hh && y + hh <= height;
      }
      t.el.style.visibility = visible ? 'visible' : 'hidden';
      if (!visible) continue;
      const l = x - hw, r = x + hw, u = y - hh, b = y + hh;
      if (t.arrow) {
        const d = screen(t.point.clone().add(t.arrow)).sub(v);
        t.el.querySelector('svg').style.transform = `rotate(${Math.atan2(d.y, d.x)}rad)`;
      }
      t.el.style.transform = `translate(${l.toFixed(1)}px,${u.toFixed(1)}px)`;
      placed.push([l, u, r, b]);
    }
    const target = control.target,
      north = screen(target.clone().add(new V(0, 0, -1))).sub(screen(target));
    needle.style.transform = `rotate(${Math.atan2(north.x, -north.y)}rad)`;
    const right = new V().setFromMatrixColumn(camera.matrixWorld, 0);
    unit = screen(target.clone().add(right)).distanceTo(screen(target));
    const meters = [0.1, 0.5, 1, 2, 5, 10, 20, 50, 100, 200].find((m) => m * unit >= 40) || 500;
    scale.textContent = meters + ' m';
    scale.style.width = meters * unit + 'px';
  }
  function draw() {
    // At 500 m a fixed 10 cm near plane loses the centimetres separating
    // the glazing and frame. Scale depth precision without changing the view.
    if (camera.isPerspectiveCamera) {
      const near = T.MathUtils.clamp(camera.position.distanceTo(control.target) * 0.03, 0.1, 50);
      if (camera.near !== near) {
        camera.near = near;
        camera.updateProjectionMatrix();
      }
    }
    renderer.render(scene, camera);
  }
  function render() {
    pending = 0;
    draw();
    positionLabels();
  }
  function queue() {
    if (!pending && camera) pending = requestAnimationFrame(render);
  }
  function targetBounds() {
    const bounds = new T.Box3();
    const all = [
      ...s.scene.neighbors.map((n) => ({ ...footprint(n), minY: 0, maxY: n.floors * 3 })),
      ...partBoxes(s.scene.a),
      ...partBoxes(s.scene.b),
    ];
    if (!all.length || s.view === 'plan')
      all.push({ ...footprint({ x: 0, z: 0, ...s.scene.site }), minY: 0, maxY: 1 });
    for (const o of all) {
      bounds.expandByPoint(new V(o.minX, o.minY, o.minZ));
      bounds.expandByPoint(new V(o.maxX, o.maxY, o.maxZ));
    }
    return bounds;
  }
  function frameScene() {
    if (!s) return;
    cancelAnimationFrame(flight);
    const box = targetBounds(),
      dims = box.getSize(new V()),
      center = box.getCenter(new V());
    const projection = s.view === 'section';
    const eye = projection
      ? new V(1, 0, 0)
      : s.view === 'plan'
        ? new V(0.001, 1, 0.24).normalize()
        : new V(1, 0.64, 0.42).normalize();
    const right = top.clone().cross(eye).normalize(),
      up = eye.clone().cross(right).normalize();
    const wide =
      innerWidth > 1040 &&
      height > 430 &&
      document.querySelector('#evidence').offsetWidth > 0 &&
      !document.querySelector('#evidence').classList.contains('folded') &&
      !!s.win;
    const freeWidth = width - (wide ? Math.min(width * 0.23, 206) : 0);
    const marginTop = height > 500 ? 68 : 50;
    const freeHeight = height - marginTop - 36;
    const points = [];
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) points.push(new V(x, y, z).sub(center));
    const scaleView = projection ? 0.75 : s.view === 'plan' ? 0.85 : 0.9;
    const fieldOfView = 22;
    const aspect = width / height,
      t = Math.tan(T.MathUtils.degToRad(fieldOfView) * 0.5);
    const h = Math.max(0.05, (freeHeight / height) * scaleView),
      w = Math.max(0.05, (freeWidth / height) * scaleView);
    let distance = Math.max(
      ...points.map((p) => p.dot(eye) + Math.max(Math.abs(p.dot(right)) / w, Math.abs(p.dot(up)) / h) / t)
    );
    distance = Math.max(distance, 15);
    span = projection ? Math.max(dims.z / w, dims.y / h) : 2 * distance * t;
    if (!camera || !!camera.isOrthographicCamera !== projection) {
      control?.dispose();
      camera = projection
        ? new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 8000)
        : new T.PerspectiveCamera(fieldOfView, aspect, 0.1, 8000);
      control = new OrbitControls(camera, canvas);
      control.maxPolarAngle = Math.PI * 0.492;
      control.minDistance = 3;
      control.maxDistance = 4800;
      control.addEventListener('change', queue);
      control.addEventListener('start', () => {
        cancelAnimationFrame(flight);
        auto = false;
      });
    }
    camera.zoom = 1;
    control.enableRotate = !projection;
    if (projection) {
      camera.left = (-span * aspect) / 2;
      camera.right = -camera.left;
      camera.top = span / 2;
      camera.bottom = -span / 2;
    } else camera.aspect = aspect;
    const offsetX = -(width - freeWidth) / 2,
      offsetY = s.view === 'oblique' ? -height * 0.038 : (marginTop - 36) / 2;
    camera.setViewOffset(width, height, -offsetX, -offsetY, width, height);
    control.target.copy(center);
    camera.position.copy(center).addScaledVector(eye, distance);
    camera.lookAt(center);
    control.update();
    camera.updateMatrixWorld();
    scene.fog.density = 0.19 / distance;
    auto = true;
    oldView = s.view;
    queue();
  }
  // Only the explicit whole-day command includes graphical aids in the camera fit.
  function frameSun() {
    cancelAnimationFrame(flight);
    auto = false;
    const box = targetBounds(), target = box.getCenter(new V());
    const start = control.target.clone(), from = camera.position.clone().sub(start);
    const eye = s.view === 'plan' ? from.clone().normalize() : new V(0.58, 0.66, s.scene.lat < 0 ? 1 : -1).normalize();
    const right = top.clone().cross(eye).normalize(), up = eye.clone().cross(right);
    const panel = document.querySelector('#evidence');
    const reserve = panel.offsetWidth ? Math.min(width * 0.4, panel.offsetWidth + 22) : 0;
    const tools = document.querySelector('#views');
    const head = tools.offsetTop + tools.offsetHeight + 12, foot = 35;
    const tan = Math.tan(T.MathUtils.degToRad(camera.fov / 2));
    const w = Math.max(0.1, (width - reserve - 40) / height) * tan;
    const h = Math.max(0.1, (height - head - foot) / height) * tan;
    // Fit the arc and ring themselves. A 3D bounding box wastes much of the
    // viewport on empty corners, particularly in a low oblique view.
    const fit = new T.Box2();
    function include(p) {
      p.sub(target);
      const x = p.dot(right), y = p.dot(up), z = p.dot(eye);
      fit.min.x = Math.min(fit.min.x, x - w * z);
      fit.max.x = Math.max(fit.max.x, x + w * z);
      fit.min.y = Math.min(fit.min.y, y - h * z);
      fit.max.y = Math.max(fit.max.y, y + h * z);
    }
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) include(new V(x, y, z));
    sunTrack.traverse(obj => {
      if (!obj.isLineSegments) return;
      const points = obj.geometry.attributes.position;
      for (let i = 0; i < points.count; i++) include(new V().fromBufferAttribute(points, i));
    });
    const mid = fit.getCenter(new T.Vector2()), size = fit.getSize(new T.Vector2());
    target.addScaledVector(right, mid.x).addScaledVector(up, mid.y);
    const distance = 0.54 * Math.max(size.x / w, size.y / h);
    const a = new T.Spherical().setFromVector3(from), b = new T.Spherical().setFromVector3(eye);
    const turn = Math.atan2(Math.sin(b.theta - a.theta), Math.cos(b.theta - a.theta));
    const ox = camera.view?.enabled ? camera.view.offsetX : 0;
    const oy = camera.view?.enabled ? camera.view.offsetY : 0;
    const now = performance.now();
    function animate(time) {
      const t = T.MathUtils.smoothstep(time - now, 0, 450);
      control.target.lerpVectors(start, target, t);
      camera.position.setFromSphericalCoords(T.MathUtils.lerp(a.radius, distance, t),
        T.MathUtils.lerp(a.phi, b.phi, t), a.theta + t * turn).add(control.target);
      camera.setViewOffset(width, height, T.MathUtils.lerp(ox, reserve / 2, t),
        T.MathUtils.lerp(oy, (foot - head) / 2, t), width, height);
      scene.fog.density = 0.19 / camera.position.distanceTo(control.target);
      control.update();
      queue();
      if (t < 1) flight = requestAnimationFrame(animate);
    }
    flight = requestAnimationFrame(animate);
  }
  function resize() {
    cancelAnimationFrame(flight);
    width = Math.max(1, canvas.clientWidth);
    height = Math.max(1, canvas.clientHeight);
    renderer.setSize(width, height, false);
    if (auto || !camera) frameScene();
    else {
      camera.clearViewOffset();
      if (camera.isOrthographicCamera) {
        camera.left = (-span * width) / height / 2;
        camera.right = -camera.left;
      } else camera.aspect = width / height;
      camera.updateProjectionMatrix();
      queue();
    }
  }
  new ResizeObserver(() => {
    if (canvas.clientWidth !== width || canvas.clientHeight !== height) resize();
  }).observe(canvas);
  new ResizeObserver(queue).observe(document.querySelector('#evidence'));
  function pick(pos, w, h, d, data) {
    const bounds = new T.Box3().setFromCenterAndSize(pos, new V(w, h, d));
    picks.push({ bounds, ...data });
  }
  function rayFromEvent(e) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - rect.left) / width) * 2 - 1, 1 - ((e.clientY - rect.top) / height) * 2);
    caster.setFromCamera(pointer, camera);
    return caster.ray;
  }
  function hitAt(e) {
    const ray = rayFromEvent(e),
      p = new V();
    let nearest = Infinity,
      object;
    for (const pick of picks) {
      if (!ray.intersectBox(pick.bounds, p)) continue;
      const dist = ray.origin.distanceToSquared(p);
      if (dist < nearest) {
        nearest = dist;
        object = pick;
      }
    }
    return object;
  }
  function choose(p) {
    if (!p) return;
    if (p.window) {
      select(p.window.buildingId, p.window.id);
    } else if (p.part) {
      const w = s.result.windows.find((w) => w.buildingId === p.part);
      select(p.part, w?.id, true);
    }
  }
  function handles() {
    const el = addTag('model');
    const part = objects.find((p) => p.id === s.selection);
    if (s.previewing || !part || s.shown !== 'b') return;
    const { showHandles } = s;
    const b = part.neighbor ?? s.scene.b,
      mid = center(part);
    const create = (point, key, title, caption = '', dx = 0, dy = 0) => {
      const axis = axes[key];
      const btn = el(point, '', 'gizmo', { handle: key, arrow: axis, priority: 10, dx, dy });
      btn.dataset.handle = key;
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.innerHTML = icon(key === 'move' ? 'move' : 'arrow') + caption;
      btn.addEventListener('pointerdown', (event) => beginDrag(event, key, part, point));
    };
    if ((!part.neighbor || showHandles) && s.view !== 'section') {
      create(
        new V(b.x + b.width / 2 + 0.15, 0.35, b.z),
        'move',
        part.neighbor ? '平移邻楼' : '平移拟建楼',
        '',
        0,
        10
      );
    }
    const partIndex = partBoxes(s.scene.b).findIndex((p) => p.id === part.id);
    if (partIndex > 0) {
      for (const [key, x, z] of [
        ['n', mid.x, part.minZ],
        ['s', mid.x, part.maxZ],
        ['w', part.minX, mid.z],
        ['e', part.maxX, mid.z],
      ]) {
        if ((!showHandles && key !== 'n') || (s.view === 'section' && ['e', 'w'].includes(key))) continue;
        const name = arrowName[key];
        create(
          new V(x, mid.y, z),
          key,
          `${name}侧退台`,
          key === 'n' ? `北退 ${fmt(b.segments[partIndex].n)} m` : name,
          0,
          s.view === 'section' ? 22 : 0
        );
      }
    }
    if (showHandles && s.view !== 'plan')
      create(new V(mid.x, part.maxY + 0.36, mid.z), 'floors', '上下拖动调整层数', '层数', 0, -19);
  }
  const onGround = (e) => rayFromEvent(e).intersectPlane(new T.Plane(top, 0), new V());
  function beginDrag(e, key, part, anchor) {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    e.stopPropagation();
    beginEdit();
    part = objects.find(p => p.id === part.id);
    if (!part) return;
    const neighbor = part.neighbor,
      base = neighbor ?? s.scene.b;
    const index = neighbor
      ? s.scene.neighbors.indexOf(neighbor)
      : partBoxes(base).findIndex((p) => p.id === part.id);
    const value = neighbor ? neighbor.floors : base.segments[index]?.[key];
    const projected = key === 'move' ? null : screen(anchor.clone().add(axes[key])).sub(screen(anchor));
    const start = onGround(e);
    if (key === 'move' && !start) return;
    drag = {
      id: e.pointerId,
      key,
      base,
      neighbor,
      index,
      value,
      start,
      x: e.clientX,
      y: e.clientY,
      projected,
    };
    control.enabled = false;
    canvas.setPointerCapture(e.pointerId);
  }
  function move(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const { key, base, neighbor, index, value, start, x, y, projected } = drag;
    const step = e.shiftKey ? 0.1 : 0.5;
    if (key === 'move') {
      const ground = onGround(e);
      if (!ground) return;
      const diff = ground.sub(start);
      const targetId = neighbor?.id ?? 'B';
      const current = neighbor ? s.scene.neighbors[index] : s.scene.b;
      const { x, z, reason } = constrainMove(s.scene, targetId, current,
        { x: base.x + diff.x, z: base.z + diff.z }, step);
      edit(d => Object.assign(neighbor ? d.neighbors[index] : d.b, { x, z }),
        { coarse: true, limit: reason && { ...reason, targetId } });
    } else {
      const length = projected.x ** 2 + projected.y ** 2;
      if (length < 0.001) return;
      const delta = ((e.clientX - x) * projected.x + (e.clientY - y) * projected.y) / length;
      const path = neighbor ? `neighbors.${index}.floors` : `b.segments.${index}.${key}`;
      const desired = value + (key === 'floors' ? Math.round(delta / 3) : delta);
      const next = constrainField(s.scene, path, desired, step);
      edit(d => changeField(d, path, next.value), {
        coarse: true,
        limit: next.reason && { ...next.reason, targetId: neighbor?.id ?? 'B', path, value: next.value },
      });
    }
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY };
      const hit = hitAt(e);
      if (!s.previewing && s.view === 'plan' && hit?.part && s.shown === 'b') {
        choose(hit);
        const part = objects.find((p) => p.id === hit.part);
        if (part) beginDrag(e, 'move', part, center(part));
      }
    },
    true
  );
  function groupBadges() {
    const columns = new Map();
    for (const t of tagList) {
      if (!t.windowId) continue;
      t.pinned = t.windowId === s.winId || t.windowId === hoveredWindow;
      t.suppressed = !t.pinned && (s.compact || !t.delta);
      t.summary = false;
      if (t.el.textContent !== t.text) {
        t.el.textContent = t.text;
        t.width = 0;
      }
      if (!s.compact || t.pinned || !t.delta) continue;
      const column = t.windowId.replace(/-\d+F-/, '-');
      if (!columns.has(column)) columns.set(column, []);
      columns.get(column).push(t);
    }
    for (const rows of columns.values()) {
      // Largest loss first, then the least remaining sunlight. Selection and
      // hover have individual tags and are not counted twice in the summary.
      rows.sort((a, b) => a.delta - b.delta || a.minutes - b.minutes || a.windowId.localeCompare(b.windowId));
      const first = rows[0];
      first.suppressed = false;
      first.summary = true;
      if (rows.length > 1) {
        first.el.textContent = first.text + ' ×' + rows.length;
        first.width = 0;
      }
    }
  }
  function sortLabels() {
    const rank = (t) => t.windowId && t.windowId === hoveredWindow ? Math.max(8.5, t.priority) : t.priority;
    // An explicit tie-break restores the original collision winners after hover.
    tagList.sort((a, b) => rank(b) - rank(a) || (a.windowId ?? '').localeCompare(b.windowId ?? ''));
  }
  function hoverWindow(id) {
    if (hoveredWindow === id) return;
    hoveredWindow = id;
    if (s.result.windows.length > 24) groupBadges();
    sortLabels();
    queue();
  }
  canvas.addEventListener('pointerleave', () => hoverWindow(null));
  canvas.addEventListener('pointermove', (e) => {
    if (drag) move(e);
    else if (!e.buttons) {
      const hit = hitAt(e);
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      hoverWindow(hit?.window?.id ?? null);
    }
  });
  function stop(e) {
    if (drag) {
      drag = null;
      control.enabled = true;
      edit(() => {});
    } else if (down && e.type === 'pointerup' && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5)
      choose(hitAt(e));
    down = null;
  }
  for (const key of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(key, stop);
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const w = hitAt(e)?.window;
    if (w) toggleWindow(w.id);
  });
  function tick(state) {
    s = state;
    clear(instant);
    removeTags('instant');
    const v = s.ray.direction;
    const light = T.MathUtils.smoothstep(s.ray.altitude, 0, Math.PI / 4);
    sun.color.copy(dawn).lerp(noon, light);
    sun.intensity = 3.55 * T.MathUtils.smoothstep(s.ray.altitude, 0, 0.14);
    scene.fog.color.copy(haze).lerp(clearSky, light);
    stage.style.setProperty('--sky', scene.fog.color.getStyle());
    sun.position.copy(sun.target.position).addScaledVector(v, space * 2);
    orb.update(s, radius);
    mainRay(instant, s, objects, addTag('instant'), radius);
    edgeReach = edgeRays(instant, s, addTag('instant')) ?? 0;
    if (s.limit && !s.previewing) boundaryCue(instant, s.scene, s.limit, addTag('instant'));
    sortLabels();
    queue();
  }
  function syncSun() {
    // Edits can change the physical extent without resetting the user's camera.
    const bounds = targetBounds();
    space = Math.max(40, bounds.getSize(new V()).length() * 1.2);
    bounds.getCenter(sun.target.position);
    sun.shadow.camera.left = sun.shadow.camera.bottom = -space;
    sun.shadow.camera.top = sun.shadow.camera.right = space;
    sun.shadow.camera.far = space * 6;
    sun.shadow.camera.updateProjectionMatrix();
    radius = T.MathUtils.clamp(space * 0.6, 28, 140);
    const { date, lat, lon, timeMode, start, end } = s.scene;
    const key = JSON.stringify([date, lat, lon, timeMode, start, end,
      s.winId, s.win?.x, s.win?.y, s.win?.z, radius]);
    sunTrack.visible = s.sunpath && s.view !== 'section';
    if (key === oldTrack) return;
    cancelAnimationFrame(flight);
    clear(sunTrack);
    removeTags('sun');
    sunPath(sunTrack, s, addTag('sun'), radius);
    oldTrack = key;
  }
  function sync(state) {
    s = state;
    envelopeGroup.visible = s.envelope && s.view !== 'section' && !s.winterPreview;
    if (envelopeCuts) envelopeCuts.visible = s.shown === 'b';
    const nextPlate = JSON.stringify([
      s.scene.site,
      s.scene.neighbors.map((n) => [n.x, n.z, n.width, n.depth]),
    ]);
    if (oldPlate !== nextPlate) {
      clear(plate);
      buildPlate(plate, s.scene);
      oldPlate = nextPlate;
    }
    const layout = s.scene.neighbors.map((n) => n.id).join() + Boolean(s.scene.b);
    if (!camera) resize();
    if (oldView !== s.view || layout !== oldComposition) {
      frameScene();
      oldComposition = layout;
    }
    clear(model);
    clear(fan);
    removeTags('model');
    removeTags('fan');
    picks = [];
    objects = buildModel(model, s, pick, addTag('model'));
    if (s.result.windows.length > 24) groupBadges();
    syncSun();
    solarFan(fan, s, addTag('fan'), radius);
    handles();
    tick(s);
  }
  function reset(state) {
    s = state;
    frameScene();
    tick(s);
  }
  function setEnvelope(build) {
    clear(envelopeGroup);
    envelopeGroup.visible = Boolean(build);
    envelopeCuts = build?.(envelopeGroup);
    if (envelopeCuts) envelopeCuts.visible = s.shown === 'b';
    queue();
  }
  // Switching to a section replaces the perspective camera and its controls.
  // Retain the actual orbit, zoom and view offset, including a user-adjusted view.
  function rememberView() {
    const saved = camera.clone(), target = control.target.clone();
    const automatic = auto, density = scene.fog.density, savedSpan = span;
    const size = [width, height];
    return () => {
      cancelAnimationFrame(flight);
      // A different number of timeline rows can resize the stage. Settle it
      // before copying the camera so the observer won't clear its view offset.
      if (canvas.clientWidth !== width || canvas.clientHeight !== height) resize();
      camera.copy(saved);
      control.target.copy(target);
      control.update();
      auto = automatic;
      span = savedSpan;
      scene.fog.density = density;
      if (width !== size[0] || height !== size[1]) resize();
      queue();
    };
  }
  function focus(w) {
    cancelAnimationFrame(flight);
    const target = new V(w.x, w.y, w.z);
    const offset = camera.position.clone().sub(control.target).normalize();
    let distance = Math.min(32, camera.position.distanceTo(control.target));
    if (s.view === 'oblique')
      offset
        .set(...{ S: [0.56, 0.36, 1], N: [0.56, 0.36, -1], E: [1, 0.36, 0.56], W: [-1, 0.36, 0.56] }[w.face])
        .normalize();
    if (s.edgeEvidence?.windowId === w.id && s.view === 'oblique') {
      // Fit the actual endpoint hits. Reserve the same near-field span when
      // a change removes the hit, so small setbacks don't jump the camera.
      offset.setY(1.2).normalize();
      const right = top.clone().cross(offset).normalize(), up = offset.clone().cross(right);
      const half = s.ray.direction.clone().multiplyScalar(Math.max(21, edgeReach) / 2);
      target.add(half);
      const extent = Math.max((Math.abs(half.dot(right)) + 1) / camera.aspect, Math.abs(half.dot(up)) + 1);
      const slope = Math.tan(T.MathUtils.degToRad(camera.fov / 2));
      distance = Math.max(44, Math.abs(half.dot(offset)) + extent / (0.76 * slope));
    }
    camera.position.copy(target).addScaledVector(offset, distance);
    control.target.copy(target);
    control.update();
    auto = false;
    queue();
  }
  function capture() {
    const ratio = renderer.getPixelRatio();
    try {
      renderer.setPixelRatio(Math.min(3, Math.max(ratio, 1800 / width), 4096 / Math.max(width, height)));
      draw();
      return canvas.toDataURL('image/png');
    } finally {
      renderer.setPixelRatio(ratio);
      queue();
    }
  }
  return { sync, tick, reset, focus, frameSun, capture, rememberView, setEnvelope };
}
