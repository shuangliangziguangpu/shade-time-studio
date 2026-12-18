import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, area, validate, windows } from '../src/engine/index.js';
import { clearance } from '../src/engine/scene.js';
import { decisionGate } from '../src/decision-state.js';
import { intentDigest, materializeIntent } from '../src/scene-draft.js';
import { cities, solarTerms, templateScene } from '../src/templates.js';
import { prompts, validatePrepareIntent } from '../server/ai-protocol.js';
import { createAiService } from '../server/ai-service.js';
import { studioServer } from '../server.js';

const blank = templateScene('3'), standard = templateScene('1');
const mass = { kind: 'draft_massing', city: '大连', solarTerm: '大寒', site: { width: 40, depth: 32 },
  project: { width: 20, depth: 10, floors: 3, anchorEdge: 'S' },
  neighbors: [{ side: 'N', gapMeters: 12, width: 18, depth: 8, floors: 4, refHeight: 1.5 }] };
const text = '在大连大寒的空白沙盘建楼，用地宽40米、深32米，拟建楼靠南、宽20米、深10米、三层，北侧邻楼间距12米、宽18米、深8米、四层、测点高1.5米。';
const packet = (intent, extra = {}) => ({ intent, fieldSpans: {}, unmappedPhrases: [], needsClarification: false, questions: [], ...extra });
const edit = actionId => ({ kind: 'edit_action', actionId });
const scope = (buildingId = 'N1', groundOnly = true) => ({ kind: 'protect_scope', buildingId, groundOnly });
const template = templateId => ({ kind: 'seed_template', templateId });
const rejected = { code: 'AI_PROTOCOL_REJECTED', status: 502 };

test('prepare 使用 json_object：系统提示必须明确要求 JSON，不能依赖用户口语带关键词', () => {
  assert.match(prompts.prepare, /\bJSON\b/i);
});

for (const [name, intent, inputText = text, source = blank, extra] of [
  ['世界 x', { ...mass, x: 0 }], ['世界 z', { ...mass, project: { ...mass.project, z: 0 } }],
  ['纬度', { ...mass, site: { lat: 38 } }], ['经度', { ...mass, neighbors: [{ side: 'N', lon: 121 }] }],
  ['楼段数组', { ...mass, project: { segments: [] } }], ['坐标数组', { ...mass, coordinates: [] }],
  ['未知的深层字段', { ...mass, neighbors: [{ side: 'N', metadata: { width: 18 } }] }],
  ['未知城市', { ...mass, city: '火星城' }], ['数组冒充城市', { ...mass, city: ['大连'] }],
  ['非节气键', { ...mass, solarTerm: '2026-01-20' }], ['越界层数', { ...mass, project: { floors: 25 } }],
  ['无来源的楼宽', { kind: 'draft_massing', project: { width: 18 } }, '生成空白沙盘'],
  ['无来源的层数', { kind: 'draft_massing', project: { floors: 4 } }, '生成空白沙盘'],
  ['越权楼面', { ...mass, minArea: 1234 }], ['借用用地宽度', { ...mass, project: { ...mass.project, width: 40 } }],
  ['已澄清的消防车道宽度不能移给拟建楼', { kind: 'draft_massing', project: { width: 18 } },
    '生成沙盘，消防车道宽18米', blank, { unmappedPhrases: ['消防车道'], needsClarification: true, questions: ['是否暂时搁置外部要求？'] }],
  ['借用深度', { ...mass, project: { ...mass.project, width: 10 } }],
  ['借用邻楼层数', { ...mass, project: { ...mass.project, floors: 4 } }],
  ['借用邻楼净距作为窗高', { ...mass, neighbors: [{ ...mass.neighbors[0], refHeight: 2 }] }],
  ['禁止加层', edit('ADD_ONE_TOP_FLOOR'), '禁止加层', standard],
  ['禁止项即使重复也不授权', edit('ADD_ONE_TOP_FLOOR'), '加一层，但不能加层', standard],
  ['不能减层', edit('REMOVE_ONE_TOP_FLOOR'), '不能减层', standard],
  ['无关原文不能授权加层', edit('ADD_ONE_TOP_FLOOR'), '保护N1', standard],
  ['不能把邻楼加层写入 B', edit('ADD_ONE_TOP_FLOOR'), '给北侧邻楼加一层', standard],
  ['两层加建不能被转为重建两层楼', { kind: 'draft_massing', project: { floors: 2 } }, '给当前拟建楼加两层', standard],
  ['未知动作', edit('MOVE'), '移动', standard], ['空白没有 B', edit('ADD_ONE_TOP_FLOOR'), '加一层'],
  ['空白没有保护目标', scope(), '保护N1首层'], ['未知邻楼', scope('N3'), '保护N3首层', standard],
  ['首层不能扩大至全楼', scope('N1', false), '保护N1首层', standard],
  ['未知模板', template('T3'), '载入模板T3'], ['原文与模板不符', template('T2'), '载入T1'],
  ['禁选的模板', template('T1'), '禁止切换T1模板'], ['否定建楼', { kind: 'draft_massing', project: {} }, '不要建楼'],
  ['选择空白不授权建楼', { kind: 'draft_massing', project: {} }, '选择空白沙盘'],
  ['建楼不能被空白模板吞掉', template('3'), '从空白沙盘建楼'],
  ['指定单栋层数不能覆盖双邻楼模板全部邻楼', { ...template('T2'), neighborFloors: 5 }, '用T2模板，将北楼设为5层'],
  ['明示靠边不能默认为居中', { kind: 'draft_massing', project: {} }, '在空白沙盘建楼，拟建楼靠北'],
  ['私塞原文外依据', mass, text, blank, { fieldSpans: { 'project.floors': '四十层' } }],
  ['未知依据路径', mass, text, blank, { fieldSpans: { 'project.x': '三层' } }],
  ['虚构外部原话', mass, text, blank, { unmappedPhrases: ['消防车道'] }],
  ['坐标藏入逐字片段', edit('ADD_ONE_TOP_FLOOR'), '加一层，坐标为［2，3］', standard,
    { unmappedPhrases: ['坐标为［2，3］'], needsClarification: true, questions: ['是否仅执行加层？'] }],
]) test(`prepare 拒收 · ${name}`, () => {
  assert.throws(() => validatePrepareIntent(packet(intent, extra), source, inputText), rejected);
});

const harbin = { kind: 'draft_massing', city: '哈尔滨', solarTerm: '冬至',
  project: { floors: 4, width: 22, depth: 11 }, neighbors: [{ side: 'N', floors: 5, gapMeters: 15 }] };
const harbinText = '哈尔滨冬至日，建一栋4层22×11米楼，北侧邻楼5层间距15米';
for (const [words, intent, scene] of [
  ['住户说保护N1首层', scope(), standard],
  ['帮我给拟建楼加一层看看影响', edit('ADD_ONE_TOP_FLOOR'), standard],
  [harbinText, harbin, blank],
  ['切换老旧小区加建看看效果', template('T1'), standard],
]) test(`prepare 口语 · ${words}`, () => {
  const draft = packet(intent);
  assert.deepEqual(validatePrepareIntent(draft, scene, words), draft);
});

test('角色、节气日、建筑用途与试算目的可自由表述，数字和定位仍须有据', () => {
  const intent = { kind: 'draft_massing', solarTerm: '大寒', project: { floors: 4, anchorEdge: null } };
  for (const use of ['养老楼', '办公楼', '社区楼']) {
    const words = `设计师想在大寒日建一栋4层${use}，试试效果`;
    assert.deepEqual(validatePrepareIntent(packet(intent), blank, words).intent, intent);
  }
  for (const patch of [{ floors: 5 }, { width: 15 }, { width: 11, depth: 22 }, { anchorEdge: 'center' }]) {
    assert.throws(() => validatePrepareIntent(packet({ ...harbin, project: { ...harbin.project, ...patch } }), blank, harbinText), rejected);
  }
});

test('同一句中的未知外部需求须分别摘录，操作动词本身不能充当依据', () => {
  const intent = edit('ADD_ONE_TOP_FLOOR');
  const words = '帮我给拟建楼加一层，还要保留露天棋桌，必须绕开热力管井';
  const clarify = { needsClarification: true, questions: ['是否暂时搁置外部要求？'] };
  for (const unmappedPhrases of [[], ['露天棋桌'], ['热力管井'], ['保留', '绕开']]) {
    assert.throws(() => validatePrepareIntent(packet(intent, { ...clarify, unmappedPhrases }), standard, words), rejected);
  }
  for (const unmappedPhrases of [['露天棋桌', '热力管井'], ['还要保留露天棋桌', '必须绕开热力管井']]) {
    const draft = packet(intent, { ...clarify, unmappedPhrases });
    assert.deepEqual(validatePrepareIntent(draft, standard, words), draft);
  }
  for (const demand of ['必须', '务必', '要求', '保留', '预留', '留出', '避开', '绕开', '避让', '不得', '禁止', '确保', '兼顾']) {
    assert.throws(() => validatePrepareIntent(packet(intent), standard, `给拟建楼加一层并${demand}迁动露天棋桌`), rejected);
  }
  const both = '加一层，同时保留露天棋桌和热力管井';
  assert.throws(() => validatePrepareIntent(packet(intent, { ...clarify, unmappedPhrases: ['露天棋桌'] }), standard, both), rejected);
  for (const extra of ['还要保留拟建楼旁的露天棋桌', '必须保留宽18米的露天棋桌', '露天棋桌必须保留']) {
    assert.throws(() => validatePrepareIntent(packet(intent), standard, `给拟建楼加一层，${extra}`), rejected);
  }
  for (const [sentence, excerpt] of [['给拟建楼加一层还要保留露天棋桌', '还要保留露天棋桌'],
    ['给拟建楼加一层，住户要求优先避开热力管井', '热力管井']]) {
    const draft = packet(intent, { ...clarify, unmappedPhrases: [excerpt] });
    assert.deepEqual(validatePrepareIntent(draft, standard, sentence), draft);
  }
});

test('建楼和保护的明确要求可映射，外部设施的宽度不能授权给拟建楼', () => {
  const intent = { kind: 'draft_massing', project: { floors: 4 } };
  const words = '设计师要求建一栋4层办公楼，还要保留宽18米的消防车道';
  const clarify = { needsClarification: true, questions: ['是否暂时搁置外部要求？'], unmappedPhrases: ['宽18米的消防车道'] };
  assert.deepEqual(validatePrepareIntent(packet(intent, clarify), blank, words).intent, intent);
  assert.throws(() => validatePrepareIntent(packet({ ...intent, project: { floors: 4, width: 18 } }, clarify), blank, words), rejected);
  assert.deepEqual(validatePrepareIntent(packet(scope()), standard, '住户要求保护N1首层').intent, scope());
  assert.deepEqual(validatePrepareIntent(packet(scope()), standard, '把N1首层设为保护范围').intent, scope());
  const width = packet({ kind: 'draft_massing', project: { width: 22 } });
  for (const original of ['建一栋办公楼，拟建楼宽22cm', '建一栋办公楼，车棚宽22米']) {
    assert.throws(() => validatePrepareIntent(width, blank, original), rejected);
  }
});

test('加建一层示例可用于默认四层场景，显式不符的起始层数仍拒收', () => {
  const draft = packet(edit('ADD_ONE_TOP_FLOOR'));
  const { intent } = validatePrepareIntent(draft, standard, '给当前拟建楼加建一层。');
  const { nextScene } = materializeIntent(standard, intent);
  assert.deepEqual(nextScene.b.segments.map(part => part.floors), [3, 2]);
  assert.deepEqual(standard.b.segments.map(part => part.floors), [3, 1]);
  assert.throws(() => validatePrepareIntent(draft, standard, '给当前三层拟建楼加建一层。'), rejected);
});

test('已知与未入词表外部要求逐项摘录、明确澄清、单句中文问句', () => {
  const external = ['消防车道', '古树', '容积率', '造价', '热力管井'];
  const input = text + '还要保留消防车道、古树，考虑容积率和造价，绕开热力管井。';
  const value = packet(mass, { fieldSpans: { 'project.floors': '三层', 'neighbors.0.width': '宽18米' },
    needsClarification: true, questions: ['是否暂时搁置外部要求，仅按这些参数建楼？'], unmappedPhrases: external });
  assert.deepEqual(validatePrepareIntent(value, blank, input), value);
  for (const word of external) assert.throws(() => validatePrepareIntent({ ...value,
    unmappedPhrases: external.filter(phrase => phrase !== word) }, blank, input), rejected);
  for (const patch of [{ questions: [] }, { needsClarification: false }, { questions: ['是否继续？还有问题吗？'] },
    { questions: ['是否保证审批通过？'] }, { questions: ['请确认。'] }, { questions: ['OK?'] }]) {
    assert.throws(() => validatePrepareIntent({ ...value, ...patch }, blank, input), rejected);
  }
});

test('空白建楼：几何与日照预检完全由程序重算，同样输入逐字段一致', async () => {
  const input = { scene: blank, sceneVersion: 8, text };
  const draft = packet(mass, { fieldSpans: { 'site.width': '用地宽40米', 'project.floors': '三层' } });
  const service = createAiService({ configured: true, complete: async (prompt, facts) => {
    assert.equal(prompt, prompts.prepare);
    assert.deepEqual(Object.keys(facts).sort(), ['text', 'templateNames', 'cities', 'solarTerms', 'hasProject', 'buildingIds'].sort());
    assert.deepEqual([facts.cities.length, facts.solarTerms.length, facts.hasProject, facts.buildingIds], [18, 5, false, []]);
    return draft;
  } });
  const response = await service.prepare(input);
  const result = materializeIntent(blank, mass), scene = validate(result.nextScene), check = analyze(scene);
  assert.deepEqual(response, { sceneVersion: 8, intentDigest: await intentDigest(input, draft), draft, materialized: result });
  assert.match(response.intentDigest, /^[a-f0-9]{64}$/);
  assert.notEqual(await intentDigest({ ...input, text: text + ' ' }, draft), response.intentDigest);
  assert.deepEqual(blank, templateScene('3'));
  assert.deepEqual([scene.b.x, scene.b.z, scene.neighbors[0].x, scene.neighbors[0].z], [0, 11, 0, -10]);
  assert.equal(clearance(scene.b, scene.neighbors[0]), 12);
  const rows = Object.entries(check.b).sort((left, right) => left[1].minutes - right[1].minutes);
  assert.deepEqual(result.previewStats, { buildingCount: 2, projectArea: 600, totalWindows: 12, measuredWindows: 12,
    threshold: 120, belowThresholdCount: rows.filter(([, row]) => row.minutes < 120).length,
    worstWindow: { id: rows[0][0], minutes: rows[0][1].minutes } });
  assert.ok(result.overwritesScene && result.details.some(row => row.includes('程序默认')));
});

test('红线、精确 0.5 m 接触、同侧碰撞与四向沿边对齐，禁止自动纠偏', () => {
  for (const side of ['N', 'S', 'E', 'W']) for (const align of ['west', 'center', 'east']) {
    const intent = { kind: 'draft_massing', project: { anchorEdge: side }, neighbors: [{ side, align, gapMeters: 0.5 }] };
    const { nextScene } = materializeIntent(standard, intent);
    assert.equal(clearance(nextScene.b, nextScene.neighbors[0]), 0.5);
    assert.deepEqual(nextScene.a, nextScene.b);
  }
  for (const patch of [{ project: { width: 41 } }, { neighbors: [mass.neighbors[0], mass.neighbors[0]] },
    { neighbors: [{ side: 'N', gapMeters: 0.49 }] }]) assert.throws(() => materializeIntent(blank, { ...mass, ...patch }), RangeError);
  assert.deepEqual(standard, templateScene('1'));
});

test('三个 B 编辑操作保持 A 和邻楼；顶段、最少一层及三段上限', () => {
  const scene = materializeIntent(blank, { kind: 'draft_massing', project: {} }).nextScene;
  for (const [actionId, words, floors] of [['ADD_ONE_TOP_FLOOR', '给当前三层拟建楼加建一层', [4]],
    ['ADD_ONE_TOP_FLOOR', '在当前拟建楼上加一层', [4]],
    ['REMOVE_ONE_TOP_FLOOR', '不能加层，只能减一层', [2]], ['SPLIT_TOP_FLOOR', '拆分顶层', [2, 1]]]) {
    const value = validatePrepareIntent(packet(edit(actionId)), scene, words);
    const result = materializeIntent(scene, value.intent);
    assert.deepEqual(result.nextScene.b.segments.map(part => part.floors), floors);
    assert.deepEqual(result.nextScene.a, scene.a);
    assert.deepEqual(result.nextScene.neighbors, scene.neighbors);
    assert.equal(result.overwritesScene, false);
    assert.equal(result.previewStats.projectArea, area(result.nextScene.b));
  }
  for (const [floors, actionId] of [[[12], 'ADD_ONE_TOP_FLOOR'], [[1], 'REMOVE_ONE_TOP_FLOOR'],
    [[3, 1], 'SPLIT_TOP_FLOOR'], [[1, 1, 2], 'SPLIT_TOP_FLOOR']]) {
    const copy = structuredClone(scene);
    copy.b.segments = floors.map(count => ({ ...scene.b.segments[0], floors: count }));
    assert.throws(() => materializeIntent(copy, edit(actionId)), RangeError);
  }
  assert.equal(materializeIntent(standard, edit('REMOVE_ONE_TOP_FLOOR')).nextScene.b.segments.length, 1);
});

test('保护首层和全楼只展开已存在的未排除窗；空集阻断', () => {
  const scene = templateScene('2'), neighbor = scene.neighbors[0];
  neighbor.excluded = ['N1-1F-W2'];
  for (const groundOnly of [true, false]) {
    const value = validatePrepareIntent(packet(scope('N1', groundOnly)), scene, groundOnly ? '保护N1首层' : '保护N1全楼');
    const result = materializeIntent(scene, value.intent);
    assert.deepEqual(result.nextScopeIds, windows(scene).filter(win => !win.excluded && win.buildingId === 'N1' &&
      (!groundOnly || win.floor === 1)).map(win => win.id));
    assert.equal(result.nextScene, undefined);
  }
  neighbor.excluded = windows(scene).filter(win => win.buildingId === 'N1').map(win => win.id);
  assert.throws(() => materializeIntent(scene, scope('N1', false)), /没有未排除窗位/);
  assert.throws(() => validatePrepareIntent(packet(scope()), scene, '保护N1首层'), rejected);
  neighbor.excluded = [];
  neighbor.fromFloor = 2;
  assert.throws(() => materializeIntent(scene, scope()), /没有未排除窗位/);
});

test('五个模板及显式城市、节气、层数叠加均通过原引擎', () => {
  for (const id of ['1', '2', '3', 'T1', 'T2']) {
    const value = validatePrepareIntent(packet(template(id)), blank, '载入模板' + id);
    const result = materializeIntent(blank, value.intent);
    assert.deepEqual(validate(result.nextScene), templateScene(id));
    assert.equal(result.previewStats.totalWindows, analyze(templateScene(id)).windows.length);
  }
  const intent = { ...template('T2'), neighborFloors: 5, projectFloors: 7, city: '北京', solarTerm: '冬至' };
  validatePrepareIntent(packet(intent), blank, '选用北京冬至的T2模板，邻楼五层、拟建楼七层');
  const { nextScene } = materializeIntent(blank, intent);
  assert.deepEqual([nextScene.lat, nextScene.lon, nextScene.date], [...cities.北京, solarTerms.冬至]);
  assert.deepEqual(nextScene.neighbors.map(neighbor => neighbor.toFloor), [5, 5]);
  assert.deepEqual(nextScene.b.segments.map(part => part.floors), [3, 4]);
});

test('B01：版本前进、同版本的新请求和撤销后均隔离迟到草案', () => {
  const gate = decisionGate(), old = gate.start(7);
  assert.equal(old.accepts({ sceneVersion: 7 }, 8), false);
  const fresh = gate.start(7);
  assert.equal(old.accepts({ sceneVersion: 7 }, 7), false);
  assert.equal(fresh.accepts({ sceneVersion: 7 }, 7), true);
  gate.cancel();
  assert.equal(fresh.accepts({ sceneVersion: 7 }, 9), false);
});

test('服务端在返回前逐场景物化，明确拒绝无法按原尺寸排布的草案', async () => {
  for (const [scene, input, intent] of [[standard, '加一层', edit('ADD_ONE_TOP_FLOOR')],
    [standard, '保护 N1 首层', scope()], [blank, '载入老旧小区加建模板', template('T1')],
    [blank, '选用校园双朝向场', template('T2')]]) {
    const service = createAiService({ configured: true, complete: async () => packet(intent) });
    const response = await service.prepare({ scene, sceneVersion: 10, text: input });
    assert.equal(response.sceneVersion, 10);
    assert.deepEqual(response.materialized, materializeIntent(scene, intent));
  }
  const impossible = packet({ kind: 'draft_massing', site: { width: 12 }, project: { width: 20 } });
  const service = createAiService({ configured: true, complete: async () => impossible });
  await assert.rejects(service.prepare({ scene: blank, text: '建楼，用地宽12米，拟建楼宽20米' }),
    { ...rejected, detail: /红线/ });
  assert.deepEqual(blank, templateScene('3'));
});

test('回环 prepare：无密钥 503、模型越权 502、四链共享 20 次/60 秒', async t => {
  let clock = 0, reply = packet({ ...mass, project: { x: 2 } });
  const client = { configured: false, complete: async () => reply };
  const server = studioServer(client, () => clock);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const post = (route = 'prepare-intent') => fetch(`http://127.0.0.1:${server.address().port}/api/ai/${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene: blank, text }),
  });
  let response = await post();
  assert.deepEqual([response.status, (await response.json()).error], [503, 'AI_UNAVAILABLE']);
  for (const route of ['parse-constraints', 'explain-comparison', 'negotiate-infeasible']) assert.equal((await post(route)).status, 503);
  client.configured = true;
  response = await post();
  assert.deepEqual([response.status, (await response.json()).error], [502, 'AI_PROTOCOL_REJECTED']);
  reply = packet(mass);
  for (let hit = 5; hit < 20; hit++) assert.equal((await post()).status, 200);
  response = await post();
  assert.deepEqual([response.status, (await response.json()).error, response.headers.get('retry-after')], [429, 'RATE_LIMITED', '60']);
  clock = 60000;
  assert.equal((await post()).status, 200);
});
