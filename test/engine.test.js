import test from 'node:test';
import assert from 'node:assert/strict';
import SunCalc from 'suncalc';
import {
  analyze,
  area,
  deserialize,
  partBoxes,
  preset,
  serialize,
  solarOffsetMinutes,
  trace,
  validate,
  windowEdgeMinutes,
  windows,
} from '../src/engine/index.js';

test('北京时间默认兼容旧场景；真太阳时按城市、日期对齐当地太阳正午，时段与射线同步', () => {
  const s = preset();
  assert.equal(s.timeMode, 'beijing');
  const legacy = structuredClone(s);
  delete legacy.timeMode;
  assert.deepEqual(analyze(legacy), analyze(s));
  assert.deepEqual(deserialize(serialize(legacy)), legacy);
  assert.throws(() => validate({ ...s, timeMode: 'UTC' }), /时间口径/);
  for (const [lat, lon, date] of [[s.lat, s.lon, s.date], [39.904, 116.407, s.date], [39.904, 116.407, '2026-06-21']]) {
    const solar = { ...s, lat, lon, date, timeMode: 'trueSolar' };
    const noon = new Date(date + 'T12:00:00+08:00');
    const { solarNoon } = SunCalc.getTimes(noon, lat, lon);
    const offset = solarOffsetMinutes(solar);
    assert.equal(offset, (noon - solarNoon) / 60000);
    const point = windows(solar)[1];
    assert.equal(trace(solar, 'b', point, 720).altitude, SunCalc.getPosition(solarNoon, lat, lon).altitude);
    const clock = { ...solar, timeMode: 'beijing' };
    const scan = analyze(solar).b[point.id];
    assert.notDeepEqual(scan.blockers, analyze(clock).b[point.id].blockers);
    for (let i = 0; i < scan.blockers.length; i++) {
      assert.equal(scan.blockers[i], trace(clock, 'b', point, 480.5 + i - offset).blockerId);
    }
    assert.match(serialize(solar), /真太阳时/);
    assert.deepEqual(deserialize(serialize(solar)), solar);
    const tampered = JSON.parse(serialize(solar));
    tampered.scene.timeMode = 'beijing';
    assert.throws(() => deserialize(JSON.stringify(tampered)), /口径/);
  }
});

test('窗宽 1.5 m：左右端和中心逐分钟取交集，不取三点各自时长的最小值', () => {
  const s = preset();
  s.b.segments.at(-1).n = 4.7;
  const win = windows(s)[1];
  assert.equal(analyze(s).b[win.id].minutes, 246);
  assert.equal(windowEdgeMinutes(s, 'b', win), 227);
  assert.equal(windowEdgeMinutes(s, 'before', win), 480);
  for (const face of ['N', 'S', 'E', 'W']) {
    const alongX = face === 'S' || face === 'N';
    const axis = alongX ? 'x' : 'z';
    const n = s.neighbors[0];
    n.face = face;
    if (!alongX) Object.assign(n, { x: face === 'E' ? -23 : 23, z: -10 });
    const center = windows(s)[1];
    const samples = [-0.75, 0, 0.75].map(d => ({ ...center, [axis]: center[axis] + d }));
    for (const mode of ['a', 'b']) {
      let expected = 0;
      for (let t = 480.5; t < 960; t++) if (samples.every(w => trace(s, mode, w, t).blockerId === null)) expected++;
      assert.equal(windowEdgeMinutes(s, mode, center), expected);
    }
  }
  s.neighbors[0].depth = 4;
  s.neighbors[0].columns = 6;
  assert.equal(windowEdgeMinutes(s, 'b', windows(s)[0]), null, '端点超出立面，不应虚构结果');
});

// Lossless run lengths of the pre-M1 calculation.json minute histories, not
// predictions made with the engine under test. D = direct, B = base, T = top.
const reference = [
  [
    0,
    1.5,
    [480, 182, 182, 298, 321],
    [
      'D480',
      'D96 B80 T139 B79 D86',
      'D96 B80 T139 B79 D86',
      'D96 B80 T11 D116 T12 B79 D86',
      'D96 B80 D139 B79 D86',
    ],
  ],
  [
    -6,
    1.5,
    [480, 201, 215, 322, 333],
    ['D480', 'D29 B147 T132 D172', 'D29 B147 T118 D186', 'D29 B147 T11 D293', 'D29 B147 D304'],
  ],
  [
    6,
    1.5,
    [480, 201, 216, 323, 335],
    ['D480', 'D181 T134 B145 D20', 'D196 T119 B145 D20', 'D303 T12 B145 D20', 'D315 B145 D20'],
  ],
  [0, 0.9, [480, 182, 182, 182, 182], ['D480', ...Array(4).fill('D96 B298 D86')]],
];

for (const [x, height, totals, expected] of reference) {
  test(`ff2a530 基准：x=${x}, h=${height} 的五个状态逐分钟一致`, () => {
    const s = preset();
    s.neighbors[0].refHeight = height;
    const id = windows(s).find((p) => p.x === x && p.y === height && p.z === -18).id;
    for (const [i, retreat] of [null, 0, 4, 5, null].entries()) {
      if (i === 4) s.b.segments.pop();
      else if (i > 0) s.b.segments[1].n = retreat;
      const r = analyze(s);
      const current = (i === 0 ? r.before : r.b)[id];
      assert.equal(r.a[id].minutes, totals[1], '编辑 B 不能污染 A');
      assert.equal(current.minutes, totals[i]);
      assert.equal(area(i ? s.b : null), [0, 800, 720, 700, 600][i]);
      const blockers = expected[i]
        .split(' ')
        .flatMap((run) => Array(Number(run.slice(1))).fill({ D: null, B: 'P_BASE', T: 'P_TOP' }[run[0]]));
      assert.deepEqual(current.blockers, blockers);
    }
  });
}

test('同一视线正确区分建前、A 和 B，退台只影响 B 的命中与前缘高度', () => {
  const scene = preset();
  const win = windows(scene)[1];
  assert.equal(win.id, 'N1-1F-W2');
  assert.equal(trace(scene, 'b', win, 600).blockerId, 'P_BASE');
  scene.b.segments[1].n = 4;
  assert.equal(trace(scene, 'before', win, 720).blockerId, null);
  const clipped = trace(scene, 'b', win, 720);
  assert.equal(clipped.blockerId, 'P_TOP');
  assert.equal(clipped.hit.y.toFixed(2), '11.66');
  assert.equal(clipped.hit.z.toFixed(2), '-1.00');
  scene.b.segments[1].n = 5;
  const open = trace(scene, 'b', win, 720);
  assert.equal(open.blockerId, null);
  assert.equal(open.hit, null);
  assert.equal((win.y + (18 * open.direction.y) / open.direction.z).toFixed(2), '12.26');
  assert.equal(trace(scene, 'a', win, 720).blockerId, 'P_TOP');
  assert.throws(() => trace(scene, 'other', win, 720), /方案/);
});

test('既有楼本已遮挡时，新增楼体即使挡在更近处也不能重复计入损失', () => {
  const s = preset();
  s.neighbors.push({ ...s.neighbors[0], id: 'N2', z: 11, floors: 10 });
  const w = windows(s)[1];
  const before = trace(s, 'before', w, 720);
  assert.equal(before.blockerId, 'N2');
  assert.equal(trace(s, 'b', w, 720).blockerId, 'P_TOP');
  const { a, b, before: base } = analyze(s);
  assert.equal(base[w.id].blockers[240], 'N2');
  assert.equal(b[w.id].blockers[240], 'P_TOP');
  assert.equal(a[w.id].minutes, b[w.id].minutes);
  assert.ok(base[w.id].minutes >= b[w.id].minutes);
});

test('立面朝向和无效起点：不自遮挡、不把背面、实体表面或内部视为直射', () => {
  const s = preset();
  const p = windows(s)[1];
  for (const z of [0, -5]) {
    assert.equal(trace(s, 'b', { ...p, z }, 720).blockerId, 'INVALID_ORIGIN');
  }
  s.neighbors[0].face = 'N';
  assert.equal(trace(s, 'before', windows(s)[1], 720).blockerId, 'BACK');
  for (const face of ['E', 'W']) {
    s.neighbors[0].face = face;
    const center = windows(s)[1];
    assert.equal(center.x, face === 'E' ? 9 : -9);
    assert.equal(center.z, -22);
    assert.equal(trace(s, 'before', center, 540).blockerId, face === 'E' ? null : 'BACK');
    assert.equal(trace(s, 'before', center, 900).blockerId, face === 'W' ? null : 'BACK');
  }
});

test('逐分钟时刻与同钟点射线一致；夜间、低太阳高度及非整段粗算不增时', () => {
  const s = preset();
  s.start = '00:00';
  s.end = '24:00';
  const r = analyze(s);
  const w = r.windows[1];
  const result = r.b[w.id];
  assert.equal(result.blockers[0], 'NIGHT');
  assert.ok(result.blockers.includes('LOW'));
  assert.equal(result.minutes, result.blockers.filter((id) => id === null).length);
  for (let t = 0; t < 1440; t++) assert.equal(trace(s, 'b', w, t + 0.5).blockerId, result.blockers[t]);
  s.start = '08:00';
  s.end = '08:07';
  const preview = analyze(s, 5).before[w.id];
  assert.equal(preview.minutes, 7);
  assert.equal(preview.blockers.length, 7);
  assert.throws(() => analyze(s, 0), /采样/);
});

test('三段楼体逐层内收、按实际面积计量；上下段接合，分段净宽深不得小于 4 米', () => {
  const s = preset();
  s.b.segments[1] = { floors: 2, n: 1, s: 2, e: 2, w: 1 };
  s.b.segments.push({ floors: 1, n: 1, s: 2, e: 4, w: 3 });
  const [low, mid, high] = partBoxes(validate(s).b);
  assert.equal(mid.id, 'P_MID');
  assert.equal(low.maxY, mid.minY);
  assert.equal(mid.maxY, high.minY);
  assert.deepEqual(high, {
    id: 'P_TOP',
    minX: -6,
    maxX: 4,
    minY: 15,
    maxY: 18,
    minZ: -3,
    maxZ: 1,
    floors: 1,
  });
  assert.equal(area(s.b), 3 * 20 * 10 + 2 * 17 * 7 + 10 * 4);
  s.b.segments[2].n += 0.1;
  assert.throws(() => analyze(s), /退台超限/);
});

test('场地及两方案同时校验；间距 0.5 m 合法，重叠或越界不允许', () => {
  const s = preset();
  s.b.x = 8.1;
  assert.throws(() => validate(s), /红线/);
  s.b.x = 8;
  s.neighbors[0].z = -9.5;
  validate(s);
  s.a.z = -0.01;
  assert.throws(() => validate(s), /基线 A.*N1/);
  s.a.z = 0;
  s.neighbors.push({ ...s.neighbors[0], id: 'N2' });
  assert.throws(() => validate(s), /间距不足/);
});

test('空沙盘、双邻楼及窗位排除均能序列化；不接受任何历史计算字段、非法版本、额外参数', () => {
  assert.deepEqual(analyze(preset(3)), { windows: [], before: {}, a: {}, b: {} });
  const s = preset(2);
  s.neighbors[0].excluded.push('N1-2F-W1');
  s.b.segments[1].n = 2.5;
  assert.equal(windows(s).length, 24);
  const text = serialize(s);
  assert.match(text, /1 分钟中点采样/);
  assert.doesNotMatch(text, /blockers|minutes|analysisId/);
  const restored = deserialize(text);
  assert.deepEqual(analyze(restored), analyze(s));
  assert.equal(windows(restored).filter((w) => w.excluded).length, 1);
  assert.throws(() => deserialize('{'), /JSON/);
  for (const mutate of [
    (d) => d.version++,
    (d) => (d.scene.date = '2026-02-29'),
    (d) => (d.scene.start = '16:01'),
    (d) => (d.scene.b.segments[0].n = 0.5),
    (d) => (d.scene.neighbors[1].id = 'N1'),
    (d) => d.scene.neighbors[1].excluded.push('N1-1F-W1'),
    (d) => (d.scene.lon = '120'),
    (d) => (d.scene.neighbors[1].columns = 7),
    (d) => (d.scene.a.segments[1].floors = 1.1),
    (d) => (d.scene.a.minutes = 444),
    (d) => (d.scene.neighbors[0].minutes = 9),
    (d) => (d.scene.results = {}),
    (d) => (d.analysisId = 'stale'),
  ]) {
    const bad = JSON.parse(text);
    mutate(bad);
    assert.throws(() => deserialize(JSON.stringify(bad)), RangeError);
  }
});

test('调整日期、尺寸与位置即时改变日照，原案数据不会跟随当前楼体移动', () => {
  const s = preset();
  const baseline = analyze(s);
  s.b.width += 0.5;
  s.b.z += 0.5;
  const changed = analyze(s);
  assert.notDeepEqual(changed.b, baseline.b);
  assert.deepEqual(changed.a, baseline.a);
  assert.deepEqual(changed.before, baseline.before);
  assert.equal(area(s.b), 820);
  s.date = '2026-12-21';
  assert.notDeepEqual(analyze(s).a, baseline.a);
});
