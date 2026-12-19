import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, NormalBlending, Vector3 } from 'three';
import { preset, partBoxes, sunAt, trace, windows } from '../src/engine/index.js';
import { clear } from '../src/model.js';
import { mainRay, solarFan, sunOrb, sunPath } from '../src/solar-view.js';

function state(minute = 720) {
  const scene = preset(), win = windows(scene)[1];
  return { scene, win, shown: 'b', sunpath: true, fan: true, view: 'oblique', ray: trace(scene, 'b', win, minute) };
}

test('两种时制下 sunAt 与 trace 的三维方向逐分量完全一致', () => {
  const { scene, win } = state();
  for (const mode of ['trueSolar', 'beijing']) {
    scene.timeMode = mode;
    for (const m of [0, 450, 480, 720, 782.5, 960, 1440]) {
      const a = sunAt(scene, m), b = trace(scene, 'b', win, m);
      for (const k of ['x', 'y', 'z']) assert.equal(a.direction[k], b.direction[k]);
      assert.equal(a.altitude, b.altitude);
    }
  }
});

test('日轨每十分钟只保留地平线上方的点，分开低角、时段内外及投影', () => {
  const s = state(), track = new Group(), tags = [];
  const origin = new Vector3().copy(s.win);
  const samples = sunPath(track, s, (_, text, css) => tags.push([text, css]), 63);
  const expected = Array.from({ length: 145 }, (_, i) => i * 10).filter(m => sunAt(s.scene, m).altitude > 0);
  assert.deepEqual(samples.map(p => p.minute), expected);
  assert.deepEqual(tags, ['08', '10', '12', '14', '16'].map(h => [h + ':00', 'sun-tlabel']));
  for (const sample of samples) {
    assert.ok(sample.altitude > 0);
    assert.ok(Math.abs(sample.point.distanceTo(origin) - 63) < 1e-10);
    assert.deepEqual(sample.foot, sample.point.clone().setY(0.025));
  }
  const paths = track.children.filter(x => x.isLineSegments && x.geometry.attributes.position.getY(0) > 1);
  assert.equal(paths.filter(x => x.material.isLineDashedMaterial).length, 2);
  assert.equal(paths.filter(x => !x.material.isLineDashedMaterial).length, 1);
  assert.ok(track.children.every(x => !x.castShadow));
  clear(track);
  Object.assign(s.scene, { lat: 90, date: '2026-12-21' });
  assert.equal(sunPath(track, s, () => {}).length, 0);
  clear(track);
});

test('同一太阳球跟随窗点及半径，低角变暗，夜间、关闭及剖面隐藏', () => {
  const orb = sunOrb(), s = state(450);
  const sphere = orb.group.children.find(x => x.isMesh);
  const halo = orb.group.children.find(x => x.isSprite);
  assert.equal(halo.material.blending, NormalBlending);
  assert.equal(sphere.material.fog, false);
  orb.update(s, 140);
  assert.equal(orb.group.visible, true);
  assert.ok(sphere.material.opacity < 1);
  assert.equal(sphere.scale.x, 2.4);
  assert.deepEqual(orb.group.position, new Vector3().copy(s.win).addScaledVector(s.ray.direction, 140));
  orb.update(state(0));
  assert.equal(orb.group.visible, false);
  orb.update({ ...s, view: 'section' });
  assert.equal(orb.group.visible, false);
  orb.update({ ...s, sunpath: false });
  assert.equal(orb.group.visible, false);
  const noon = state();
  orb.update({ ...noon, win: null });
  assert.equal(orb.group.visible, true);
  assert.equal(sphere.material.opacity, 1);
  assert.deepEqual(orb.group.position, noon.ray.direction.clone().multiplyScalar(28));
  clear(orb.group);
});

test('光扇时刻、日轨与主射线端点同源，遮挡实线截止于命中点且不改写命中坐标', () => {
  const s = state(), group = new Group(), tags = [], radius = 53;
  const origin = new Vector3().copy(s.win), end = origin.clone().addScaledVector(s.ray.direction, radius);
  solarFan(group, s, (p, text) => tags.push([p, text]), radius);
  assert.deepEqual(tags.find(([, t]) => t === '12:00')[0], end);
  assert.ok(tags.every(([p]) => Math.abs(p.distanceTo(origin) - radius) < 1e-10));
  clear(group);
  const hit = s.ray.hit.clone();
  mainRay(group, s, partBoxes(s.scene.b), () => {}, radius);
  const core = group.children.find(x => x.geometry.type === 'CylinderGeometry');
  assert.equal(core.geometry.parameters.height, origin.distanceTo(hit));
  assert.deepEqual(core.position, origin.clone().lerp(hit, 0.5));
  const hint = group.children.find(x => x.material.isLineDashedMaterial);
  assert.equal(hint.material.opacity, 0.22);
  assert.ok(new Vector3().fromBufferAttribute(hint.geometry.attributes.position, 1).distanceTo(end) < 1e-5);
  clear(group);
  mainRay(group, { ...s, view: 'section' }, partBoxes(s.scene.b), () => {});
  assert.deepEqual(s.ray.hit, hit);
  clear(group);
  mainRay(group, state(480), partBoxes(s.scene.b), () => {}, radius);
  const direct = group.children.find(x => x.geometry.type === 'CylinderGeometry');
  assert.ok(Math.abs(direct.geometry.parameters.height - radius) < 1e-10);
  clear(group);
});
