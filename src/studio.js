import { analyze, area, deserialize, partBoxes, serialize, trace, windowEdgeMinutes, clockName } from './engine/index.js';
import { templateScene } from './templates.js';
import { setupSchemes } from './schemes.js';
import { minuteOfDay } from './engine/scene.js';
import { createEditor } from './editor.js';
import { createEditHistory } from './edit-history.js';
import { createTimeline } from './timeline.js';
import { createViewport } from './viewport.js';
import { createDecisionDrawer } from './decision-drawer.js';
import { previewScene } from './decision-state.js';
import { readDecision } from './report.js';
import { icon, flag, label, edgeReading, baseOnlyHint, fmt, signed, sensitivityLabel } from './ui.js';

const $ = (q) => document.querySelector(q),
  all = (q) => document.querySelectorAll(q);
all('[data-i]').forEach((el) => (el.innerHTML = icon(el.dataset.i)));
const history = createEditHistory();
const s = { view: 'oblique', mode: 'overlay', shown: 'b', fan: true, sunpath: true, minute: 720, envelope: false };
let hover = null, noticeTimer, limitTimer;
function notify(message, tone = 'info') {
  const toast = $('#notice');
  toast.textContent = message;
  toast.hidden = false;
  toast.className = tone;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    toast.hidden = true;
    toast.className = '';
  }, tone === 'limit' ? 1600 : 2600);
}
function showLimit(limit) {
  const { kind, blockerId, value } = limit;
  const edge = { SITE_N: '北', SITE_S: '南', SITE_W: '西', SITE_E: '东' };
  let text = '已达可调范围边界';
  if (kind === 'site') text = `已贴合用地${edge[blockerId]}侧红线`;
  if (kind === 'segment') text = value === 0 ? '已退至楼段边缘' : '已保留上层退台与 4 m 最小净尺寸';
  if (kind === 'clearance') text = blockerId === 'A'
    ? '与基线 A 净距已达 0.5 m（可先「锁定为 A」后再移近）'
    : `与${blockerId === 'B' ? '拟建楼 B' : '邻楼 ' + blockerId}净距已达 0.5 m`;
  notify(text, 'limit');
  s.limit = limit;
  clearTimeout(limitTimer);
  limitTimer = setTimeout(() => {
    s.limit = null;
    view.tick(s);
  }, 1200);
}
const editor = createEditor($('#editor'), { edit, select, notify });
const timeline = createTimeline({ setTime, peek, mode });
const view = createViewport($('#world'), $('#tags'), {
  edit, toggleWindow, beginEdit,
  select(id, winId, handles) {
    select(id, winId, handles);
    if ($('#workspace').classList.contains('closed')) $('#collapse').click();
    editor.reveal(id);
  },
});
let original = null, focusedPreview = false, restoreCamera;
const source = () => ({ scene: original?.scene ?? s.scene, sceneVersion: history.version });
const drawer = createDecisionDrawer({
  source, preview, restore: restorePreview,
  applyPrepared(built, intent) {
    if (built.kind === 'protect_scope') return commitScope(built.nextScopeIds);
    const presetId = built.overwritesScene ? intent.templateId ?? '4' : $('#preset').value;
    return edit(() => {}, { nextScene: built.nextScene, presetId, frame: built.overwritesScene,
      selection: partBoxes(built.nextScene.b).at(-1)?.id ?? null });
  },
  capture: () => ({ image: view.capture(), minute: s.minute, mode: s.mode, windowId: s.winId }),
  apply(item) {
    if (edit(d => { d.b = structuredClone(item.building); }, { selection: partBoxes(item.building).at(-1).id })) {
      mode('overlay');
      notify('已应用为当前 B，基线 A 保持不变');
    }
  },
  choosePreset(id) {
    if (!confirm('此示例需要切换预设，当前未保存的编辑将重置。继续吗？')) return false;
    load(templateScene(id), id);
    return true;
  },
});

// The view may borrow a candidate, but edits, requests and project saves all
// start from the committed scene. The editor never borrows preview values.
function preview(item, chip, focusId, extra) {
  hover = null;
  timeline.pause();
  if (!original) restoreCamera = view.rememberView();
  original ??= { scene: s.scene, result: s.result, mode: s.mode, changed: s.changed, fan: s.fan, view: s.view,
    sunpath: s.sunpath, winId: s.winId, minute: s.minute, selection: s.selection, showHandles: s.showHandles };
  const section = extra?.section;
  if (s.winterPreview) {
    s.minute = original.minute;
    s.view = original.view;
  }
  s.winterPreview = Boolean(section);
  s.scene = section ? previewScene({ ...original.scene, date: section.date }, section) : previewScene(original.scene, item);
  s.result = analyze(s.scene);
  s.changed = JSON.stringify(s.scene.a) !== JSON.stringify(s.scene.b);
  s.edgeEvidence = extra?.edgeEvidence ?? null;
  s.mode = section || s.edgeEvidence ? 'b' : chip?.mode ?? 'overlay';
  s.winId = section?.windowId ?? focusId ?? s.edgeEvidence?.windowId ?? chip?.windowId ?? item.worstWindow.windowId;
  s.selection = section ? 'P_BASE' : focusId?.split('-')[0] ?? chip?.blockerPartId ?? partBoxes(s.scene.b).at(-1).id;
  s.showHandles = false;
  s.fan = !s.edgeEvidence && !section;
  if (section) {
    s.view = 'section';
    s.minute = section.minute;
  } else if (s.edgeEvidence || chip) {
    s.minute = (s.edgeEvidence ?? chip).minute;
    if (s.view === 'section') s.view = 'oblique';
  }
  if (focusId || extra?.previewKind === 'pareto') s.view = 'oblique';
  sync();
  if (focusId) view.focus(s.win);
  else if (section || chip || focusedPreview) view.reset(s);
  focusedPreview = Boolean(focusId);
}
function restorePreview() {
  s.edgeEvidence = null;
  s.winterPreview = false;
  if (!original) return;
  hover = null;
  timeline.pause();
  Object.assign(s, original);
  original = null;
  sync();
  restoreCamera();
  restoreCamera = null;
  focusedPreview = false;
}
function beginEdit() {
  if (drawer.invalidate()) drawer.sceneChanged();
}
$('#editor').addEventListener('input', e => {
  if (e.target.matches('[data-field],[data-range]')) beginEdit();
}, true);
$('#editor').addEventListener('pointerdown', e => {
  if (e.target.matches('[data-range]')) beginEdit();
}, true);
const buttonState = (attr, value) =>
  all(`[data-${attr}]`).forEach((button) =>
    button.setAttribute('aria-pressed', button.getAttribute('data-' + attr) === value)
  );
function select(selection, winId, showHandles = !winId) {
  s.selection = selection;
  // Explicit segment picks (drawer or canvas) expand the same handles. A window pick only inspects.
  s.showHandles = showHandles;
  if (winId) s.winId = winId;
  sync();
}
function toggleWindow(id = s.winId) {
  if (!id) return;
  edit(
    (scene) => {
      const b = scene.neighbors.find((b) => id.startsWith(b.id + '-'));
      b.excluded = b.excluded.includes(id) ? b.excluded.filter((w) => w !== id) : b.excluded.concat(id);
    },
    { winId: id }
  );
}
function refreshClock() {
  const point = s.win ?? { x: 0, y: 0, z: 0, face: 'S', buildingId: 'none' };
  s.ray = trace(s.scene, s.shown, point, s.minute);
  s.edge = edgeReading(s, s.ray);
  const edge = s.edge,
    ray = s.ray;
  const stamp = new Date(Math.round(s.minute * 60000)).toISOString().slice(11, s.minute % 1 ? 19 : 16);
  $('#dc-reading').title = clockName(s.scene);
  const plan = s.winterPreview && s.shown === 'b' ? '冬至基座' : s.shown === 'before' ? '建前' : s.shown.toUpperCase();
  $('#dc-reading').textContent = s.win ? `${s.winId}　·　${plan}　${s.minute === 1440 ? '24:00' : stamp}　·　${label(ray.blockerId)}` : '尚未选择窗位';
  $('#instant').innerHTML =
    `<div><b>${s.minute === 1440 ? '24:00' : stamp}</b><span>${icon('sun')} ${((ray.altitude * 180) / Math.PI).toFixed(1)}°</span></div>
    <strong>${ray.hit ? '命中 · ' : ''}${label(ray.blockerId)}</strong>` +
    (edge
      ? `<div><span>${label(edge.part)}前缘 ${edge.height.toFixed(2)} m</span><span>顶高 ${fmt(edge.roof)} m</span></div>`
      : '') +
    (s.win && baseOnlyHint(s)
      ? '<p class="base-only">本时段该窗未被顶段遮挡，仅退顶段不能增加直射时长。</p>'
      : '');
}
function setTime(minute) {
  hover = null;
  s.minute = minute;
  if (s.shown !== (s.mode === 'overlay' ? 'b' : s.mode)) return sync(false);
  refreshClock();
  timeline.tick(s);
  view.tick(s);
}
function peek(shown, minute) {
  if (shown) {
    hover ??= { minute: s.minute };
    hover.shown = shown;
    s.minute = minute;
  } else if (hover) {
    s.minute = hover.minute;
    hover = null;
  } else return;
  if (
    s.shown !== (shown ?? (s.mode === 'overlay' ? 'b' : s.mode)) ||
    s.overlay !== (!shown && s.mode === 'overlay')
  )
    sync(false);
  else {
    refreshClock();
    timeline.tick(s);
    view.tick(s);
  }
}
function mode(m) {
  hover = null;
  timeline.pause();
  s.mode = m;
  sync(false);
}
function historyButtons() {
  $('#undo').disabled = !history.undo;
  $('#redo').disabled = !history.redo;
}
function editSnapshot() {
  const { scene, winId, selection } = original ?? s;
  return { scene, winId, selection, scopeIds: drawer.readScope(), presetId: $('#preset').value };
}
function commitScope(ids, direction) {
  const before = editSnapshot();
  history.accept(before, before.scene, { travel: direction, scopeIds: ids });
  drawer.setScope(ids);
  historyButtons();
  return true;
}
function travel(direction) {
  const entry = history[direction];
  if (!entry) return;
  if (entry.presetId === $('#preset').value && JSON.stringify(entry.scene) === JSON.stringify(source().scene)) {
    commitScope(entry.scopeIds, direction);
    return;
  }
  edit(() => {}, {
    travel: direction, winId: entry.winId, selection: entry.selection, presetId: entry.presetId,
    scopeIds: entry.scopeIds, frame: entry.presetId !== $('#preset').value,
  });
}
$('#undo').onclick = () => travel('undo');
$('#redo').onclick = () => travel('redo');
document.addEventListener('keydown', e => {
  if (!e.ctrlKey || e.altKey || e.isComposing || e.target.matches('textarea, input:not([type="range"]), [contenteditable]')) return;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  e.preventDefault();
  travel(key === 'y' || e.shiftKey ? 'redo' : 'undo');
});
function edit(mutate, options = {}) {
  const before = editSnapshot();
  beginEdit();
  const draft = structuredClone(options.nextScene ?? (options.travel ? history[options.travel].scene : s.scene));
  let result, coarse;
  try {
    mutate(draft);
    coarse = Boolean(options.coarse && s.result.windows.length > 30);
    result = analyze(draft, coarse ? 5 : 1);
  } catch (e) {
    notify(e.message, 'error');
    return false;
  }
  const same = !history.accept(before, draft, options);
  historyButtons();
  if (options.limit) showLimit(options.limit);
  else if (!same) s.limit = null;
  if (same && s.coarse === coarse) {
    if (options.limit) view.tick(s);
    return true;
  }
  hover = null;
  timeline.pause();
  if (JSON.stringify(s.scene.b) !== JSON.stringify(draft.b) && ['a', 'before'].includes(s.mode))
    s.mode = 'overlay';
  if ('selection' in options && options.selection !== s.selection) {
    s.selection = options.selection;
    s.showHandles = false;
  }
  if ('winId' in options) s.winId = options.winId;
  s.scene = draft;
  s.result = result;
  s.coarse = coarse;
  if (s.result.windows.length <= 24) s.compact = true;
  s.changed = JSON.stringify(draft.a) !== JSON.stringify(draft.b);
  s.minute = Math.min(minuteOfDay(draft.end), Math.max(minuteOfDay(draft.start), s.minute));
  if (options.presetId) $('#preset').value = options.presetId;
  drawer.sceneChanged(!same);
  if (options.scopeIds) drawer.restoreScope(options.scopeIds);
  sync();
  if (options.frame) view.reset(s);
  return true;
}
function sync(rebuild = true) {
  s.shown = hover?.shown ?? (s.mode === 'overlay' ? 'b' : s.mode);
  s.overlay = !hover && s.mode === 'overlay';
  const { scene, result, shown } = s;
  const parts = partBoxes(scene.b);
  if (!parts.some((p) => p.id === s.selection) && !scene.neighbors.some((n) => n.id === s.selection))
    s.selection = parts.at(-1)?.id ?? scene.neighbors[0]?.id ?? null;
  s.win =
    result.windows.find((w) => w.id === s.winId) ??
    result.windows.find((w) => w.buildingId === s.winId?.split('-')[0]) ??
    result.windows[0];
  s.winId = s.win?.id ?? null;
  s.worst = result.windows
    .filter((w) => !w.excluded && result[shown][w.id].minutes !== null)
    .sort((a, b) => result[shown][a.id].minutes - result[shown][b.id].minutes);
  const below = s.worst.filter((w) => result[shown][w.id].minutes < scene.threshold);
  $('#threshold-minutes').textContent = scene.threshold;
  $('#count').innerHTML = `<b>${below.length}</b> / ${s.worst.length} 窗`;
  $('#worst').disabled = !s.worst.length;
  $('#worst').title = `低于 ${scene.threshold} 分钟 · 定位直射最短的窗位`;
  const eligible = s.changed && shown === 'b';
  const delta = (num, unit, neg = false) =>
    `<span class="delta ${!num ? 'zero' : neg ? 'neg' : ''}">${signed(num)} ${unit}</span>`;
  const size = area(scene[shown]),
    aSize = area(scene.a),
    diff = size - aSize;
  $('#area').innerHTML =
    `<b>${fmt(size)}</b> ㎡ ` +
    (eligible
      ? delta(diff, '㎡', diff < 0) + (aSize ? `<small>${fmt((100 * size) / aSize)}%</small>` : '')
      : '');
  $('#area').title =
    '估算楼面为各层矩形面积之和' + (aSize ? `，相对 A 保留 ${fmt((100 * size) / aSize)}%` : '');
  $('#restore').disabled = !s.changed && !original;
  $('#restore').title = original ? '退出候选预览' : '还原回基线 A';
  $('#pin').disabled = !!original || !s.changed || shown !== 'b';
  $('#evidence').hidden = !s.win;
  $('#metric-label').textContent =
    `${s.win?.id ?? '选中窗'} · ${{ a: '基线 A', before: '建前', b: '当前' }[shown]}直射`;
  $('#duration').innerHTML = '<b>—</b> 分钟';
  if (s.win) {
    const id = s.winId;
    const { minutes, blockers } = result[shown][id],
      gain = minutes - result.a[id].minutes;
    $('#duration').innerHTML =
      `<b>${minutes ?? '—'}</b> 分钟 ` + (eligible && minutes !== null ? delta(gain, '', gain < 0) : '');
    $('#point').textContent = id;
    const [color, text] = flag(s, s.win);
    $('#status').style.setProperty('--flag', color);
    $('#status').textContent = `${text} · 参考 ${scene.threshold} 分`;
    $('#totals').innerHTML = ['before', 'a', 'b']
      .map(
        (m, i) =>
          `<div class="${m === shown ? 'active' : ''}"><small>${['建前', '基线 A', '当前 B'][i]}</small><b>${result[m][id].minutes ?? '—'}</b></div>`
      )
      .join('<i></i>');
    $('#totals').title = '窗点累计直射时长（分钟）';
    const edgeMinutes = windowEdgeMinutes(scene, shown, s.win, s.coarse ? 5 : 1);
    const current = shown === 'before' ? '建前' : shown.toUpperCase();
    $('#sensitivity').innerHTML = `<b>${current} · 左中右同时直射 ${edgeMinutes === null ? '—' : edgeMinutes + ' 分'}</b><br>${sensitivityLabel}`;
    $('#sensitivity').title = edgeMinutes === null ? '参考端点超出立面或测点无效' : '沿立面左右各偏移 0.75 m，计算三点同时直射的时长';
    const tally = new Map();
    for (const key of blockers) if (key) tally.set(key, (tally.get(key) ?? 0) + 1);
    $('#breakdown').innerHTML =
      Array.from(
        tally,
        ([key, n]) =>
          `<div><span style="background:${key === 'P_TOP' ? 'var(--red)' : 'var(--mist)'}"></span> ${label(key)}${/^P_|^N\d/.test(key) ? '遮挡' : ''}<b>${n} 分钟</b></div>`
      ).join('') || '本时段全程直射';
    $('#exclude').textContent = s.win.excluded ? '重新纳入统计' : '排除此窗';
    $('#solve-window').hidden = s.win.excluded || !(scene.a || scene.b) ||
      !(minutes < scene.threshold || s.worst.some(w => result.b[w.id].minutes < result.before[w.id].minutes));
  }
  buttonState('mode', hover?.shown ?? s.mode);
  buttonState('view', s.view);
  $('#fan').setAttribute('aria-pressed', s.fan);
  $('#fan').disabled = !s.win;
  $('#sunpath').setAttribute('aria-pressed', s.sunpath);
  $('#sunpath').disabled = s.view === 'section';
  $('#badge-mode').hidden = result.windows.length <= 24;
  $('#badge-mode').setAttribute('aria-pressed', s.compact);
  $('#badge-mode').textContent = s.compact ? '简洁' : '全部读数';
  $('#badge-mode').title = s.compact ? '按楼栋和列汇总，点击显示全部读数' : '点击切换至按列汇总';
  const empty = !scene.b && !scene.neighbors.length;
  $('#blank').hidden = !empty;
  $('#tip').textContent = empty
    ? ''
    : !scene.b
      ? '在左侧放置拟建楼，查看日照变化'
      : s.view === 'section'
        ? '剖面投影 · 选中窗位的光线与楼段前缘'
        : s.view === 'plan'
          ? '拖动楼体平移 · 滚轮缩放 · 拖动按 Shift 可 0.1 m 精调'
          : '拖动旋转 · 滚轮缩放 · 点选窗位或楼段 · 拖动按 Shift 可 0.1 m 精调';
  refreshClock();
  s.previewing = Boolean(original);
  $('.side-title strong').textContent = original ? '原 B · 编辑即退出预览' : '场景编辑';
  editor.sync(original ? { ...s, ...original, shown: 'b' } : s);
  if (rebuild) timeline.sync(s);
  else timeline.tick(s);
  if (s.envelope) refreshEnvelope();
  view.sync(s);
}

// Display-only state. The committed scene, snapshots and solver never contain
// an envelope. Time playback and camera motion don't invalidate its geometry.
let computeSolarEnvelope, buildEnvelope, envelopeScene, envelopeKey, windowMinutes;
let envelopeScope = 'all', stepMode = 'continuous';
function refreshEnvelope() {
  $('#envelope-bar').hidden = s.view === 'section' || s.winterPreview;
  if ($('#envelope-bar').hidden) return;
  const current = $('#envelope-bar [data-envelope-scope="current"]');
  current.disabled = !s.win || s.win.excluded;
  if (current.disabled) envelopeScope = 'all';
  const scope = envelopeScope === 'all' ? 'all' : s.winId;
  const key = [scope, windowMinutes, stepMode].join('/');
  if (s.scene === envelopeScene && key === envelopeKey) return;
  const stats = $('#envelope-stats');
  if (s.coarse) {
    if (envelopeScene) view.setEnvelope(null);
    envelopeScene = null;
    stats.textContent = '拖动中，松手后按 1 分钟中点复核';
    return;
  }
  const data = computeSolarEnvelope(s.scene, { scope, windowMinutes, stepMode });
  const { breachCellCount, maxExceedMeters, breachAreaSqm, windowCount, directSamples } = data.summary;
  const time = m => [Math.floor(m / 60), m % 60].map(v => String(v).padStart(2, '0')).join(':');
  buttonState('envelope-scope', envelopeScope);
  buttonState('envelope-minutes', String(windowMinutes ?? (data.endMinute - data.startMinute)));
  buttonState('envelope-step', stepMode);
  $('#envelope-time').textContent = time(data.startMinute) + '–' + time(data.endMinute);
  stats.classList.toggle('breached', breachCellCount > 0);
  const plan = s.winterPreview ? '冬至基座' : s.previewing ? '预览 B' : '当前 B';
  stats.textContent = !windowCount ? '请先添加未排除的受测窗' : !directSamples ? '核心时段无建前直射样本' :
    !s.scene.b ? '尚未放置拟建楼 B' :
      `${plan} 穿破 ${breachCellCount} 格 · 最大超限 ${maxExceedMeters.toFixed(2)} m · ${fmt(breachAreaSqm)} ㎡`;
  $('#envelope-scope').textContent = `${scope === 'all' ? windowCount + ' 窗' : scope} · 仅保护窗中心建前已有的直射分钟 · 无约束格留空`;
  view.setEnvelope(group => buildEnvelope(group, data));
  envelopeScene = s.scene;
  envelopeKey = key;
}
$('#envelope').onclick = async () => {
  const toggle = $('#envelope');
  if (!computeSolarEnvelope) {
    toggle.disabled = true;
    try {
      const [engine, renderer] = await Promise.all([import('./engine/envelope.js'), import('./envelope-view.js')]);
      computeSolarEnvelope = engine.computeSolarEnvelope;
      buildEnvelope = renderer.buildEnvelope;
    } catch {
      notify('日照包络模块载入失败，请刷新后重试。', 'error');
      return;
    } finally {
      toggle.disabled = false;
    }
  }
  s.envelope = !s.envelope;
  toggle.setAttribute('aria-pressed', s.envelope);
  $('#envelope-bar').hidden = !s.envelope;
  if (s.envelope) refreshEnvelope();
  else {
    envelopeScene = null;
    view.setEnvelope(null);
  }
};
$('#envelope-bar').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  if (data.envelopeScope) envelopeScope = data.envelopeScope;
  if (data.envelopeMinutes) windowMinutes = Number(data.envelopeMinutes);
  if (data.envelopeStep) stepMode = data.envelopeStep;
  refreshEnvelope();
};

function load(scene, presetId = '4') {
  const result = analyze(scene);
  drawer.invalidate();
  $('#preset').value = presetId;
  hover = null;
  timeline.pause();
  history.reset();
  historyButtons();
  Object.assign(s, {
    scene,
    result,
    compact: true,
    limit: null,
    minute: Math.min(minuteOfDay(scene.end), Math.max(720, minuteOfDay(scene.start))),
    winId: 'N1-1F-W2',
    selection: partBoxes(scene.b).at(-1)?.id,
    showHandles: false,
    mode: 'overlay',
    view: 'oblique',
    fan: true,
    sunpath: true,
    coarse: false,
    changed: JSON.stringify(scene.a) !== JSON.stringify(scene.b),
  });
  drawer.sceneChanged();
  sync();
  view.reset(s);
  $('#editor').scrollTop = 0;
}
$('#blank-neighbor').onclick = () => $('#editor [data-action="add-neighbor"]')?.click();
$('#blank-builder').onclick = () => drawer.openBuilder();
$('#preset').onchange = (e) => load(templateScene(e.target.value), e.target.value);
setupSchemes(() => source().scene, scene => {
  load(scene);
  notify('已载入本地方案并重新计算全部窗位');
});
$('#worst').onclick = () => {
  const w = s.worst[0];
  if (w) {
    select(w.buildingId, w.id);
    view.focus(w);
  }
};
$('#exclude').onclick = () => toggleWindow();
$('#solve-window').onclick = () => drawer.forWindow(s.winId);
$('#pin').onclick = () => {
  if (
    edit((d) => {
      d.a = structuredClone(d.b);
    })
  )
    notify('当前拟建方案已保存为基线 A');
};
$('#restore').onclick = () => {
  if (original) return drawer.leavePreview();
  if (
    edit(
      (d) => {
        d.b = structuredClone(d.a);
      },
      { selection: partBoxes(s.scene.a).at(-1)?.id }
    )
  )
    notify('已还原基线 A');
};
$('#fan').onclick = () => {
  s.fan = !s.fan;
  sync(false);
};
$('#badge-mode').onclick = () => {
  s.compact = !s.compact;
  sync(false);
};
$('#sunpath').onclick = () => {
  s.sunpath = !s.sunpath;
  sync(false);
};
$('#sunframe').onclick = () => {
  if (!s.sunpath || s.view === 'section') {
    s.sunpath = true;
    if (s.view === 'section') s.view = 'oblique';
    sync(false);
  }
  view.frameSun();
};
$('#minimize').onclick = () => {
  const folded = $('#evidence').classList.toggle('folded');
  $('#minimize').setAttribute('aria-label', folded ? '展开窗位分析' : '折叠窗位分析');
};
$('#collapse').onclick = () => {
  const closed = $('#workspace').classList.toggle('closed');
  $('#collapse').title = closed ? '展开参数面板' : '折叠参数面板';
  $('#collapse').setAttribute('aria-label', $('#collapse').title);
};
all('[data-mode]').forEach((el) => (el.onclick = () => mode(el.dataset.mode)));
all('[data-view]').forEach(
  (el) =>
    (el.onclick = () => {
      s.view = el.dataset.view;
      buttonState('view', s.view);
      view.reset(s);
      sync(false);
    })
);
$('#reset').onclick = () => view.reset(s);
$('#save').onclick = () => {
  const a = document.createElement('a');
  a.download = `ShadeTime-${s.scene.date}.json`;
  a.href = URL.createObjectURL(new Blob([serialize(source().scene)], { type: 'application/json' }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  notify('已导出场景和 A/B 几何参数');
};
$('#open').onclick = () => $('#file').click();
$('#file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = '';
  try {
    if (file.size > 131072) throw Error('场景文件过大');
    const text = await file.text();
    const decision = JSON.parse(text)?.format === 'ShadeTime-Decision' ? await readDecision(text) : null;
    load(decision?.scene ?? deserialize(text));
    if (decision) drawer.importDecision(decision);
    notify('已导入并重新计算全部窗位');
  } catch (error) {
    notify(error.message, 'error');
  }
};
if (innerWidth <= 900) $('#collapse').click();
if (innerWidth <= 1040 || innerHeight < 635) $('#minimize').click();
load(templateScene('1'), '1');
