import { partBoxes, solarOffsetMinutes } from './engine/index.js';

const glyphs = {
  layers: 'M3 7l9-5 9 5-9 5z M3 12l9 5 9-5M3 17l9 5 9-5',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  undo: 'M3 4v7h7M3 11a9 9 0 1 1 2 7',
  back: 'M9 5 3 11l6 6M3 11h11a7 7 0 0 1 7 7v1',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 1 1 8 0v4M12 15v2',
  save: 'M4 4h13l4 4v12H3V4zM7 4v6h9V4M7 20v-6h10v6',
  open: 'M3 18V5h7l2 3h8v3M3 19l3-7h16l-3 7H3Z',
  sliders:
    'M3 6h4m4 0h10M3 12h11m4 0h3M3 18h5m4 0h9 M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M12 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  panel: 'M3 4h18v16H3zM9 4v16M16 9l-3 3 3 3',
  aim: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v5m0 12v5M1 12h5m12 0h5M12 11v2m-1-1h2',
  overlay: 'M3 8h12v13H3zM8 8V3h13v13h-6',
  fan: 'M3 21C3 10 10 3 21 3v18H3ZM21 3 3 21l18-9M3 21 12 5',
  cube: 'M12 2 2 7v10l10 5 10-5V7L12 2ZM2 7l10 5 10-5M12 12v10',
  cut: 'M2 20h20M4 20V7h5v13m4 0V3h5v6h2v11M2 16l20-9',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  reset: 'M3 10V4m0 0h6M15 4h6v6M3 14v6h6m6 0h6v-6M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0m-5-10v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  move: 'M12 2v20m-4-4 4 4 4-4M8 6l4-4 4 4M2 12h20m-4-4 4 4-4 4M6 8l-4 4 4 4',
  arrow: 'M3 12h18M15 6l6 6-6 6',
};
export const icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true"><path d="${glyphs[name] || ''}"/></svg>`;
export function flag(s, win) {
  const initial = s.result.before[win.id].minutes,
    value = s.result[s.shown][win.id].minutes;
  if (win.excluded) return ['#b8c0bc', '已排除统计'];
  if (value == null) return ['#c8472c', '窗点无效'];
  if (value < s.scene.threshold) return ['#c8472c', '低于参考线'];
  return initial > 0 && value <= initial * 0.5
    ? ['#d97a29', '较建前损失 ≥ 50%']
    : ['#eba82b', '高于或等于参考线'];
}
export const fmt = (n) => String(+n.toFixed(2));
export const signed = (n) => (n > 0 ? '+' : '') + fmt(n);
export const timeOffsetLabel = scene => `真太阳时相对北京时间 ${signed(solarOffsetMinutes(scene))} 分`;
export const sensitivityLabel = '窗宽 1.5 m 端点参考敏感性，非国标满窗';
export function baseOnlyHint({ scene, shown, result, winId, ray, coarse }) {
  return !coarse && ray.blockerId === 'P_BASE' && scene[shown]?.segments.length >= 2 &&
    !result[shown][winId].blockers.includes('P_TOP');
}
export const label = (id) =>
  ({
    P_BASE: '基座段',
    P_MID: '中间段',
    P_TOP: '顶段',
    NIGHT: '夜间',
    LOW: '低太阳高度',
    BACK: '立面背向太阳',
    INVALID_ORIGIN: '窗点无效',
  })[id] || (id ? `邻楼 ${id}` : '直射');
export function edgeReading(state, ray) {
  const building = state.scene[state.shown];
  if (
    !building ||
    !state.win ||
    ray.direction.z <= 0 ||
    ['LOW', 'NIGHT', 'BACK', 'INVALID_ORIGIN'].includes(ray.blockerId)
  )
    return null;
  const boxes = partBoxes(building);
  // A selected upper storey is not evidence that the ray ever reaches it.
  const box = ray.blockerId
    ? boxes.find((b) => b.id === ray.blockerId)
    : (boxes.find((b) => b.id === state.selection) ?? boxes.at(-1));
  if (!box) return null;
  const { x, y, z } = state.win,
    d = ray.direction,
    k = (box.minZ - z) / d.z;
  const cross = x + k * d.x;
  if (k < 0 || cross < box.minX || cross > box.maxX) return null;
  const height = y + k * d.y;
  return { x: cross, z: box.minZ, height, roof: box.maxY, over: height > box.maxY, part: box.id };
}
