import { analyze, area, validate, windows } from './engine/index.js';
import { changeField, total } from './edit-limits.js';
import { cities, solarTerms, templateNames, templateScene } from './templates.js';

export const editActions = {
  ADD_ONE_TOP_FLOOR: '加一层', REMOVE_ONE_TOP_FLOOR: '减一层', SPLIT_TOP_FLOOR: '拆分顶层',
};
export const sideNames = { N: '北', S: '南', E: '东', W: '西' };
const kinds = {
  seed_template: ['templateId', 'city', 'solarTerm', 'neighborFloors', 'projectFloors'],
  draft_massing: ['city', 'solarTerm', 'site', 'project', 'neighbors'],
  edit_action: ['actionId'], protect_scope: ['buildingId', 'groundOnly'],
};
const floorRange = [1, 12];
const listed = (table, value) => typeof value === 'string' && Object.hasOwn(table, value);
const bounds = { width: [4, 200], depth: [4, 200], floors: floorRange, neighborFloors: floorRange,
  projectFloors: floorRange, gapMeters: [0.5, Infinity], refHeight: [0.5, 2.2] };

function check(ok, message) {
  if (!ok) throw new RangeError(message);
}

function record(value, allowed) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key)), '建楼草案含未知字段或字段类型错误');
  for (const [key, number] of Object.entries(value)) {
    if (number == null || !Object.hasOwn(bounds, key)) continue;
    const [min, max] = bounds[key];
    check(Number.isFinite(number) && number >= min && number <= max &&
      (bounds[key] !== floorRange || Number.isInteger(number)), `请核对 ${key} 的数值范围`);
  }
}

function scopeIds(scene, { buildingId, groundOnly }) {
  check(scene.neighbors.some(neighbor => neighbor.id === buildingId), '当前场景没有所选邻楼');
  check(typeof groundOnly === 'boolean', '请选择全楼或首层窗位');
  const ids = windows(scene).filter(win => win.buildingId === buildingId && !win.excluded &&
    (!groundOnly || win.floor === 1)).map(win => win.id);
  check(ids.length, '所选范围没有未排除窗位，请更换楼栋或楼层');
  return ids;
}

export function validateIntent(scene, intent) {
  check(listed(kinds, intent?.kind), '未知的场景操作');
  record(intent, ['kind', ...kinds[intent.kind]]);
  check(intent.city == null || listed(cities, intent.city), '请选择城市表中的城市');
  check(intent.solarTerm == null || listed(solarTerms, intent.solarTerm), '请选择 2026 节气表中的节气');
  if (intent.kind === 'seed_template') {
    check(typeof intent.templateId === 'string' && Object.hasOwn(templateNames, intent.templateId), '未知的场景模板');
    check(intent.templateId !== '3' || (intent.projectFloors == null && intent.neighborFloors == null), '空白模板中没有可调整层数的楼体');
  } else if (intent.kind === 'edit_action') {
    check(scene.b && listed(editActions, intent.actionId), '请先放置拟建楼 B，再选择可用操作');
  } else if (intent.kind === 'protect_scope') {
    scopeIds(scene, intent);
  } else {
    record(intent.project, ['width', 'depth', 'floors', 'anchorEdge']);
    if (intent.site != null) record(intent.site, ['width', 'depth']);
    const anchor = intent.project.anchorEdge;
    check(anchor == null || anchor === 'center' || listed(sideNames, anchor), '未知的拟建楼定位边');
    const neighbors = intent.neighbors ?? [];
    check(Array.isArray(neighbors) && neighbors.length <= 4, '最多可布置四栋邻楼');
    for (const neighbor of neighbors) {
      record(neighbor, ['side', 'align', 'width', 'depth', 'floors', 'gapMeters', 'refHeight']);
      check(listed(sideNames, neighbor.side), '每栋邻楼均需选定方位');
      check(neighbor.align == null || ['west', 'center', 'east'].includes(neighbor.align), '未知的沿边对齐方式');
    }
  }
  return intent;
}

function setting(details, label, value, fallback, unit = '') {
  details.push(`${label} · ${value ?? fallback}${unit}${value == null ? '（程序默认）' : ''}`);
  return value ?? fallback;
}

function setCalendar(scene, intent, details) {
  const city = setting(details, '城市', intent.city, '大连');
  const term = setting(details, '2026 节气', intent.solarTerm, '大寒');
  [scene.lat, scene.lon] = cities[city];
  scene.date = solarTerms[term];
}

function seed(intent, details) {
  const scene = templateScene(intent.templateId);
  details.push(`模板 · ${intent.templateId} ${templateNames[intent.templateId]}`);
  setCalendar(scene, intent, details);
  for (const [index, neighbor] of scene.neighbors.entries()) {
    const floors = setting(details, neighbor.id, intent.neighborFloors, neighbor.floors, ' 层');
    changeField(scene, `neighbors.${index}.floors`, floors);
  }
  if (scene.b) {
    const floors = setting(details, '拟建楼 B', intent.projectFloors, total(scene.b), ' 层');
    changeField(scene, 'b.total', floors);
    details.push(`模板基线 A · ${total(scene.a)} 层`);
  }
  return scene;
}

const segment = floors => ({ floors, n: 0, s: 0, e: 0, w: 0 });
const direction = { N: -1, S: 1, E: 1, W: -1, center: 0 };

function massing(intent, details) {
  const scene = templateScene('3');
  setCalendar(scene, intent, details);
  scene.site.width = setting(details, '用地宽', intent.site?.width, scene.site.width, ' m');
  scene.site.depth = setting(details, '用地深', intent.site?.depth, scene.site.depth, ' m');
  const project = intent.project;
  const width = setting(details, '拟建楼宽', project.width, 20, ' m');
  const depth = setting(details, '拟建楼深', project.depth, 10, ' m');
  const floors = setting(details, '拟建楼', project.floors, 3, ' 层');
  const anchor = project.anchorEdge ?? 'center';
  setting(details, '拟建楼定位', project.anchorEdge == null ? null : sideNames[anchor] ?? '居中', '居中');
  const x = ['W', 'E'].includes(anchor) ? direction[anchor] * (scene.site.width - width) / 2 : 0;
  const z = ['N', 'S'].includes(anchor) ? direction[anchor] * (scene.site.depth - depth) / 2 : 0;
  scene.b = { x, z, width, depth, segments: [segment(floors)] };
  scene.a = structuredClone(scene.b);
  setting(details, '邻楼数量', intent.neighbors?.length, 0, ' 栋');
  scene.neighbors = (intent.neighbors ?? []).map((spec, index) => {
    const id = `N${index + 1}`, alongX = ['N', 'S'].includes(spec.side);
    const align = { west: alongX ? '西端' : '北端', center: '居中', east: alongX ? '东端' : '南端' };
    setting(details, `${id} · ${sideNames[spec.side]}侧沿边对齐`, spec.align == null ? null : align[spec.align], '居中');
    const gap = setting(details, `${id} 与拟建楼净距`, spec.gapMeters, 12, ' m');
    const neighborWidth = setting(details, `${id} 宽`, spec.width, 18, ' m');
    const neighborDepth = setting(details, `${id} 深`, spec.depth, 8, ' m');
    const neighborFloors = setting(details, `${id} 层数`, spec.floors, 3, ' 层');
    const refHeight = setting(details, `${id} 测点高`, spec.refHeight, 1.5, ' m');
    const shift = { west: -1, center: 0, east: 1 }[spec.align ?? 'center'];
    const sign = direction[spec.side];
    return { id, width: neighborWidth, depth: neighborDepth,
      x: x + (alongX ? shift * (width - neighborWidth) / 2 : sign * ((width + neighborWidth) / 2 + gap)),
      z: z + (alongX ? sign * ((depth + neighborDepth) / 2 + gap) : shift * (depth - neighborDepth) / 2),
      floors: neighborFloors, face: { N: 'S', S: 'N', E: 'W', W: 'E' }[spec.side],
      columns: 3, refHeight, fromFloor: 1, toFloor: neighborFloors, excluded: [] };
  });
  if (scene.neighbors.length) details.push('窗位 · 面向拟建楼，每层 3 窗，纳入全部楼层（程序默认）');
  return scene;
}

function editProject(scene, actionId, details) {
  const next = structuredClone(scene), building = next.b, parts = building.segments, top = parts.at(-1);
  const before = total(building);
  if (actionId === 'SPLIT_TOP_FLOOR') {
    check(parts.length < 3 && top.floors > 1, '拆分需要顶段至少两层且当前少于三段');
    top.floors--;
    parts.push(segment(1));
  } else {
    const add = actionId === 'ADD_ONE_TOP_FLOOR';
    check(add ? top.floors < 12 : before > 1, add ? '顶段已达 12 层' : '拟建楼至少保留一层');
    changeField(next, 'b.total', before + (add ? 1 : -1));
  }
  details.push(`拟建楼 B · ${before} → ${total(building)} 层`, `楼段 · ${scene.b.segments.length} → ${parts.length} 段`);
  return next;
}

function preview(scene) {
  const result = analyze(scene);
  const measured = result.windows.filter(win => !win.excluded && result.b[win.id].minutes !== null);
  let worstWindow = null, belowThresholdCount = 0;
  for (const win of measured) {
    const { minutes } = result.b[win.id];
    if (minutes < scene.threshold) belowThresholdCount++;
    if (!worstWindow || minutes < worstWindow.minutes) worstWindow = { id: win.id, minutes };
  }
  return { buildingCount: scene.neighbors.length + Number(Boolean(scene.b)), projectArea: area(scene.b),
    totalWindows: result.windows.length, measuredWindows: measured.length, belowThresholdCount,
    threshold: scene.threshold, worstWindow };
}

export function materializeIntent(scene, intent) {
  validate(scene);
  validateIntent(scene, intent);
  const { kind } = intent, details = [];
  let summary, nextScene, nextScopeIds;
  if (kind === 'seed_template') {
    nextScene = seed(intent, details);
    summary = templateNames[intent.templateId];
  } else if (kind === 'draft_massing') {
    nextScene = massing(intent, details);
    summary = `拟建楼 ${total(nextScene.b)} 层 · ${nextScene.neighbors.length} 栋邻楼`;
  } else if (kind === 'edit_action') {
    nextScene = editProject(scene, intent.actionId, details);
    summary = `拟建楼 B · ${editActions[intent.actionId]}`;
  } else {
    nextScopeIds = scopeIds(scene, intent);
    summary = `保护 ${intent.buildingId} ${intent.groundOnly ? '首层' : '全楼'} · ${nextScopeIds.length} 窗`;
    details.push(...nextScopeIds);
  }
  return { kind, summary, details, ...(nextScene ? { nextScene } : { nextScopeIds }),
    previewStats: preview(nextScene ?? scene), overwritesScene: kind === 'seed_template' || kind === 'draft_massing' };
}

export function canonicalJSON(input) {
  return JSON.stringify(input, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export async function intentDigest({ scene, sceneVersion, text }, draft) {
  const json = canonicalJSON({ scene, sceneVersion, text, draft });
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
