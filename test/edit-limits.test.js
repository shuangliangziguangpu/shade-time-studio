import test from 'node:test';
import assert from 'node:assert/strict';
import { clearance, partBoxes, preset, validate } from '../src/engine/scene.js';
import {
  canMerge, changeField, constrainField, constrainMove, limitsForField, proportionWarning,
} from '../src/edit-limits.js';
import { createEditHistory } from '../src/edit-history.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 0.000003, `${a} != ${b}`);
function move(s, id, to, step) {
  const obj = id === 'B' ? s.b : s.neighbors.find(n => n.id === id);
  const start = { x: obj.x, z: obj.z };
  const result = constrainMove(s, id, start, to, step);
  obj.x = result.x;
  obj.z = result.z;
  validate(s);
  return result;
}
function field(s, path, desired) {
  const result = constrainField(s, path, desired);
  changeField(s, path, result.value);
  validate(s);
  return result;
}

test('G01 拟建楼贴红线后仍能沿边滑动，第二段也受净距约束', () => {
  const s = preset();
  const p = move(s, 'B', { x: 40, z: 4 });
  assert.deepEqual(p, { x: 8, z: 4, reason: { kind: 'site', blockerId: 'SITE_E' } });
  assert.equal(move(s, 'B', { x: -7, z: -40 }).reason.blockerId, 'SITE_N');
  assert.deepEqual([s.b.x, s.b.z], [-7, -7]);
  const corner = preset();
  Object.assign(corner.neighbors[0], { x: 8, z: 12, width: 4, depth: 4 });
  const stop = move(corner, 'B', { x: 40, z: 7 });
  assert.equal(stop.reason.blockerId, 'N1');
  close(stop.x, 8);
  close(stop.z, 4.5);
});

test('G02 单帧高速拖动和坐标输入均不能穿过拟建楼到达另一侧合法落点', () => {
  const s = preset();
  const n = s.neighbors[0];
  assert.ok(clearance({ ...n, z: 500 }, s.b) > 0.5);
  const stop = move(s, 'N1', { x: 0, z: 500 });
  assert.equal(stop.reason.kind, 'clearance');
  close(stop.z, -9.5);
  close(field(s, 'neighbors.0.z', 500).value, -9.5);
  close(clearance(n, s.b), 0.5);
  assert.equal(move(s, 'N1', { x: 0, z: -40 }).z, -40);
});

test('G03 欧氏角点 0.3/0.4 可贴边、切线可通过，弦线必须在首个交点停下', () => {
  const s = preset(), n = s.neighbors[0];
  n.x = 19.3;
  close(limitsForField(s, 'neighbors.0.z').max, -9.4);
  close(move(s, 'N1', { x: 19.3, z: -9.4 }).z, -9.4);
  close(clearance(n, s.b), 0.5);
  close(field(s, 'neighbors.0.width', 200).value, 18);
  Object.assign(n, { x: 19.1, z: -9.55 });
  close(move(s, 'N1', { x: 19.5, z: -9.25 }, 0.01).x, 19.5);
  Object.assign(n, { x: 19.1, z: -9.54 });
  const hit = move(s, 'N1', { x: 19.5, z: -9.24 }, 0.01);
  assert.ok(hit.x > 19.1 && hit.x < 19.3);
  close(clearance(n, s.b), 0.5);
});

test('G04 双邻楼双向限位，移开后区间恢复，不能沿用旧滑块边界', () => {
  const s = preset(2);
  const stop = move(s, 'N1', { x: 200, z: -19 });
  assert.equal(stop.reason.blockerId, 'N2');
  close(stop.x, -7.5);
  close(field(s, 'neighbors.1.x', -200).value, 9);
  close(field(s, 'neighbors.1.width', 200).value, 16);
  field(s, 'neighbors.0.z', -40);
  assert.equal(limitsForField(s, 'neighbors.1.x').min, -500);
  assert.equal(limitsForField(s, 'neighbors.1.width').max, 200);
});

test('G05 当前 B 已移开时，隐藏的基线 A 仍限制邻楼移动和扩深', () => {
  const s = preset();
  s.b.z = 5;
  assert.equal(limitsForField(s, 'neighbors.0.depth').maxReason.blockerId, 'A');
  assert.equal(move(s, 'N1', { x: 0, z: 50 }).reason.blockerId, 'A');
  close(s.neighbors[0].z, -9.5);
  s.a = structuredClone(s.b);
  close(field(s, 'neighbors.0.z', 50).value, -4.5);
  close(field(s, 'b.z', -6).value, 5);
  close(field(s, 'b.depth', 19).value, 10);
});

test('G06 收缩红线始终包住偏心的 A/B，空场地可缩到 4 m', () => {
  const s = preset();
  s.a.x = -7;
  s.b.z = 6;
  assert.equal(field(s, 'site.width', 4).value, 34);
  assert.equal(field(s, 'site.depth', 4).value, 22);
  assert.equal(limitsForField(s, 'site.width').minReason.blockerId, 'SITE_W');
  assert.equal(field(preset(3), 'site.width', 1).value, 4);
});

test('G07 缩基座保留上层退台和 4 m 净尺寸，平移后重新计算最大尺寸', () => {
  const s = preset();
  Object.assign(s.b.segments[1], { n: 4.7, s: 1, w: 4, e: 3 });
  assert.equal(field(s, 'b.depth', 4).value, 9.7);
  assert.equal(field(s, 'b.width', 4).value, 11);
  field(s, 'b.x', 10);
  assert.equal(field(s, 'b.width', 200).value, 16);
});

test('G08 中段修改要保留顶段累计退台，双侧夹紧时不因浮点容差退到 4 m 以下', () => {
  const s = preset();
  Object.assign(s.b.segments[1], { n: 1, s: 1 });
  s.b.segments.push({ floors: 1, n: 1, s: 1, w: 2, e: 3 });
  assert.equal(field(s, 'b.segments.1.n', 20).value, 3);
  assert.equal(field(s, 'b.segments.1.e', 20).value, 11);
  const top = partBoxes(s.b).at(-1);
  close(top.maxX - top.minX, 4);
  close(top.maxZ - top.minZ, 4);
  Object.assign(s.neighbors[0], { z: -9.499999996 });
  close(field(s, 'b.depth', 200).value, 10);
});

test('G09 相邻两段恰好 12 层可合并，超过 12 层禁用', () => {
  const s = preset();
  field(s, 'b.total', 12);
  assert.equal(canMerge(s.b), true);
  field(s, 'b.total', 13);
  assert.equal(canMerge(s.b), false);
  assert.equal(field(s, 'b.total', 99).value, 15);
  field(s, 'b.total', 2);
  assert.equal(s.b.segments.length, 1);
});

test('G10 删减邻楼楼层和窗列后，清理对应排除窗并收回受测范围', () => {
  const s = preset(), n = s.neighbors[0];
  n.excluded = ['N1-1F-W1', 'N1-2F-W3', 'N1-3F-W1'];
  n.fromFloor = 3;
  field(s, 'neighbors.0.floors', 2);
  assert.deepEqual([n.fromFloor, n.toFloor], [2, 2]);
  assert.deepEqual(n.excluded, ['N1-1F-W1', 'N1-2F-W3']);
  field(s, 'neighbors.0.columns', 2);
  assert.deepEqual(n.excluded, ['N1-1F-W1']);
});

test('G11 体型提醒只在严格大于 4 或 8 时出现，不阻止 200 m 工程数值', () => {
  const s = preset();
  Object.assign(s.neighbors[0], { floors: 12, width: 72, depth: 9 });
  assert.equal(proportionWarning(s, 'N1'), '');
  field(s, 'neighbors.0.depth', 8);
  assert.match(proportionWarning(s, 'N1'), /细高比 4.5/);
  field(s, 'neighbors.0.depth', 9);
  assert.equal(field(s, 'neighbors.0.width', 200).value, 200);
  assert.match(proportionWarning(s, 'N1'), /长宽比/);
  field(s, 'b.total', 15);
  assert.match(proportionWarning(s, 'P_TOP'), /仍可试算/);
});

test('G12 固定种子 500 轮随机调参和连续拖动，每一步都通过引擎校验', () => {
  let seed = 23;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
  const pick = list => list[Math.floor(random() * list.length)];
  const s = preset(2), baseline = structuredClone(s.a);
  for (let i = 0; i < 500; i++) {
    const k = pick(['x', 'z', 'width', 'depth']);
    const path = pick(['site.width', 'site.depth', 'b.' + k, 'neighbors.0.' + k, 'neighbors.1.' + k,
      'b.segments.1.' + pick(['n', 's', 'w', 'e', 'floors']), 'neighbors.1.columns', 'neighbors.0.floors']);
    field(s, path, random() * 260 - 40);
    const id = pick(['B', 'N1', 'N2']);
    const n = s.neighbors.find(n => n.id === id);
    const from = { ...n };
    move(s, id, { x: random() * 300 - 150, z: random() * 300 - 150 }, pick([0.1, 0.5]));
    // Neighbours follow one straight piece. Independently check interior
    // points, so accepting a legal endpoint beyond a blocker fails too.
    if (n) for (let j = 1; j < 20; j++) {
      const p = { ...from, x: from.x + (n.x - from.x) * j / 20, z: from.z + (n.z - from.z) * j / 20 };
      for (const other of [s.a, s.b, ...s.neighbors.filter(x => x !== n)])
        assert.ok(clearance(p, other) >= 0.5 - 1e-8);
    }
  }
  assert.deepEqual(s.a, baseline);
});

test('历史仅保留 20 步，撤销重做版本单调递增，新编辑清空重做链', () => {
  const h = createEditHistory();
  h.reset();
  let scene = preset();
  function accept(next, options) {
    const version = h.version;
    h.accept({ scene }, next, options);
    assert.equal(h.version, version + 1);
    scene = next;
  }
  for (let i = 1; i <= 24; i++) accept({ ...scene, threshold: i });
  for (let i = 0; i < 20; i++) accept(h.undo.scene, { travel: 'undo' });
  assert.equal(scene.threshold, 4);
  assert.ok(!h.undo);
  for (let i = 0; i < 20; i++) accept(h.redo.scene, { travel: 'redo' });
  assert.equal(scene.threshold, 24);
  accept(h.undo.scene, { travel: 'undo' });
  accept({ ...scene, threshold: 180 });
  assert.ok(!h.redo);
  h.reset();
  assert.ok(!h.undo && !h.redo);
});

test('拖动合并为一步，空操作、回到起点和结束精算不产生多余历史', () => {
  const h = createEditHistory(), scene = preset();
  const a = { ...scene, threshold: 100 }, b = { ...scene, threshold: 120 };
  h.accept({ scene }, structuredClone(scene));
  assert.equal(h.version, 0);
  h.accept({ scene }, a, { coarse: true });
  h.accept({ scene: a }, b, { coarse: true });
  h.accept({ scene: b }, b);
  assert.ok(!h.undo);
  h.accept({ scene: b }, a, { coarse: true });
  h.accept({ scene: a }, a);
  assert.equal(h.version, 3);
  assert.equal(h.undo.scene, b);
  h.accept({ scene: a }, b, { travel: 'undo' });
  assert.ok(!h.undo);
  assert.equal(h.redo.scene, a);
});
