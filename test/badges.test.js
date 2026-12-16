import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Group } from 'three';
import { analyze, preset } from '../src/engine/index.js';
import { buildModel, clear } from '../src/model.js';

function badges(scene, winId) {
  const group = new Group();
  const result = analyze(scene);
  const model = { scene, winId, result, shown: 'b', overlay: true, changed: true };
  const rows = new Map();
  buildModel(group, model, () => {}, (_, text, cls, options) => {
    if (cls.startsWith('badge')) rows.set(options.windowId, {text, priority: options.priority});
  });
  clear(group);
  return rows;
}

test('双邻楼：选中零变化窗、低于参考线的窗和最大差值窗均先于普通窗', () => {
  const scene = preset(2);
  scene.threshold = 240;
  scene.b.segments[1].n = 5;
  const rows = badges(scene, 'N1-1F-W2');
  assert.equal(rows.get('N1-1F-W2')?.text, '0 分');
  assert.equal(rows.get('N2-4F-W1')?.text, '+361 分');
  for (const id of ['N1-1F-W2', 'N1-3F-W2', 'N1-3F-W3', 'N2-3F-W1', 'N2-3F-W2', 'N2-4F-W1']) {
    assert.ok(rows.get(id).priority > rows.get('N2-4F-W2').priority, id);
  }
});

test('反向比较按绝对变化排优先级，排除窗不挤占最大差值名额', () => {
  const scene = preset(2);
  scene.a.segments[1].n = 5;
  scene.threshold = 0;
  scene.neighbors[1].excluded = ['N2-4F-W1'];
  const rows = badges(scene, 'N1-1F-W2');
  assert.ok(!rows.has('N2-4F-W1'));
  assert.equal(rows.get('N2-4F-W2')?.text, '-249 分');
  assert.ok(rows.get('N2-4F-W2').priority > rows.get('N2-4F-W3').priority);
});
