import { validate } from './engine/index.js';
import { timeOffsetLabel } from './ui.js';

export const cities = { 大连: [38.914, 121.614], 北京: [39.904, 116.407], 上海: [31.23, 121.474] };
const partId = (i, count) => (!i ? 'P_BASE' : i === count - 1 ? 'P_TOP' : 'P_MID');
const total = (building) => building.segments.reduce((sum, part) => sum + part.floors, 0);
const round = (n) => Math.round(n * 1e6) / 1e6;
const section = (floors) => ({ floors, n: 0, s: 0, e: 0, w: 0 });
const get = (scene, key) =>
  key === 'b.total' ? total(scene.b) : key.split('.').reduce((a, k) => a[k], scene);

// All changes run on the application's draft. Never shrink the reference A with the edited B.
export function changeField(scene, path, value) {
  if (path === 'b.total') {
    const parts = scene.b.segments;
    // A reduction removes floors from the roof first, including any empty upper section.
    while (parts.length > 1 && total(scene.b) - parts.at(-1).floors >= value) parts.pop();
    parts.at(-1).floors += value - total(scene.b);
    return;
  }
  const keys = path.split('.');
  const key = keys.pop();
  const obj = keys.reduce((a, k) => a[k], scene);
  if (keys[0] === 'neighbors') {
    if (key === 'floors') {
      obj.toFloor = obj.toFloor === obj.floors ? value : Math.min(obj.toFloor, value);
      obj.fromFloor = Math.min(obj.fromFloor, obj.toFloor);
    }
    if (key === 'face' && value !== obj.face) obj.excluded = [];
    if (key === 'floors' || key === 'columns') {
      obj.excluded = obj.excluded.filter((id) => {
        const [, floor, column] = /-(\d+)F-W(\d+)$/.exec(id);
        return (key === 'floors' ? +floor : +column) <= value;
      });
    }
  }
  obj[key] = value;
}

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
function dial(label, key, unit, min, max, step = 0.5, big = false) {
  const id = `ed-${key.replaceAll('.', '-')}`;
  const rail = `<input type="range" aria-label="${label}滑块" data-range="${key}" min="${min}" max="${max}" step="${step}">`;
  return `<div class="ed-dial${big ? ' ed-major' : ''}" data-key="${key}">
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
    <div class="ed-pair"><label>城市<select data-city aria-label="城市">${Object.keys(cities)
      .map((name) => `<option>${name}</option>`)
      .join('')}<option>自定义</option></select></label>
      <label>日期<input type="date" data-field="date"></label></div>
    <div class="ed-pair"><label>开始时间<input type="time" step="60" data-field="start"></label>
      <label>结束时间<input type="text" aria-label="结束时间" inputmode="text" data-field="end" maxlength="5" placeholder="16:00"></label></div>
    ${tabs('timeMode', [['beijing', '北京时间'], ['trueSolar', '真太阳时']])}
    <div class="ed-note" data-output="timeOffset"></div>
    <div class="ed-label">直射参考线</div>
    ${tabs(
      'threshold',
      [120, 180, 240].map((v) => [v, v + ' 分钟'])
    )}
    ${dial('纬度', 'lat', '°', -90, 90, 0.001)}${dial('经度', 'lon', '°', -180, 180, 0.001)}
    ${dial('红线宽', 'site.width', 'm', 4, 200)}${dial('红线深', 'site.depth', 'm', 4, 200)}
  `,
    false
  );
}

const position = (prefix, max) =>
  `${dial('东西位置', `${prefix}.x`, 'm', -max, max)}${dial('南北位置', `${prefix}.z`, 'm', -max, max)}`;
const size = (prefix) =>
  `${dial('面宽', `${prefix}.width`, 'm', 4, 200)}${dial('进深', `${prefix}.depth`, 'm', 4, 200)}`;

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
    ${dial('北向退台', segment + '.n', 'm', 0, 200, 0.5, true)}
    <div class="ed-setbacks"><span data-output="setback"></span>${[0, 4, 5].map((v) => btn('quick-n', `北退 ${v} 米`, `${v} m`, v)).join('')}</div>`
      : size('b');
  return block(
    'project',
    'project',
    '拟建楼',
    `
    ${count > 1 ? `<div class="ed-tabs ed-parts">${levels.join('')}</div>` : ''}
    ${top}
    ${dial('整栋层数', 'b.total', '层', 1, 36, 1)}
    <div class="ed-tools">
      ${count < 3 ? btn('split', '拆分顶层段', icon('split') + '拆分顶层') : ''}
      ${count > 1 ? btn('merge', '将顶段合并到下段，采用下段轮廓', icon('merge') + '合并分段') : ''}
    </div>
    ${fold(
      'shape',
      index ? '分段退台与整栋尺寸' : '楼段与平面位置',
      `
      ${count > 1 ? dial('此段层数', segment + '.floors', '层', 1, 12, 1) : ''}
      ${index ? ['南s', '东e', '西w'].map(([label, k]) => dial(`${label}向退台`, `${segment}.${k}`, 'm', 0, 200)).join('') + size('b') : ''}
      ${position('b', 100)}<div class="ed-note">中心坐标 · 东、南为正 · 每层高 3 m</div>`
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
    return block('neighbors', 'neighbor', '周边邻楼', `<div class="ed-empty">${add}</div>`);
  const n = neighbors[index];
  const key = 'neighbors.' + index;
  return block(
    'neighbors',
    'neighbor',
    '周边邻楼',
    `
    <div class="ed-neighbors"><select data-neighbor aria-label="选择邻楼">${neighbors.map((a) => `<option value="${a.id}">${a.id}</option>`).join('')}</select>
      ${neighbors.length < 4 ? add : ''}${btn('remove-neighbor', `移除邻楼 ${n.id}`, icon('remove'))}</div>
    <div class="ed-label">窗位参考点高度</div>
    ${tabs('height', [
      [1.5, '1.5 m 窗中'],
      [0.9, '0.9 m 窗台'],
    ])}
    ${fold(
      'neighborSize',
      '楼栋尺寸与窗位设置',
      `
      ${dial('参考点高', key + '.refHeight', 'm', 0.5, 2.2, 0.1)}
      ${dial('建筑层数', key + '.floors', '层', 1, 12, 1)}${size(key)}${position(key, 500)}
      <div class="ed-note">中心坐标 · 东、南为正 · 每层高 3 m</div>
      <div class="ed-label">受测立面</div>${tabs('face', [
        ['S', '南'],
        ['E', '东'],
        ['W', '西'],
        ['N', '北'],
      ])}
      ${dial('每层窗位', key + '.columns', '窗', 1, 6, 1)}
      ${dial('起始楼层', key + '.fromFloor', '层', 1, 12, 1)}${dial('截止楼层', key + '.toFloor', '层', 1, 12, 1)}`
    )}
    <div class="ed-key"><span>保留过半</span><span>损失 ≥ 50%</span><span>低于参考线</span><span>已排除</span></div>
  `
  );
}

// Limits follow the actual stack: a middle setback must leave room for *all* floors above it.
function dialLimits(scene, key, slider, neighbor) {
  const b = scene.b;
  if (key === 'b.total') return [1, total(b) - b.segments.at(-1).floors + 12];
  if (key.endsWith('.fromFloor')) return [1, neighbor.toFloor];
  if (key.endsWith('.toFloor')) return [neighbor.fromFloor, neighbor.floors];
  if (key.startsWith('b.segments.') && !key.endsWith('.floors')) {
    const [l, r, dimension] = /[ns]$/.test(key) ? ['n', 's', 'depth'] : ['e', 'w', 'width'];
    return [
      0,
      round(b[dimension] - 4 + get(scene, key) - b.segments.reduce((sum, s) => sum + s[l] + s[r], 0)),
    ];
  }
  return [+slider.min, +slider.max];
}

export function createEditor(root, { edit, select, notify }) {
  root.classList.add('editor-panel');
  let scene, neighborId, selectedPart, currentN, currentSegment, shape, dragging, pendingTotal;
  const groupState = new Map();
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
      const [min, max] = dialLimits(scene, key, range, n);
      const major = row.classList.contains('ed-major');
      el.value = (major || key.endsWith('.refHeight')) && Number.isInteger(v) ? v.toFixed(1) : v;
      el.min = range.min = min;
      el.max = range.max = max;
      range.value = v;
      range.disabled = max === min;
      range.style.setProperty('--ed-fill', (max > min ? (100 * (v - min)) / (max - min) : 0) + '%');
      row.querySelector('[data-action="minus"]').disabled = v <= min;
      row.querySelector('[data-action="plus"]').disabled = v >= max;
      if (major) {
        out('setback', `可退 0–${max} m`);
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
    if (shape === next && prevScene === scene) return;
    // Keep controls mounted for slider capture, typed values and keyboard focus.
    if (next !== shape) {
      shape = next;
      const scroll = root.scrollTop;
      root.querySelectorAll('details').forEach((d) => groupState.set(d.dataset.group, d.open));
      root.innerHTML = siteEditor() + projectEditor(b, currentSegment) + neighborEditor(neighbors, currentN);
      root.querySelectorAll('details').forEach((d) => {
        d.open = groupState.get(d.dataset.group) ?? d.open;
      });
      root.scrollTop = scroll;
    }
    refresh();
  }

  function update(path, value, options = {}) {
    if (!edit((draft) => changeField(draft, path, value), options)) refresh();
  }
  function numeric(row, raw, coarse = false) {
    const key = row.dataset.key;
    const field = row.querySelector('[data-field]');
    const min = +field.min,
      max = +field.max;
    if (raw === '' || !Number.isFinite(+raw)) {
      notify('请填写有效数值');
      refresh();
      return;
    }
    let v = round(+raw);
    if (v < min || v > max) {
      if (key.startsWith('b.segments.') && !key.endsWith('.floors')) {
        v = Math.max(min, Math.min(max, v));
        notify(`退台范围为 0–${max} 米，已限制到 ${v} 米`);
      } else {
        notify(`${row.querySelector('label').textContent}范围为 ${min}–${max}`);
        refresh();
        return;
      }
    }
    const options = { coarse };
    if (
      key === 'b.total' &&
      scene.b.segments.length > 1 &&
      v <= total(scene.b) - scene.b.segments.at(-1).floors
    ) {
      options.selection = v <= scene.b.segments[0].floors ? 'P_BASE' : 'P_TOP';
    }
    update(key, v, options);
  }

  root.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!el) return;
    const { action, value } = el.dataset;
    const path = `neighbors.${currentN}.`;
    switch (action) {
      case 'minus':
      case 'plus': {
        const row = el.closest('.ed-dial');
        const range = row.querySelector('[data-range]');
        const step = row.classList.contains('ed-major') ? 1 : +range.step;
        const next = get(scene, row.dataset.key) + (action === 'minus' ? -step : step);
        numeric(row, Math.max(+range.min, Math.min(+range.max, next)));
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
          notify(err.message);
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
          notify(err.message);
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
    numeric(row, target.value, target === dragging);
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
  }
  root.addEventListener('change', ({ target }) => {
    const key = target.dataset.field;
    if (target.dataset.range) {
      endDrag();
      return;
    }
    if (key) {
      if (target.type === 'number') numeric(target.closest('.ed-dial'), target.value);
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
      const n = scene.neighbors.find((n) => n.id === target.value);
      select(n.id, `${n.id}-${n.fromFloor}F-W${Math.ceil(n.columns / 2)}`);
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
  return { sync };
}
