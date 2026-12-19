import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, area, preset, serialize, validate } from '../src/engine/index.js';
import { solve } from '../src/engine/solver.js';
import { example, previewScene } from '../src/decision-state.js';
import { templateScene } from '../src/templates.js';
import { cities, solarTerms } from '../src/editor.js';
import { createSchemeLibrary } from '../src/schemes.js';

test('场景选择器保留预设 1–3 原始几何，模板每次返回独立场景', () => {
  for (const k of [1, 2, 3]) assert.deepEqual(templateScene(String(k)), preset(k));
  const scene = templateScene('T1');
  scene.b.segments[0].floors = 1;
  assert.equal(templateScene('T1').b.segments[0].floors, 3);
  assert.throws(() => templateScene('T3'));
});

test('T1 老旧小区加建三态，现状 600/321、直加 800/182、北退 4.7 m 后 706/246', async () => {
  const scene = templateScene('T1'), id = 'N1-1F-W2', r = analyze(scene);
  assert.deepEqual(scene.a.segments.map(p => p.floors), [3]);
  assert.deepEqual(scene.b.segments.map(p => p.floors), [3, 1]);
  assert.deepEqual([area(scene.a), r.a[id].minutes, area(scene.b), r.b[id].minutes], [600, 321, 800, 182]);
  const { constraints: c } = example('T1', scene);
  assert.deepEqual([c.basePlan, c.minDirectMinutes, c.minArea, c.lockedEdges, c.allowedActions],
    ['b', 240, 680, ['S'], ['north_setback']]);
  const report = await solve(scene, c);
  assert.equal(report.status, 'FEASIBLE');
  const pick = report.candidates[0];
  const trial = previewScene(scene, pick);
  const minutes = analyze(trial).b[id].minutes;
  assert.deepEqual([trial.b.segments[1].n, area(trial.b), minutes], [4.7, 706, 246]);
  assert.equal(pick.area - area(scene.a), 106);
  assert.equal(minutes - r.b[id].minutes, 64);
});

test('T2 教学楼南向与宿舍东向均参与计算和求解，结果逐窗复算', async () => {
  const s = validate(templateScene('T2'));
  const result = analyze(s);
  assert.deepEqual(s.neighbors.map(n => [n.id, n.face, n.fromFloor, n.toFloor]),
    [['N1', 'S', 1, 3], ['N2', 'E', 1, 4]]);
  assert.ok(s.neighbors[1].x < s.b.x && s.neighbors[0].z < s.b.z);
  const spec = example('T2', s).constraints;
  const report = await solve(s, spec);
  assert.equal(report.status, 'FEASIBLE');
  const candidate = report.candidates[0], checked = analyze(previewScene(s, candidate));
  assert.equal(result.windows.length, 21);
  assert.equal(candidate.windows.length, result.windows.length);
  for (const row of candidate.windows) {
    assert.equal(row.minutes, checked.b[row.windowId].minutes);
    assert.ok(row.minutes >= spec.minDirectMinutes);
  }
});

test('18 城名称与经纬度范围，原三城逐位一致，五个 2026 北京时间参考节气锁定', () => {
  assert.deepEqual(Object.keys(cities), ['大连', '北京', '上海', '哈尔滨', '沈阳', '天津', '济南', '西安',
    '郑州', '南京', '杭州', '武汉', '长沙', '成都', '重庆', '广州', '深圳', '乌鲁木齐']);
  assert.deepEqual([cities.大连, cities.北京, cities.上海], [[38.914, 121.614], [39.904, 116.407], [31.23, 121.474]]);
  for (const [name, [lat, lon]] of Object.entries(cities)) {
    assert.ok(name.length <= 4 && lat >= 18 && lat <= 54 && lon >= 73 && lon <= 135);
    assert.equal(lat, +lat.toFixed(3));
    assert.equal(lon, +lon.toFixed(3));
  }
  assert.deepEqual(solarTerms, { 大寒: '2026-01-20', 春分: '2026-03-20', 夏至: '2026-06-21',
    秋分: '2026-09-23', 冬至: '2026-12-22' });
  for (const date of Object.values(solarTerms)) validate({ ...preset(), date });
});

function storage() {
  const db = new Map();
  return {
    getItem: key => db.get(key) ?? null,
    setItem: (key, text) => db.set(key, text),
    records: () => JSON.parse([...db.values()][0]),
    replace: records => db.set([...db.keys()][0], JSON.stringify(records)),
  };
}

test('方案库限制 8 条、支持跨实例载入与改名删除，不覆盖第 1 条', async () => {
  const db = storage(), lib = createSchemeLibrary(db), scene = templateScene('T1');
  const id = await lib.save(' 加建 ', scene);
  const [item] = db.records();
  assert.equal(item.name, '加建');
  assert.equal(item.json, serialize(scene));
  assert.deepEqual(Object.keys(item).sort(), ['checksum', 'id', 'json', 'name', 'summary', 'timestamp']);
  assert.match(item.summary, /1 栋邻楼.*600 ㎡.*800 ㎡/);
  assert.ok(Number.isSafeInteger(item.timestamp));
  scene.b.segments[1].n = 4.7;
  for (let i = 2; i <= 8; i++) await lib.save('方案' + i, scene);
  await assert.rejects(lib.save('超限', scene), /8/);
  lib.rename(id, '三层加建');
  const other = createSchemeLibrary(db);
  assert.equal(other.list().at(-1).name, '三层加建');
  assert.deepEqual(await other.load(id), templateScene('T1'));
  lib.remove(id);
  await assert.rejects(other.load(id), /找不到/);
  assert.equal(other.list().length, 7);
});

test('载入先由 deserialize 拒绝结构、几何和计算口径篡改，合法字段的静默改写也被检出', async () => {
  const db = storage(), lib = createSchemeLibrary(db);
  const id = await lib.save('本地', preset());
  const [original] = db.records();
  for (const [edit, error] of [
    [doc => { doc.ai = '未确认'; }, /未知或缺失字段/],
    [doc => { doc.scene.b.width = 201; }, /宽度/],
    [doc => { doc.note = '其他口径'; }, /口径不一致/],
    [doc => { doc.scene.threshold = 121; }, /原文已变更/],
  ]) {
    const doc = JSON.parse(original.json);
    edit(doc);
    db.replace([{ ...original, json: JSON.stringify(doc, null, 2) }]);
    await assert.rejects(lib.load(id), error);
  }
  db.replace([{ ...original, json: '{' }]);
  await assert.rejects(lib.load(id), /无法读取 JSON/);
});

test('禁用存储或写入配额耗尽时仅在当前页保存，拒绝未校验场景', async () => {
  for (const backend of [null, { getItem() { throw Error('denied'); } },
    { getItem() { return null; }, setItem() { throw Error('quota'); } }]) {
    const lib = createSchemeLibrary(backend);
    const id = await lib.save('临时', preset(2));
    assert.equal(lib.persistent, false);
    assert.deepEqual(await lib.load(id), preset(2));
    await assert.rejects(lib.save(' ', preset()));
    await assert.rejects(lib.save('拒绝', { ...preset(), apiKey: 'fake' }));
    assert.equal(lib.list().length, 1);
  }
});
