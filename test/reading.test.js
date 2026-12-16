import test from 'node:test';
import assert from 'node:assert/strict';
import { preset, trace, windows, analyze, partBoxes } from '../src/engine/index.js';
import { edgeReading, flag, baseOnlyHint } from '../src/ui.js';
import { mainRay } from '../src/solar-view.js';
import { Group } from 'three';

test('前缘证据跟随实际命中：0.9 米先撞基座时不显示越过顶段', () => {
  const scene = preset();
  scene.neighbors[0].refHeight = 0.9;
  for (const retreat of [5, 6]) {
    scene.b.segments[1].n = retreat;
    const win = windows(scene)[1];
    const ray = trace(scene, 'b', win, 720);
    assert.equal(ray.blockerId, 'P_BASE');
    const edge = edgeReading({ scene, shown: 'b', win, selection: 'P_TOP' }, ray);
    assert.equal(edge.part, 'P_BASE');
    assert.equal(edge.height.toFixed(2), '8.67');
    assert.equal(edge.roof, 9);
    assert.equal(edge.over, false);
  }
});
test('退 5 米后，建前/A/B 只显示对应方案的前缘或无前缘', () => {
  const scene = preset();
  scene.b.segments[1].n = 5;
  const win = windows(scene)[1];
  const read = (shown) =>
    edgeReading({ scene, shown, win, selection: 'P_TOP' }, trace(scene, shown, win, 720));
  assert.equal(read('before'), null);
  assert.equal(read('a').height.toFixed(2), '9.27');
  assert.equal(read('b').height.toFixed(2), '12.26');
  assert.equal(read('b').over, true);
});
test('参考时长、损失过半和手动排除是三种独立的提示', () => {
  const scene = preset(),
    result = analyze(scene),
    win = result.windows[1];
  const read = () => flag({ scene, result, shown: 'b' }, win)[0];
  assert.equal(read(), '#d97a29');
  scene.threshold = 240;
  assert.equal(read(), '#c8472c');
  win.excluded = true;
  assert.equal(read(), '#b8c0bc');
});

function section(scene, minute = 720, shown = 'b') {
  const result = analyze(scene);
  const win = result.windows[1];
  const ray = trace(scene, shown, win, minute);
  const state = { scene, minute, shown, result, win, winId:win.id, ray, view: 'section', selection: 'P_TOP' };
  state.edge = edgeReading(state, ray);
  return state;
}

test('剖面胶囊按实际遮挡段或越顶区分颜色，不能只按遮挡与否二分', () => {
  const scene = preset();
  const tone = () => {
    const tags = [];
    mainRay(new Group(), section(scene), partBoxes(scene.b), (_, text, css) => tags.push({ text, css }));
    return tags.find(t => t.text.startsWith('前缘')).css;
  };
  assert.equal(tone(), 'level blocked');
  scene.b.segments[1].n = 5;
  assert.equal(tone(), 'level clear');
  scene.neighbors[0].refHeight = .9;
  assert.equal(tone(), 'level lower');
  scene.b.segments[0].floors = 2;
  scene.b.segments.splice(1, 0, {floors:1,n:0,s:0,e:0,w:0});
  assert.equal(section(scene).ray.blockerId, 'P_MID');
  assert.equal(tone(), 'level lower');
});

test('退台提示按当前方案、当前窗的完整时段及当下命中联动', () => {
  const scene = preset();
  assert.equal(baseOnlyHint(section(scene, 600)), false, '上午命中基座但中午有顶段遮挡');
  scene.neighbors[0].refHeight = .9;
  assert.equal(baseOnlyHint(section(scene)), true);
  assert.equal(baseOnlyHint(section(scene, 480)), false, '此刻直射');
  assert.equal(baseOnlyHint(section(scene, 720, 'before')), false);
  scene.b.segments.pop();
  assert.equal(baseOnlyHint(section(scene)), false, '单段无退台');
  assert.equal(baseOnlyHint(section(scene, 720, 'a')), true, '基线 A 仍为双段');
  assert.equal(baseOnlyHint({ ...section(scene, 720, 'a'), coarse: true }), false, '拖动粗算不下结论');
});
