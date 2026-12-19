import { preset, validate } from './engine/scene.js';

export const templateNames = { 1: '标准退台基准场', 2: '双邻楼紧凑插建场', 3: '空白红线沙盘', T1: '老旧小区加建', T2: '校园双朝向场' };
export const cities = {
  大连: [38.914, 121.614], 北京: [39.904, 116.407], 上海: [31.23, 121.474],
  哈尔滨: [45.804, 126.535], 沈阳: [41.806, 123.432], 天津: [39.084, 117.201],
  济南: [36.651, 117.120], 西安: [34.342, 108.940], 郑州: [34.747, 113.625],
  南京: [32.060, 118.797], 杭州: [30.274, 120.155], 武汉: [30.593, 114.306],
  长沙: [28.228, 112.939], 成都: [30.573, 104.067], 重庆: [29.563, 106.552],
  广州: [23.129, 113.264], 深圳: [22.543, 114.058], 乌鲁木齐: [43.826, 87.617],
};
export const solarTerms = {
  大寒: '2026-01-20', 春分: '2026-03-20', 夏至: '2026-06-21', 秋分: '2026-09-23', 冬至: '2026-12-22',
};

// Templates are ordinary editable scenes. The three original presets stay
// owned by the engine, without extra metadata in the serialized scene.
export function templateScene(id) {
  if (id === 'T1') {
    const scene = preset(1);
    scene.a.segments.pop();
    return validate(scene);
  }
  if (id === 'T2') {
    const scene = preset(1);
    scene.neighbors[0].width = 24;
    scene.neighbors.push({
      ...scene.neighbors[0], id: 'N2', x: -23, z: -6, width: 8, depth: 18,
      floors: 4, toFloor: 4, face: 'E', excluded: [],
    });
    scene.b.segments[1].floors = 2;
    scene.a = structuredClone(scene.b);
    return validate(scene);
  }
  return validate(preset(Number(id)));
}
