import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Group, Matrix4, Ray, Vector3 } from 'three';
import { analyze, partBoxes, prepareAnalysis, preset, solarOffsetMinutes, trace, windows } from '../src/engine/index.js';
import { computeSolarEnvelope } from '../src/engine/envelope.js';
import { cities, solarTerms, templateScene } from '../src/templates.js';
import { buildEnvelope } from '../src/envelope-view.js';
import { clear } from '../src/model.js';

const id = 'N1-1F-W2';
const core = { scope: id, windowMinutes: 120, centerMinute: 690 };
const heights = r => r.cells.map(c => c.capH);

test('入口高度不变量 · 10:30–12:30 低于包络 1 cm 全部直射，加高 0.5 m 出现真实命中', t => {
  const scene = preset(), win = windows(scene)[1];
  const r = computeSolarEnvelope(scene, core);
  assert.deepEqual([r.startMinute, r.endMinute, r.summary.directSamples], [630, 750, 120]);
  const covered = r.cells.filter(c => c.minX >= -2 && c.maxX <= 2 && c.minZ >= -6 && c.maxZ <= -2);
  assert.equal(covered.length, 4);
  const binding = covered.reduce((a, b) => a.capH <= b.capH ? a : b);
  const cap = binding.capH;
  const building = h => ({ x: 0, z: -4, width: 4, depth: 4, segments: [{ ...scene.b.segments[0], floors: h / 3 }] });
  const samples = reading => reading[id].blockers.slice(150, 270);
  const run = prepareAnalysis(scene, [win], 1);
  const below = cap - 0.01, above = below + 0.5;
  for (const h of [below, above]) {
    // Continuous-height analytical fixture. Public analyze() accepts whole
    // storeys only. Translating both the window and roof by 9-h preserves
    // every upward ray/roof comparison here (no other occluders).
    const raw = samples(run(building(h)));
    const translated = structuredClone(scene);
    translated.b = building(9);
    translated.neighbors[0].refHeight += 9 - h;
    assert.deepEqual(samples(analyze(translated).b), raw);
    assert.equal(raw.length, 120);
    if (h === below) assert.ok(raw.every(b => b === null));
    else {
      assert.equal(raw[binding.minute - r.startMinute], 'P_BASE');
      const hit = trace({ ...scene, b: building(h) }, 'b', win, binding.minute + 0.5).hit;
      assert.ok(Math.abs(hit.y - cap - 1e-4) < 1e-10);
      assert.ok(hit.x >= binding.minX && hit.x <= binding.maxX);
      t.diagnostic('限高 ' + cap.toFixed(6) + ' m · 低于 1 cm 遮挡 0 分，加高 0.5 m 遮挡 ' + raw.filter(Boolean).length + ' 分');
    }
  }
  // The original, untranslated scene also brackets the limit at 2 and 3 floors.
  assert.ok(samples(analyze({ ...scene, b: building(6) }).b).every(v => v === null));
  assert.ok(samples(analyze({ ...scene, b: building(9) }).b).includes('P_BASE'));
});

test('独立三维盒求交 · 每格限高等于全部建前可晒射线的最小入口高度减容差', () => {
  const scene = templateScene('T2');
  scene.neighbors[0].excluded.push(id);
  const points = windows(scene).filter(w => !w.excluded);
  for (const timeMode of ['beijing', 'trueSolar']) {
    scene.timeMode = timeMode;
    const r = computeSolarEnvelope(scene, { windowMinutes: 120, centerMinute: 540 });
    const boxes = r.cells.map(c => new Box3(new Vector3(c.minX, 0, c.minZ), new Vector3(c.maxX, 10000, c.maxZ)));
    const entry = boxes.map(() => Infinity), hit = new Vector3();
    let count = 0;
    for (const win of points) {
      const origin = new Vector3().copy(win);
      for (let m = r.startMinute; m < r.endMinute; m++) {
        const sample = trace(scene, 'before', win, m + 0.5);
        if (sample.blockerId !== null) continue;
        count++;
        const ray = new Ray(origin, sample.direction);
        for (let i = 0; i < boxes.length; i++) {
          if (ray.intersectBox(boxes[i], hit)) entry[i] = Math.min(entry[i], hit.y);
        }
      }
    }
    assert.equal(r.summary.directSamples, count);
    assert.equal(r.summary.windowCount, 20);
    for (const [i, cell] of r.cells.entries()) {
      assert.equal(cell.unconstrained, entry[i] === Infinity);
      if (cell.unconstrained) assert.equal(cell.capH, 36);
      else assert.ok(Math.abs(cell.entryH - entry[i]) < 1e-9 && Math.abs(cell.limitH - entry[i] + 1e-4) < 1e-9);
    }
  }
});

test('既有遮挡、夜间、低角、背向和排除窗均不制造限高，显示封顶不制造穿破', () => {
  const s = preset();
  const empty = result => {
    assert.equal(result.summary.directSamples, 0);
    assert.equal(result.breaches.length, 0);
    assert.ok(result.cells.every(c => c.unconstrained && c.capH === result.maxHeight));
  };
  const n = s.neighbors[0];
  s.neighbors.push({ ...n, id: 'N2', width: 12, depth: 4, z: -12 });
  empty(computeSolarEnvelope(s, { ...core, maxHeight: 3 }));
  s.neighbors.pop();
  n.face = 'N';
  empty(computeSolarEnvelope(s, core));
  n.face = 'S';
  n.excluded = [id];
  empty(computeSolarEnvelope(s, core));
  n.excluded = [];
  Object.assign(s, { start: '05:00', end: '09:00' });
  const blockers = analyze(s).before[id].blockers;
  assert.ok(['NIGHT', 'LOW', null].every(key => blockers.includes(key)));
  const r = computeSolarEnvelope(s, { scope: id, windowMinutes: 240 });
  assert.equal(r.summary.directSamples, blockers.filter(v => v === null).length);
  const standard = preset();
  assert.deepEqual(computeSolarEnvelope(standard, { maxHeight: 3 }).summary, computeSolarEnvelope(standard).summary);
});

test('穿破体块按实际分段裁切，不重复累计投影面积，退台及降层后单调减少', () => {
  const s = preset();
  let last;
  for (const n of [0, 3, 5, null]) {
    if (n === null) s.b.segments.pop();
    else s.b.segments.at(-1).n = n;
    const { breaches, summary } = computeSolarEnvelope(s);
    assert.equal(breaches.length, summary.breachCellCount);
    assert.ok(summary.breachCellCount > 0 && summary.maxExceedMeters > 0);
    assert.equal(summary.maxExceedMeters, Math.max(...breaches.map(c => c.buildingH - c.capH)));
    for (const box of summary.breachBoxes) {
      const p = partBoxes(s.b).find(p => p.id === box.partId);
      for (const a of ['X', 'Y', 'Z']) {
        assert.ok(box['min' + a] >= p['min' + a] && box['max' + a] <= p['max' + a]);
        assert.ok(box['max' + a] > box['min' + a]);
      }
    }
    if (last) {
      assert.ok(summary.breachCellCount < last.breachCellCount);
      assert.ok(summary.maxExceedMeters <= last.maxExceedMeters);
      assert.ok(summary.breachAreaSqm < last.breachAreaSqm);
    } else assert.equal(summary.breachAreaSqm, 116);
    last = summary;
  }
  s.b.segments[0].floors = 2;
  assert.equal(computeSolarEnvelope(s).breaches.length, 0);
  s.b = null;
  assert.equal(computeSolarEnvelope(s).summary.breachCellCount, 0);
});

test('同列首层已被邻楼挡住时，二层仍施加入口限高，邻楼排除受测窗后仍是遮挡物', () => {
  const s = preset(), n = s.neighbors[0];
  n.columns = 1;
  s.neighbors.push({ ...n, id: 'N2', width: 12, depth: 4, z: -12, floors: 2, toFloor: 2,
    excluded: ['N2-1F-W1', 'N2-2F-W1'] });
  const all = computeSolarEnvelope(s);
  const upper = computeSolarEnvelope(s, { scope: 'N1-2F-W1' });
  assert.equal(all.summary.windowCount, 3);
  assert.equal(all.summary.directSamples, 240);
  assert.equal(upper.summary.directSamples, 120);
  assert.deepEqual(all.cells, upper.cells);
  assert.ok(all.cells.some(c => c.windowId === 'N1-2F-W1'));
});

test('城市、日期和窗位改变高度场，整层模式只向下取整，原场景与原试算不变', () => {
  const s = preset(), original = structuredClone(s), initial = analyze(s);
  const r = computeSolarEnvelope(s), floors = computeSolarEnvelope(s, { stepMode: 'floors' });
  assert.equal(r.startMinute, Math.round(720 - solarOffsetMinutes(s) - 60));
  assert.equal(r.endMinute - r.startMinute, 120);
  assert.ok(floors.cells.every((c, i) => c.capH === Math.floor(r.cells[i].capH / 3) * 3));
  assert.deepEqual(s, original);
  assert.deepEqual(analyze(s), initial);
  const [lat, lon] = cities.哈尔滨;
  assert.notDeepEqual(heights(computeSolarEnvelope({ ...s, lat, lon })), heights(r));
  const winter = computeSolarEnvelope({ ...s, date: solarTerms.冬至 });
  const atCenter = result => result.cells.find(c => c.minX === 0 && c.minZ === 0);
  assert.ok(atCenter(winter).capH < atCenter(r).capH);
  s.neighbors[0].z -= 2;
  assert.ok(atCenter(computeSolarEnvelope(s)).capH > atCenter(r).capH);
});

test('时段钳制、真太阳时、红线边界与 900 格上限', () => {
  const s = preset();
  s.timeMode = 'trueSolar';
  for (const windowMinutes of [120, 180, 240]) {
    const r = computeSolarEnvelope(s, { windowMinutes });
    assert.deepEqual([r.startMinute, r.endMinute], [720 - windowMinutes / 2, 720 + windowMinutes / 2]);
  }
  assert.equal(computeSolarEnvelope(s, { centerMinute: 0 }).startMinute, 480);
  assert.equal(computeSolarEnvelope(s, { centerMinute: 1440 }).endMinute, 960);
  s.end = '08:40';
  for (const [width, depth] of [[30, 30], [107.2, 82.4], [200, 200]]) {
    s.site = { width, depth };
    const r = computeSolarEnvelope(s);
    assert.deepEqual([r.startMinute, r.endMinute], [480, 520]);
    assert.equal(r.cells.length, r.cols * r.rows);
    assert.ok(r.cells.length <= 900 && Number.isInteger(r.cellW * 2));
    assert.deepEqual([r.cells.at(-1).maxX, r.cells.at(-1).maxZ], [width / 2, depth / 2]);
  }
});

test('288 窗 × 240 个中点 × 900 格完整试算', t => {
  const s = preset();
  s.site = { width: 30, depth: 30 };
  s.neighbors = Array.from({ length: 4 }, (_, i) => ({ ...s.neighbors[0], id: 'N' + (i + 1),
    x: (i - 1.5) * 20, floors: 12, toFloor: 12, columns: 6 }));
  const start = performance.now(), r = computeSolarEnvelope(s, { windowMinutes: 240 });
  t.diagnostic('288 窗包络 · ' + (performance.now() - start).toFixed(2) + ' ms');
  assert.deepEqual([r.cells.length, r.summary.windowCount, r.summary.directSamples], [900, 288, 69120]);
});

test('包络与削切仅两组实例，红色体块矩阵与裁切盒一致，所有图元禁写深度且不投影', () => {
  const group = new Group(), r = computeSolarEnvelope(preset());
  const cutGroup = buildEnvelope(group, r);
  const meshes = [], wires = [];
  group.traverse(obj => {
    if (!obj.material) return;
    assert.equal(obj.castShadow, false);
    assert.equal(obj.material.depthWrite, false);
    assert.equal(obj.material.transparent, true);
    if (obj.isMesh) {
      assert.equal(obj.isInstancedMesh, true);
      meshes.push(obj);
    } else if (obj.isLineSegments) wires.push(obj);
  });
  assert.equal(meshes.length, 2);
  assert.equal(wires.length, 2);
  const [shell, cuts] = meshes;
  assert.ok(shell.count >= r.cells.length - r.summary.unconstrainedCount);
  assert.equal(cuts.parent, cutGroup);
  assert.equal(cuts.material.color.getHex(), 0xcc4523);
  assert.equal(cuts.count, r.summary.breachBoxes.length);
  const transform = new Matrix4();
  cuts.geometry.computeBoundingBox();
  for (const [i, b] of r.summary.breachBoxes.entries()) {
    cuts.getMatrixAt(i, transform);
    const box = cuts.geometry.boundingBox.clone().applyMatrix4(transform);
    assert.ok(box.min.distanceTo(new Vector3(b.minX, b.minY, b.minZ)) < 1e-5);
    assert.ok(box.max.distanceTo(new Vector3(b.maxX, b.maxY, b.maxZ)) < 1e-5);
  }
  clear(group);
  buildEnvelope(group, computeSolarEnvelope(preset(3)));
  assert.equal(group.children.length, 0);
});
