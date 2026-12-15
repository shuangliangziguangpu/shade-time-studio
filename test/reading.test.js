import test from 'node:test';
import assert from 'node:assert/strict';
import { preset, trace, windows, analyze } from '../src/engine/index.js';
import { edgeReading, flag } from '../src/ui.js';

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
