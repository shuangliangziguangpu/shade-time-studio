import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Group, Matrix4, Vector3 } from 'three';
import { bayGrid, plainGrid, windowSize } from '../src/facade-layout.js';
import { analyze, preset, windows } from '../src/engine/index.js';
import { footprint } from '../src/engine/scene.js';
import { buildModel, buildPlate, clear } from '../src/model.js';

for (const [width, m] of [[18, 1], [30, 3], [200, 19]]) {
  test(`${width} m / 3 列：奇数等分、整墙对称且正中开间与引擎测点重合`, () => {
    const scene = preset();
    scene.neighbors[0].width = width;
    const grid = bayGrid(width, 3);
    assert.equal(grid.m, m);
    assert.equal(grid.bays.length, m * 3);
    assert.deepEqual(grid.bays.filter(b => b.measured).map(b => b.mid),
      windows(scene).filter(w => w.floor === 1).map(w => w.x));
    grid.bays.forEach(({ mid }, i) => {
      assert.ok(Math.abs(mid + grid.bays.at(-1 - i).mid) < 1e-10);
      assert.ok(Math.abs(mid - ((i + 0.5) * grid.pitch - width / 2)) < 1e-10);
    });
    assert.equal(windowSize(grid).width, Math.min(2.8, grid.pitch * 0.76));
  });
}
test('无监测立面铺满 56 开间，监测立面限制在 60 开间以内', () => {
  assert.equal(plainGrid(200).bays.length, 56);
  for (let count = 1; count <= 6; count++) {
    const grid = bayGrid(200, count, 1);
    assert.equal(grid.m % 2, 1);
    assert.ok(grid.bays.length <= 60);
  }
});

function model(scene) {
  const group = new Group(), picks = [], result = analyze(scene);
  const state = { scene, result, shown: 'b', winId: result.windows[0].id, win: result.windows[0] };
  const objects = buildModel(group, state, (p, w, h, d, data) =>
    picks.push({ ...data, box: new Box3().setFromCenterAndSize(p, new Vector3(w, h, d)) }), () => {});
  group.updateMatrixWorld();
  return { group, picks, objects, result };
}

test('4 m / 6 列：四个朝向的实际拾取框互不相交，逐窗对准测点', () => {
  for (const face of ['S', 'N', 'W', 'E']) {
    const scene = preset();
    Object.assign(scene.neighbors[0], { face, width: 4, depth: 4, columns: 6, refHeight: 0.5 });
    const { group, picks } = model(scene);
    const row = picks.filter(p => p.window?.floor === 1);
    assert.equal(row.length, 6);
    row.forEach(({ box, window }, i) => {
      const axis = ['N', 'S'].includes(face) ? 'x' : 'z';
      assert.ok(box.containsPoint(window));
      assert.ok(Math.abs(box.getSize(new Vector3())[axis] - 0.6) < 1e-10);
      assert.ok(row.slice(i + 1).every(p => !p.box.intersectsBox(box)));
    });
    clear(group);
  }
});

test('部分楼层受测的 200 m 立面：每层 57 扇双层玻璃，只有受测窗可拾取', () => {
  const scene = preset();
  Object.assign(scene.neighbors[0], { width: 200, floors: 12, fromFloor: 4, toFloor: 8 });
  const { group, picks } = model(scene);
  const glass = group.children.find(m => m.userData.partId === 'N1' && m.material.metalness === 0.18);
  assert.ok(glass.receiveShadow);
  const sizes = Array(12).fill(0), mat = new Matrix4();
  for (let i = 0; i < glass.count; i++) {
    glass.getMatrixAt(i, mat);
    const p = new Vector3().setFromMatrixPosition(mat);
    if (p.z > -18) sizes[Math.floor(p.y / 3)]++;
  }
  assert.deepEqual(sizes, Array(12).fill(114));
  assert.equal(picks.filter(p => p.window).length, 15);
  let disposed = false;
  glass.material.addEventListener('dispose', () => disposed = true);
  clear(group);
  assert.equal(disposed, false);
});

test('逐楼段检查所有装饰实例矩阵、投影及拾取隔离，屋顶不超高', () => {
  for (const face of ['N', 'S', 'E', 'W']) {
    const scene = preset(2);
    Object.assign(scene.neighbors[0], { face, width: 4, depth: 4, columns: 6 });
    Object.assign(scene.neighbors[1], { face, x: 120, z: -120, width: 200, depth: 200, floors: 12, toFloor: 12 });
    Object.assign(scene.b.segments[1], { n: 5, w: 2.5 });
    scene.b.segments.push({ floors: 1, n: 3, s: 2, e: 5.5, w: 12 });
    const { group, picks, objects, result } = model(scene);
    assert.equal(objects.length, 5);
    assert.equal(picks.length, objects.length + result.windows.length);
    const bodies = group.children.filter(m => m.castShadow);
    assert.equal(bodies.length, objects.length);
    assert.ok(bodies.every(m => m.isMesh && !m.isInstancedMesh));
    const mat = new Matrix4(), bounds = new Box3();
    let count = 0, shadows = 0;
    group.traverse(mesh => {
      if (!bodies.includes(mesh)) assert.equal(mesh.castShadow, false);
      if (!mesh.userData.partId && !mesh.isInstancedMesh) return;
      const b = objects.find(b => b.id === mesh.userData.partId);
      assert.ok(b);
      mesh.geometry.computeBoundingBox();
      if (!mesh.isInstancedMesh) {
        assert.equal(mesh.position.y, 0.003);
        assert.equal(b.minY, 0);
        shadows++;
      }
      for (let i = 0; i < (mesh.isInstancedMesh ? mesh.count : 1); i++) {
        if (mesh.isInstancedMesh) mesh.getMatrixAt(i, mat);
        else mat.identity();
        bounds.copy(mesh.geometry.boundingBox).applyMatrix4(mat).applyMatrix4(mesh.matrixWorld);
        assert.ok(bounds.min.x >= b.minX - 0.15 && bounds.max.x <= b.maxX + 0.15);
        assert.ok(bounds.min.z >= b.minZ - 0.15 && bounds.max.z <= b.maxZ + 0.15);
        assert.ok(bounds.min.y >= b.minY - 0.15 && bounds.max.y <= b.maxY);
        count++;
      }
    });
    assert.equal(shadows, 3);
    assert.ok(count > 10000);
    clear(group);
  }
});

test('四侧道路、路缘石、标线均避开邻楼底盘，场地无投影体', () => {
  const scene = preset();
  scene.neighbors = [[0, -15], [20, 3], [-20, -7], [10, 16]].map(([x, z], i) =>
    ({ ...scene.neighbors[0], x, z, width: 6, depth: 4, id: 'N' + (i + 1) }));
  const group = new Group(), mat = new Matrix4(), bounds = new Box3();
  buildPlate(group, scene);
  const blocked = scene.neighbors.map(footprint);
  let pieces = 0;
  group.traverse(mesh => {
    assert.equal(mesh.castShadow, false);
    if (!mesh.isInstancedMesh || mesh.count === 1) return; // Exclude the site pad.
    mesh.geometry.computeBoundingBox();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, mat);
      bounds.copy(mesh.geometry.boundingBox).applyMatrix4(mat);
      const { min, max } = bounds;
      for (const b of blocked)
        assert.ok(min.x >= b.maxX || max.x <= b.minX || min.z >= b.maxZ || max.z <= b.minZ);
      pieces++;
    }
  });
  assert.ok(pieces > 20);
  clear(group);
});
