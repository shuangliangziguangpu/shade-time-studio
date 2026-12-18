import { validate } from './engine/index.js';
import { timeOffsetLabel, fmt, flag } from './ui.js';
import { changeField, total, canMerge, limitsForField, constrainField, proportionWarning } from './edit-limits.js';
export { changeField };

// Approximate city locations in decimal degrees [latitude, longitude].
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
const partId = (i, count) => (!i ? 'P_BASE' : i === count - 1 ? 'P_TOP' : 'P_MID');
const round = (n) => Math.round(n * 1e6) / 1e6;
const section = (floors) => ({ floors, n: 0, s: 0, e: 0, w: 0 });
const get = (scene, key) =>
  key === 'b.total' ? total(scene.b) : key.split('.').reduce((a, k) => a[k], scene);

export function splitBuilding(building) {
  const parts = building.segments;
  if (parts.length === 3) throw new Error('拟建楼最多拆成三个分段');
  const i = parts.findLastIndex((part) => part.floors > 1);
  if (i < 0) throw new Error('请先增加一层，再拆分楼段');
  parts[i].floors--;
  parts.splice(i + 1, 0, section(1));
  return partId(i + 1, parts.length);
}

export function newNeighbor(scene) {
  const id = ['N1', 'N2', 'N3', 'N4'].find((id) => !scene.neighbors.some((n) => n.id === id));
  if (!id) throw new Error('最多可放置 4 栋邻楼');
  // Search along the north side, including occupied sites near the reference footprint.
  for (let row = 0; row <= 20; row++) {
    for (const x of [0, -20, 20, -40, 40]) {
      const n = {
        id,
        x,
        z: round(-scene.site.depth / 2 - 10 - row * 10),
        width: 18,
        depth: 8,
        floors: 3,
        columns: 3,
        face: 'S',
        refHeight: 1.5,
        fromFloor: 1,
        toFloor: 3,
        excluded: [],
      };
      try {
        validate({ ...scene, neighbors: [...scene.neighbors, n] });
        return n;
      } catch {
        /* The adjoining plot is occupied. Try the next one. */
      }
    }
  }
  throw new Error('北侧没有可用空间，请先移动已有邻楼');
}

const paths = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  project: '<path d="m3 7 9-5 9 5-9 5zM3 7v10l9 5 9-5V7M12 12v10M3 12l9 5 9-5"/>',
  neighbor:
    '<path d="M2 21h20M4 21V4h10v17m0-13h6v13M7.5 8H8m3 0h.5m-4 4H8m3 0h.5m-4 4H8m3 0h.5m5.5-4h.5m-.5 4h.5"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  split: '<path d="M3 4h18v5H3zM3 15h18v5H3z"/>',
  merge: '<path d="M3 6h18v12H3zM3 12h18"/>',
  remove: '<path d="M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7"/>',
  settings:
    '<path d="M3 8h6m5 0h7M3 16h10m5 0h3"/><circle cx="11.5" cy="8" r="2.5"/><circle cx="15.5" cy="16" r="2.5"/>',
};
const icon = (name) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7">${paths[name]}</svg>`;
const btn = (action, label, text, value = '') =>
  `<button type="button" data-action="${action}" data-value="${value}" title="${label}" aria-label="${label}">${text}</button>`;
const tabs = (action, items) =>
  `<div class="ed-tabs">${items.map(([v, label]) => btn(action, label, label, v)).join('')}</div>`;
const block = (key, glyph, label, body, expanded = true) => `
  <details class="ed-block" data-group="${key}" ${expanded ? 'open' : ''}>
    <summary>${icon(glyph)}<strong>${label}</strong><span data-output="${key}"></span>${icon('down')}</summary>
    <div class="ed-body">${body}</div>
  </details>`;
const fold = (key, label, content) =>
  `<details class="ed-fold" data-group="${key}"><summary>${icon('settings')}${label}${icon('down')}</summary>${content}</details>`;

// Each row combines an exact value, nudge buttons and a linked slider.
function dial(label, key, unit, step = 0.5, big = false) {
  const id = `ed-${key.replaceAll('.', '-')}`;
  const exact = key === 'lat' || key === 'lon';
  const rail = exact ? '' : `<input type="range" aria-label="${label}滑块" data-range="${key}" step="${step === 1 ? 1 : 'any'}">`;
  return `<div class="ed-dial${big ? ' ed-major' : exact ? ' ed-exact' : ''}" data-key="${key}" data-step="${step}">
    <label for="${id}">${label}</label>${big ? '' : rail}
    <div class="ed-number">${btn('minus', `减少${label}`, icon('minus'))}
      <input type="number" spellcheck="false" autocomplete="off" inputmode="decimal" id="${id}" aria-label="${label}" data-field="${key}" step="any">
      <small>${unit}</small>${btn('plus', `增加${label}`, icon('plus'))}
    </div>${big ? rail : ''}
  </div>`;
}

function siteEditor() {
  return block(
    'site',
    'sun',
    '场地与日照',
    `
    <div class="ed-pair"><label>城市 · 18 城<select data-city aria-label="城市">${Object.keys(cities)
      .map((name) => `<option>${name}</option>`)
      .join('')}<option>自定义</option></select></label>
      <label>日期<input type="date" data-field="date"></label></div>
    ${tabs('solar-term', Object.entries(solarTerms).map(([name, date]) => [date, name]))}
    <div class="ed-note">2026 年北京时间参考节气，非规范强制<br>可自由手选其他年份日期</div>
    <div class="ed-pair"><label>开始时间<input type="time" step="60" data-field="start"></label>
      <label>结束时间<input type="text" aria-label="结束时间" inputmode="text" data-field="end" maxlength="5" placeholder="16:00"></label></div>
    ${tabs('timeMode', [['beijing', '北京时间'], ['trueSolar', '真太阳时']])}
    <div class="ed-note" data-output="timeOffset"></div>
    <div class="ed-label">直射参考线 · 分钟</div>
    <div class="ed-threshold">
      ${tabs('threshold', [120, 180, 240].map(v => [v, v]))}
      <label>自定义<input type="number" data-field="threshold" min="0" max="1440" step="1" aria-label="自定义直射参考线分钟数"></label>
    </div>
    <div class="ed-note">控制窗框着色与低于参考线的窗数统计。</div>
    <div class="ed-label">城市近似坐标</div>
    ${dial('纬度', 'lat', '°', 0.001)}${dial('经度', 'lon', '°', 0.001)}
    <div class="ed-warning" data-output="location" hidden></div>
    ${dial('红线宽', 'site.width', 'm')}${dial('红线深', 'site.depth', 'm')}
  `,
    false
  );
}

const position = prefix =>
  `<div class="ed-pair-dials">${dial('东西位置', `${prefix}.x`, 'm')}${dial('南北位置', `${prefix}.z`, 'm')}</div>`;
const size = prefix =>
  `<div class="ed-pair-dials">${dial('面宽', `${prefix}.width`, 'm')}${dial('进深', `${prefix}.depth`, 'm')}</div>`;

function projectEditor(b, index) {
  if (!b)
    return block(
      'project',
      'project',
      '拟建楼',
      `<div class="ed-empty">${btn('add-project', '放置拟建楼', icon('plus') + '放置拟建楼')}</div>`
    );
  const count = b.segments.length;
  const segment = `b.segments.${index}`;
  const levels = b.segments.map((_, i) => {
    const id = partId(i, count);
    return btn(
      'segment',
      '编辑' + { P_BASE: '基座', P_MID: '中段', P_TOP: '顶段' }[id],
      `<span data-output="${id}"></span>`,
      id
    );
  });
  const top =
    index > 0
      ? `
    ${dial('北向退台', segment + '.n', 'm', 0.5, true)}
    <div class="ed-setbacks"><span data-output="setback"></span>${[0, 4, 5].map((v) => btn('quick-n', `北退 ${v} 米`, `${v} m`, v)).join('')}</div>`
      : size('b');
  return block(
    'project',
    'project',
    '拟建楼',
    `
    ${count > 1 ? `<div class="ed-tabs ed-parts">${levels.join('')}</div>` : ''}
    ${top}
    ${dial('整栋层数', 'b.total', '层', 1)}
    <div class="ed-warning" data-output="projectRatio" hidden></div>
    <div class="ed-tools">
      ${count < 3 ? btn('split', '拆分顶层段', icon('split') + '拆分顶层') : ''}
      ${count > 1 ? btn('merge', '将顶段合并到下段，采用下段轮廓', icon('merge') + '合并分段') : ''}
    </div>
    <div class="ed-warning" data-output="mergeLimit" hidden></div>
    ${fold(
      'shape',
      index ? '分段退台与整栋尺寸' : '楼段与平面位置',
      `
      ${count > 1 ? dial('此段层数', segment + '.floors', '层', 1) : ''}
      ${index ? ['南s', '东e', '西w'].map(([label, k]) => dial(`${label}向退台`, `${segment}.${k}`, 'm')).join('') + size('b') : ''}
      ${position('b')}<div class="ed-note">中心坐标 · 东、南为正 · 每层高 3 m</div>`
    )}
  `
  );
}

function neighborEditor(neighbors, index) {
  const add = btn(
    'add-neighbor',
    neighbors.length ? '新增邻楼' : '放置北侧邻楼',
    icon('plus') + (neighbors.length ? '新增邻楼' : '放置北侧邻楼')
  );
  if (!neighbors.length)
    return block('neighbors', 'neighbor', '周边邻楼',
      `<div class="ed-neighbors"><select data-neighbor aria-label="选择邻楼" disabled><option>未放置</option></select>${add}</div>`);
  const n = neighbors[index];
  const key = 'neighbors.' + index;
  return block(
    'neighbors',
    'neighbor',
    '周边邻楼',
    `
    <div class="ed-neighbors"><select data-neighbor aria-label="选择邻楼">${neighbors.map((a) => `<option value="${a.id}">${a.id}</option>`).join('')}</select>
      ${neighbors.length < 4 ? add : ''}${btn('remove-neighbor', `移除邻楼 ${n.id}`, icon('remove'))}</div>
    ${dial('建筑层数', key + '.floors', '层', 1)}${size(key)}${position(key)}
    <div class="ed-warning" data-output="neighborRatio" hidden></div>
    <div class="ed-note">中心坐标 · 东、南为正 · 每层高 3 m</div>
    <div class="ed-label">窗位参考点高度</div>
    ${tabs('height', [
      [1.5, '1.5 m 窗中'],
      [0.9, '0.9 m 窗台'],
    ])}
    ${fold(
      'neighborSize',
      '窗位与受测面设置',
      `
      ${dial('参考点高', key + '.refHeight', 'm', 0.1)}
      <div class="ed-label">受测立面</div>${tabs('face', [
        ['S', '南'],
        ['E', '东'],
        ['W', '西'],
        ['N', '北'],
      ])}
      ${dial('每层窗位', key + '.columns', '窗', 1)}
      ${dial('起始楼层', key + '.fromFloor', '层', 1)}${dial('截止楼层', key + '.toFloor', '层', 1)}`
    )}
    <div class="ed-key"><span>保留过半</span><span>损失 ≥ 50%</span><span>低于参考线</span><span>已排除</span></div>
  `
  );
}

// The number box keeps the complete legal interval. Only the thumb uses a
// shorter working range. Neither is derived from a prior DOM min or max.
function sliderLimits(scene, key, v, { min, max }) {
  let common = [min, max];
  if (key.startsWith('site.')) common = [16, 100];
  else if (key.endsWith('.width')) common = [8, 60];
  else if (key.endsWith('.depth')) common = [6, 30];
  else if (/\.[xz]$/.test(key)) {
    const extent = scene.site[key.endsWith('.x') ? 'width' : 'depth'] / 2 + 20;
    common = [-extent, extent];
  }
  return [Math.min(v, Math.max(min, common[0])), Math.max(v, Math.min(max, common[1]))];
}

function switcher(neighbors) {
  return `<nav class="ed-switcher" aria-label="对象速选">
    <button data-object="site">场地</button>
    <button data-object="project">拟建楼</button>
    ${neighbors.map(n => `<button data-object="${n.id}">${n.id}<i></i></button>`).join('')}
    <button data-add-object title="新增邻楼" aria-label="新增邻楼" ${neighbors.length >= 4 ? 'disabled' : ''}>${icon('plus')}</button>
  </nav>`;
}

export function createEditor(root, { edit, select, notify }) {
  root.classList.add('editor-panel');
  let scene, neighborId, selectedPart, currentN, currentSegment, shape, dragging, pendingTotal;
  const groupState = new Map();
  let lastSelection;
  function highlight(id) {
    for (const el of root.querySelectorAll('[data-object]'))
      el.setAttribute('aria-pressed', el.dataset.object === id);
  }
  function reveal(id) {
    const key = id.startsWith('P_') ? 'project' : id;
    highlight(key);
    const block = root.querySelector(`[data-group="${key.startsWith('N') ? 'neighbors' : key}"]`);
    block.open = true;
    const top = block.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
    root.scrollTo({ top: top - root.querySelector('.ed-switcher').offsetHeight, behavior: 'smooth' });
    block.querySelector('summary').animate([{ backgroundColor: '#d8ebde' }, { backgroundColor: 'transparent' }], 1000);
  }
  function choose(id) {
    if (id === 'project' && selectedPart) select(selectedPart);
    if (id.startsWith('N')) {
      const n = scene.neighbors.find(n => n.id === id);
      select(id, `${id}-${n.fromFloor}F-W${Math.ceil(n.columns / 2)}`, true);
    }
    reveal(id);
  }
  const out = (key, value) => {
    root.querySelector(`[data-output="${key}"]`).textContent = value;
  };
  function refresh() {
    const { b, neighbors } = scene;
    const n = neighbors[currentN];
    const city =
      Object.keys(cities).find((k) => cities[k][0] === scene.lat && cities[k][1] === scene.lon) || '自定义';
    out('site', `${city} · ${scene.date.slice(5).replace('-', '/')}`);
    out('timeOffset', timeOffsetLabel(scene));
    const location = root.querySelector('[data-output="location"]');
    location.hidden = scene.timeMode === 'trueSolar' ||
      (scene.lat >= 18 && scene.lat <= 54 && scene.lon >= 73 && scene.lon <= 135);
    location.textContent = '坐标超出中国大陆常见范围，当前按北京时间试算。';
    for (const [key, id] of [['projectRatio', 'B'], ['neighborRatio', neighborId]]) {
      const warning = root.querySelector(`[data-output="${key}"]`);
      if (!warning) continue;
      warning.textContent = proportionWarning(scene, id);
      warning.hidden = !warning.textContent;
    }
    const merge = root.querySelector('[data-action="merge"]');
    if (merge) {
      const note = root.querySelector('[data-output="mergeLimit"]');
      merge.disabled = !canMerge(b);
      note.hidden = !merge.disabled;
      note.textContent = '合并后将超过单段 12 层，请先减少层数。';
      merge.title = merge.disabled ? note.textContent : merge.getAttribute('aria-label');
    }
    out('project', b ? `${total(b)} 层  ·  ${total(b) * 3} m` : '未放置');
    out('neighbors', `${neighbors.length} / 4 栋`);
    root.querySelector('[data-city]').value = city;
    if (b?.segments.length > 1) {
      let floor = 1;
      b.segments.forEach(({ floors }, i) => {
        const id = partId(i, b.segments.length);
        const name = { P_BASE: '基座', P_MID: '中段', P_TOP: '顶段' }[id];
        out(id, `${name} ${floor}${floors === 1 ? '' : '–' + (floor + floors - 1)}F`);
        floor += floors;
      });
    }
    if (n) {
      const list = root.querySelector('[data-neighbor]');
      list.value = n.id;
      for (const [i, option] of [...list.options].entries()) {
        const a = neighbors[i];
        option.textContent = `${a.id} · ${a.floors}层 ${(a.toFloor - a.fromFloor + 1) * a.columns}窗`;
      }
    }
    for (const el of root.querySelectorAll('[data-field]')) {
      const key = el.dataset.field;
      const v = get(scene, key);
      const row = el.closest('.ed-dial');
      if (!row) {
        el.value = v;
        continue;
      }
      const range = row.querySelector('[data-range]');
      const limits = limitsForField(scene, key);
      const { min, max } = limits;
      const major = row.classList.contains('ed-major');
      el.value = (major || key.endsWith('.refHeight')) && Number.isInteger(v) ? v.toFixed(1) : round(v);
      el.min = min;
      el.max = max;
      if (range) {
        if (range !== dragging) [range.min, range.max] = sliderLimits(scene, key, v, limits);
        range.value = v;
        range.disabled = max <= min;
        const span = range.max - range.min;
        range.style.setProperty('--ed-fill', (span ? 100 * (v - range.min) / span : 0) + '%');
      }
      row.querySelector('[data-action="minus"]').disabled = v <= min;
      row.querySelector('[data-action="plus"]').disabled = v >= max;
      if (major) {
        out('setback', `可退 0–${fmt(max)} m`);
        for (const btn of root.querySelectorAll('[data-action="quick-n"]'))
          btn.disabled = +btn.dataset.value > max;
      }
    }
    const active = {
      segment: selectedPart,
      height: n?.refHeight,
      face: n?.face,
      timeMode: scene.timeMode ?? 'beijing',
      threshold: scene.threshold,
      'solar-term': scene.date,
      'quick-n': b?.segments[currentSegment]?.n,
    };
    for (const el of root.querySelectorAll('.ed-tabs button, [data-action="quick-n"]')) {
      el.setAttribute('aria-pressed', String(active[el.dataset.action]) === el.dataset.value);
    }
  }

  function sync(state) {
    const { selection, winId } = state;
    const prevScene = scene;
    scene = state.scene;
    const { b, neighbors } = scene;
    const ids = b?.segments.map((_, i, a) => partId(i, a.length)) || [];
    selectedPart = ids.includes(selection)
      ? selection
      : ids.includes(selectedPart)
        ? selectedPart
        : ids.at(-1);
    currentSegment = ids.indexOf(selectedPart);
    const matchingId = [selection, winId?.split('-')[0], neighborId].find((id) =>
      neighbors.some((n) => n.id === id)
    );
    neighborId = matchingId || neighbors[0]?.id;
    currentN = neighbors.findIndex((n) => n.id === neighborId);
    const next = `${ids.join()}|${selectedPart}|${neighbors.map((n) => n.id).join()}|${neighborId}`;
    const rebuild = next !== shape;
    // Keep controls mounted for slider capture, typed values and keyboard focus.
    if (rebuild) {
      shape = next;
      const scroll = root.scrollTop;
      root.querySelectorAll('details').forEach((d) => groupState.set(d.dataset.group, d.open));
      root.innerHTML = switcher(neighbors) + siteEditor() + projectEditor(b, currentSegment) + neighborEditor(neighbors, currentN);
      root.querySelectorAll('details').forEach((d) => {
        d.open = groupState.get(d.dataset.group) ?? d.open;
      });
      root.scrollTop = scroll;
    }
    if (lastSelection !== selection || rebuild) {
      lastSelection = selection;
      highlight(selection?.startsWith('P_') ? 'project' : selection ?? 'site');
    }
    for (const el of root.querySelectorAll('[data-object^="N"]')) {
      const worst = state.result.windows.filter(w => w.buildingId === el.dataset.object && !w.excluded)
        .sort((a, b) => state.result[state.shown][a.id].minutes - state.result[state.shown][b.id].minutes)[0];
      const [color, text] = worst ? flag(state, worst) : ['#b8c0bc', '无参与统计的窗'];
      el.querySelector('i').style.backgroundColor = color;
      el.title = worst ? `${worst.id} · ${state.result[state.shown][worst.id].minutes} 分 · ${text}` : text;
    }
    if (rebuild || prevScene !== scene) refresh();
  }

  function update(path, value, options = {}) {
    if (!edit((draft) => changeField(draft, path, value), options)) refresh();
  }
  function numeric(row, raw, coarse = false, slider = false) {
    const key = row.dataset.key;
    if (raw === '' || !Number.isFinite(+raw) || (+row.dataset.step === 1 && !Number.isInteger(+raw))) {
      notify(+row.dataset.step === 1 ? '请填写有效整数' : '请填写有效数值', 'error');
      refresh();
      return;
    }
    const { value: v, reason } = constrainField(scene, key, +raw, slider ? 0.1 : 0);
    const targetId = key.startsWith('neighbors.') ? neighborId : 'B';
    const options = { coarse, limit: reason && { ...reason, targetId, path: key, value: v } };
    if (
      key === 'b.total' &&
      scene.b.segments.length > 1 &&
      v <= total(scene.b) - scene.b.segments.at(-1).floors
    ) {
      options.selection = v <= scene.b.segments[0].floors ? 'P_BASE' : 'P_TOP';
    }
    const unchanged = get(scene, key) === v;
    update(key, v, options);
    if (unchanged) refresh();
  }

  root.addEventListener('click', (event) => {
    const jump = event.target.closest('[data-object]');
    if (jump) return choose(jump.dataset.object);
    if (event.target.closest('[data-add-object]')) {
      root.querySelector('[data-action="add-neighbor"]')?.click();
      if (neighborId) reveal(neighborId);
      return;
    }
    const block = event.target.closest('.ed-block')?.dataset.group;
    if (block) highlight(block === 'neighbors' ? neighborId : block);
    const el = event.target.closest('[data-action]');
    if (!el) return;
    const { action, value } = el.dataset;
    const path = `neighbors.${currentN}.`;
    switch (action) {
      case 'minus':
      case 'plus': {
        const row = el.closest('.ed-dial');
        const step = row.classList.contains('ed-major') ? 1 : +row.dataset.step;
        const next = get(scene, row.dataset.key) + (action === 'minus' ? -step : step);
        numeric(row, round(next));
        break;
      }
      case 'quick-n':
        update(`b.segments.${currentSegment}.n`, +value, { selection: selectedPart });
        break;
      case 'segment':
        select(value);
        break;
      case 'timeMode':
        update('timeMode', value);
        break;
      case 'solar-term':
        update('date', value);
        break;
      case 'threshold':
        update('threshold', +value);
        break;
      case 'height':
        update(path + 'refHeight', +value);
        break;
      case 'face':
        update(path + 'face', value);
        break;
      case 'add-neighbor': {
        let n;
        try {
          n = newNeighbor(scene);
        } catch (err) {
          notify(err.message, 'error');
          return;
        }
        edit((d) => d.neighbors.push(n), { selection: n.id, winId: `${n.id}-1F-W2` });
        break;
      }
      case 'remove-neighbor': {
        const n = scene.neighbors.find((n) => n.id !== neighborId);
        edit((d) => d.neighbors.splice(currentN, 1), {
          selection: n?.id || selectedPart || null,
          winId: n ? `${n.id}-${n.fromFloor}F-W${Math.ceil(n.columns / 2)}` : null,
        });
        break;
      }
      case 'add-project':
        edit(
          (d) => {
            d.b = {
              x: 0,
              z: 0,
              width: Math.min(20, d.site.width),
              depth: Math.min(10, d.site.depth),
              segments: [section(4)],
            };
            d.a = structuredClone(d.b);
          },
          { selection: 'P_BASE' }
        );
        break;
      case 'split': {
        const b = structuredClone(scene.b);
        let selection;
        try {
          selection = splitBuilding(b);
        } catch (err) {
          notify(err.message, 'limit');
          return;
        }
        edit(
          (d) => {
            d.b = b;
          },
          { selection }
        );
        break;
      }
      case 'merge':
        edit(
          (d) => {
            const parts = d.b.segments;
            const top = parts.pop();
            parts.at(-1).floors += top.floors;
          },
          { selection: scene.b.segments.length === 3 ? 'P_TOP' : 'P_BASE' }
        );
        break;
    }
  });

  root.addEventListener('input', ({ target }) => {
    if (!target.dataset.range) return;
    const row = target.closest('.ed-dial');
    // Removing a whole section replaces its controls. Keep pointer capture on the height
    // slider until release when the user crosses that structural boundary.
    if (target === dragging && target.dataset.range === 'b.total') {
      pendingTotal = undefined;
      if (+target.value <= total(scene.b) - scene.b.segments.at(-1).floors) {
        pendingTotal = +target.value;
        row.querySelector('[data-field]').value = pendingTotal;
        target.style.setProperty('--ed-fill', `${(100 * (pendingTotal - 1)) / (target.max - 1)}%`);
        return;
      }
    }
    numeric(row, target.value, target === dragging, true);
  });
  root.addEventListener('pointerdown', ({ target }) => {
    if (target.dataset.range) {
      dragging = target;
      target.addEventListener('lostpointercapture', endDrag, { once: true });
    }
  });
  function endDrag() {
    if (!dragging) return;
    const row = dragging.closest('.ed-dial');
    dragging = null;
    if (pendingTotal !== undefined) {
      numeric(row, pendingTotal);
      pendingTotal = undefined;
    } else edit(() => {});
    refresh();
  }
  root.addEventListener('change', ({ target }) => {
    const key = target.dataset.field;
    if (target.dataset.range) {
      endDrag();
      return;
    }
    if (key) {
      if (key === 'threshold') {
        if (!Number.isInteger(target.valueAsNumber) || !target.validity.valid) {
          notify('直射参考线须为 0–1440 的整数分钟', 'error');
          refresh();
        } else update(key, target.valueAsNumber);
      } else if (target.type === 'number') numeric(target.closest('.ed-dial'), target.value);
      else update(key, target.value);
    } else if (target.hasAttribute('data-city')) {
      const point = cities[target.value];
      if (point)
        edit((d) => {
          [d.lat, d.lon] = point;
        });
      else {
        root.querySelector('[data-field="lat"]').focus();
        notify('直接输入地块的纬度与经度');
      }
    } else if (target.hasAttribute('data-neighbor')) {
      choose(target.value);
    }
  });
  root.addEventListener('keydown', (event) => {
    if (!event.target.dataset.field) return;
    if (event.key === 'Enter') event.target.blur();
    if (event.key === 'Escape') {
      event.target.value = get(scene, event.target.dataset.field);
      event.target.blur();
    }
  });
  return { sync, reveal };
}
