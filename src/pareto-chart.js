import { unpackPareto } from './engine/pareto.js';
import { fmt, signed } from './ui.js';

const preferences = {
  area: ['面积优先', (a, b) => b.area - a.area || b.minSafetyMargin - a.minSafetyMargin || a.maxProtectedLoss - b.maxProtectedLoss],
  sun: ['日照余量', (a, b) => b.minSafetyMargin - a.minSafetyMargin || b.area - a.area || a.maxProtectedLoss - b.maxProtectedLoss],
  loss: ['减单窗损失', (a, b) => a.maxProtectedLoss - b.maxProtectedLoss || b.minSafetyMargin - a.minSafetyMargin || b.area - a.area],
};
const rate = p => p.marginalMinPer10Sqm == null ? '' : `每让 10 ㎡ 换 ${signed(p.marginalMinPer10Sqm)} 分余量`;
const describe = p => `${p.candidateId} · ${p.title}\n${fmt(p.area)} ㎡ · 最低直射 ${p.minDirectMinutes} 分\n余量 ${signed(p.minSafetyMargin)} 分 · 单窗最大下降 ${p.maxProtectedLoss} 分\n${p.feasible ? '满足当前条件' : '未满足当前条件'} · ${p.isFrontier ? '前沿' : '被支配'}`;

export function renderParetoChart(container, { pareto, constraints, selectedId, onPreview }) {
  const { frontier, dominated, totalLegal, capped } = unpackPareto(pareto);
  const points = [...dominated, ...frontier];
  if (!frontier.length) {
    container.textContent = '本轮没有合法候选。';
    return;
  }
  const feasible = frontier.filter(p => p.feasible);
  const ordered = [...frontier].sort(preferences.area[1]);
  const curve = ordered.filter(p => p.is2DFrontier), knee = curve.find(p => p.isKnee);
  const left = 36, right = 266, top = 25, bottom = 164;
  const gate = constraints.minArea;
  const min = Math.min(...points.map(p => p.area)), max = Math.max(...points.map(p => p.area));
  // Preserve a linear data scale. A very distant floor (often 0) gets its
  // own marked tick beyond an axis break rather than crushing the whole plot.
  const gap = Math.max(max - min, 1);
  const lowBreak = gate < min - gap, highBreak = gate > max + gap;
  const lo = lowBreak ? min : Math.min(min, gate), hi = highBreak ? max : Math.max(max, gate);
  const x0 = left + (lowBreak ? 42 : 0), x1 = right - (highBreak ? 42 : 0);
  const x = a => lowBreak && a === gate ? left : highBreak && a === gate ? right :
    hi === lo ? (x0 + x1) / 2 : x0 + (a - lo) / (hi - lo) * (x1 - x0);
  const high = Math.max(0, ...points.map(p => p.minSafetyMargin));
  const low = Math.min(0, ...points.map(p => p.minSafetyMargin));
  const pad = Math.max(1, (high - low) * 0.08);
  const y = m => top + (high + pad - m) / (high - low + 2 * pad) * (bottom - top);
  const maxLoss = Math.max(1, ...points.map(p => p.maxProtectedLoss));
  const path = list => list.map(p => x(p.area) + ',' + y(p.minSafetyMargin)).join(' ');
  // Symmetric alternatives can occupy the very same pixel. Keep their
  // coordinates exact and provide a separate target for every tied design.
  const ties = ordered.filter(p => ordered.some(q => q !== p && x(p.area) === x(q.area) &&
    p.minSafetyMargin === q.minSafetyMargin));
  const ticks = [gate];
  for (const a of [max, min]) if (ticks.every(t => Math.abs(x(a) - x(t)) >= 36)) ticks.push(a);
  const axisBreak = lowBreak ? left + 21 : highBreak ? right - 21 : null;
  const dot = (p, i) => {
    const r = p.isFrontier ? 4 : 2.4, ring = r + 1 + 4 * Math.sqrt(p.maxProtectedLoss / maxLoss);
    return `<g class="pc-point ${p.isFrontier ? 'front' : 'dominated'}${p.isKnee ? ' knee' : ''}${p.candidateId === selectedId ? ' current' : ''}"
      data-point="${i}" data-candidate-id="${p.candidateId}" transform="translate(${x(p.area)} ${y(p.minSafetyMargin)})"
      ${p.isFrontier ? 'role="button" tabindex="0"' : 'role="img"'}>
      <circle class="pc-hit" r="${r + 2}"/>
      ${p.maxProtectedLoss ? `<circle class="pc-loss" r="${ring}"/>` : ''}
      <circle class="pc-halo" r="${ring + 1.6}"/><circle class="pc-dot" r="${r}"/></g>`;
  };
  container.innerHTML = `<div class="pc-prefs">${Object.entries(preferences).map(([key, [name]]) =>
    `<button type="button" data-pc-pref="${key}">${name}</button>`).join('')}</div>
    <div class="pc-plot">
      <svg viewBox="0 0 288 198" role="group" aria-label="楼面、最小约束余量与单窗最大降幅，选择前沿点可预览">
        <text x="2" y="12">最小余量（分）</text>
        <text x="284" y="12" text-anchor="end" class="pc-area-note">绿色区域满足两项条件</text>
        <rect x="${x(gate)}" y="${top - 5}" width="${right + 10 - x(gate)}" height="${y(0) - top + 5}" fill="#dcefe1"/>
        <path d="M${left - 7} ${top - 5}V${bottom}H${right + 10}" stroke="#9dafa4" fill="none"/>
        ${[high, low].filter(m => Math.abs(y(m) - y(0)) > 12).map(m =>
          `<path d="M${left - 7} ${y(m)}H${right + 10}" stroke="#e0e7de"/><text x="25" y="${y(m) + 3}" text-anchor="end">${m}</text>`).join('')}
        <path class="pc-gates" d="M${x(gate)} ${top - 5}V${bottom} M${left - 7} ${y(0)}H${right + 10}"/>
        <text x="25" y="${y(0) + 3}" text-anchor="end">0</text>
        ${axisBreak ? `<path d="M${axisBreak - 4} 168l4 -8m0 8l4 -8" stroke="#63786a"/>` : ''}
        ${ticks.map(a => `<text x="${x(a)}" y="177" text-anchor="middle" class="${a === gate ? 'pc-floor' : ''}">${fmt(a)}</text>`).join('')}
        <text x="150" y="194" text-anchor="middle">保留楼面（㎡）</text>
        <polyline points="${path(ordered)}" class="pc-line all"/>
        <polyline points="${path(curve)}" class="pc-line"/>
        ${points.map(dot).join('')}
      </svg>
      <div class="pc-tip" role="tooltip" hidden></div>
    </div>
    <div class="pc-key"><span>前沿</span><span>被支配</span><span>橙环越大，单窗降幅越大</span></div>
    ${ties.length ? `<div class="pc-ties"><small>同坐标方案 · 分别预览</small>
      ${ties.map((p, i) => `<button type="button" data-pc-tie="${i}"></button>`).join('')}</div>` : ''}
    <div class="pc-choice" aria-live="polite">
      <div class="dc-row"><b></b><button type="button" data-pc-preview>预览此点</button></div>
      <p></p><strong></strong>
    </div>
    ${knee ? `<div class="pc-knee">● 拐点 ${fmt(knee.area)} ㎡ · ${rate(knee)}<br><small>按与相邻较大楼面点的差值折算</small></div>` : ''}
    <small>横竖虚线为零余量线与楼面底线。${curve.length > 1 ? '实线为二维前沿。' : ''}<br>
      本轮离散候选前沿（共 ${totalLegal} 组合法候选，<span>${capped ? '已' : '未'}触及 96 组上限）</span></small>`;
  const plot = container.querySelector('.pc-plot'), tip = container.querySelector('.pc-tip');
  const choice = container.querySelector('.pc-choice');
  const groups = [...plot.querySelectorAll('[data-point]')];
  for (const button of container.querySelectorAll('[data-pc-tie]')) {
    const point = ties[button.dataset.pcTie];
    button.textContent = point.title;
    button.onclick = () => onPreview(point);
  }
  const tabs = [...container.querySelectorAll('[data-pc-pref]')];
  function highlight(key) {
    container.dataset.preference = key;
    const [name, compare] = preferences[key];
    const p = [...(feasible.length ? feasible : frontier)].sort(compare)[0];
    for (const tab of tabs) tab.setAttribute('aria-pressed', tab.dataset.pcPref === key);
    groups.forEach((g, i) => g.classList.toggle('preferred', points[i] === p));
    choice.querySelector('b').textContent = name + ' · ' + p.title;
    choice.querySelector('p').textContent = (feasible.length ? '' : '无满足项，仅供比较 · ') +
      `${fmt(p.area)} ㎡ · 最低 ${p.minDirectMinutes} 分 · 余量 ${signed(p.minSafetyMargin)} 分`;
    choice.querySelector('strong').classList.toggle('dc-risk', p.maxProtectedLoss > 0);
    choice.querySelector('strong').textContent = p.maxProtectedLoss
      ? `单窗最大下降 ${p.maxProtectedLoss} 分 · ${p.lossWindowId} ${p.lossBaselineMinutes} → ${p.lossBaselineMinutes - p.maxProtectedLoss}`
      : '相对起点，保护窗均未减少直射时间';
    choice.querySelector('button').onclick = () => onPreview(p);
  }
  for (const tab of tabs) tab.onclick = () => highlight(tab.dataset.pcPref);
  highlight(container.dataset.preference || 'area');
  groups.forEach((g, i) => {
    const p = points[i];
    const text = [describe(p), rate(p)].filter(Boolean).join('\n');
    g.setAttribute('aria-label', text);
    g.onpointerenter = g.onfocus = () => {
      tip.textContent = text;
      tip.hidden = false;
      const box = g.getBoundingClientRect(), rect = plot.getBoundingClientRect();
      tip.style.left = Math.max(0, Math.min(rect.width - tip.offsetWidth, box.left - rect.left - tip.offsetWidth / 2)) + 'px';
      tip.style.top = (box.top - rect.top > tip.offsetHeight + 5 ? box.top - rect.top - tip.offsetHeight - 4
        : box.bottom - rect.top + 4) + 'px';
    };
    g.onpointerleave = g.onblur = () => { tip.hidden = true; };
    if (p.isFrontier) {
      g.onclick = () => onPreview(p);
      g.onkeydown = e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        onPreview(p);
      };
    }
  });
}
