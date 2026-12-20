import { area, windows } from './engine/index.js';
import { normalizeConstraints, snapshotId } from './engine/solver.js';
import { auditWindowWidth, recommendWidthSafe } from './engine/window-width.js';
import { auditDualSolarTerms } from './engine/solar-audit.js';
import { renderParetoChart } from './pareto-chart.js';
import { decisionGate, choices, example } from './decision-state.js';
import { concessionOptions, relaxationOptions, spilloverAnalysis } from './decision-insights.js';
import { createGuardrailDialog } from './guardrail-dialog.js';
import { reportHTML } from './report.js';
import { createSceneBuilder } from './scene-builder.js';
import { label, fmt, signed } from './ui.js';

const $ = id => document.getElementById(id);
const clock = m => [Math.floor(m / 60), m % 60].map(v => String(v).padStart(2, '0')).join(':');
const actionNames = { north_setback: '北退', side_setback: '侧退', shift_ew: '东西错位', shift_s: '南移', lower_floors: '减层' };
const fieldNames = { basePlan: '求解起点', preference: '排序偏好', minDirectMinutes: '直射下限', minArea: '楼面底线',
  maxLossMinutes: '净损失上限', maxFloorCut: '最多减层', protectedWindowIds: '保护窗位', lockedEdges: '锁定边界', allowedActions: '允许操作' };
const directionNames = { RELAX_AREA: '放宽楼面底线', RELAX_SUN: '放宽直射下限',
  RELAX_LOSS: '放宽净损失上限', EXPAND_ACTIONS: '增开操作' };
const errors = {
  RATE_LIMITED: '本机请求过于频繁，请稍后重试。',
  AI_UNAVAILABLE: 'AI 暂不可用，请使用手动条件与确定性求解。',
  AI_TIMEOUT: 'AI 请求超时，仍可使用程序结果。',
  AI_PROTOCOL_REJECTED: '模型回复未通过事实核验，已展示程序确定性边界结果',
  SNAPSHOT_MISMATCH: '快照不一致，请重新求解。', STATUS_MISMATCH: '求解状态不匹配，请重新求解。',
  WIDTH_REVIEW_REQUIRED: '当前仅窗宽复核需要放宽楼面。请确认是否考虑窗边。',
  WIDTH_REVIEW_UNAVAILABLE: '仅调整这一项，复核候选中未找到同时满足三点与楼面条件的方案。原条件未变。',
  INVALID_INPUT: '请核对场景和约束。', BODY_TOO_LARGE: '场景请求超过 64 KB。',
};
const checkboxes = (name, pairs) => pairs.map(([id, title]) =>
  `<label><input type="checkbox" name="${name}" value="${id}">${title}</label>`).join('');

const widthStatus = {
  OK: '两项均满足', CENTER_ONLY_RISK: '▲ 中心满足，三点不足', BOTH_SHORT: '中心与三点均不足',
  CENTER_SHORT: '中心不足', EXCLUDED: '已排除', OUT_OF_FACADE: '端点越界', INVALID: '测点无效',
};
const faces = { S: '南', N: '北', W: '西', E: '东' };

function constraintValue(key, value) {
  if (key === 'basePlan') return value.toUpperCase();
  if (key === 'preference') return { preserve_area: '面积优先', maximize_margin: '余量优先', minimal_change: '改动最小' }[value];
  if (key === 'allowedActions') return value.map(v => actionNames[v]).join('、');
  if (key === 'protectedWindowIds') return value.join('、') || '全部未排除窗位';
  if (key === 'lockedEdges') return value.map(v => faces[v]).join('、') || '无';
  return value == null ? '不限' : value + (key === 'minArea' ? ' ㎡' : key === 'maxFloorCut' ? ' 层' : ' 分');
}

function receipt(source) {
  return `<div class="dc-receipt"><strong>🛡 护栏核验通过</strong> · 原文锚定${source}<br>
    零数值越权 · 服务端重算快照 · B01 版本绑定</div>`;
}

function roundComparison({ previousRound: before, currentRound: after, reviewed }) {
  const row = (name, read) => `<tr><th scope="row">${name}</th><td>${read(before)}</td><td>${read(after)}</td></tr>`;
  const actions = r => constraintValue('allowedActions', r.constraints.allowedActions);
  return `<section id="dc-rounds"><strong>第 1 轮 → 第 2 轮协商对照条</strong>
    <table><thead><tr><th>保护窗</th><th>第 1 轮</th><th>第 2 轮</th></tr></thead>
    <tbody>${row('楼面底线 / ㎡', r => r.constraints.minArea)}${row('直射下限 / 分', r => r.constraints.minDirectMinutes)}
      ${row('净损失上限 / 分', r => r.constraints.maxLossMinutes ?? '不限')}
      ${row('对照方案', r => r.label)}${row('楼面 / ㎡', r => fmt(r.area))}
      ${row('最低中心 / 分', r => r.center)}${row('最低三点 / 分', r => r.edge3 ?? '不可测')}</tbody></table>
    <small>第 1 轮 · ${before.snapshotId}<br>第 2 轮 · ${after.snapshotId}</small>
    ${actions(before) === actions(after) ? '' : `<p>允许操作　${actions(before)} → ${actions(after)}</p>`}
    ${reviewed ? '<div class="dc-buttons"><button data-do="width-next">预览三点复核建议</button><small>下方仍按中心条件排序</small></div>' : ''}
  </section>`;
}

function widthMatrix(audit, focus) {
  function cell(w) {
    const risk = w.status === 'CENTER_ONLY_RISK';
    const result = w.edge3 ?? ({ EXCLUDED: '排除', OUT_OF_FACADE: '越界', INVALID: '无效' })[w.status];
    const title = `${w.windowId} · ${w.protected ? '保护窗' : '其他窗'} · ${widthStatus[w.status]}`;
    return `<td><button data-do="width-window" data-window="${w.windowId}" title="${title}" aria-label="${title} · ${result}"
      class="${w.protected ? 'protected' : ''} ${w.margin3 < 0 ? 'short' : ''}" aria-pressed="${w === focus}">
      ${result}${risk ? '<sup>▲</sup>' : ''}</button></td>`;
  }
  return audit.facades.map(g => `<table>
    <thead><tr><th scope="col">${g.buildingId} · ${faces[g.face]}</th>
      ${g.floors[0].windows.map(w => `<th scope="col">W${w.column}</th>`).join('')}</tr></thead>
    <tbody>${g.floors.map(f => `<tr><th scope="row">${f.floor}F</th>${f.windows.map(cell).join('')}</tr>`).join('')}</tbody>
  </table>`).join('');
}

function widthDetail(w) {
  const risk = w.status !== 'OK', d = w.divergenceMinute;
  const heading = `<div class="dc-row"><strong>${w.windowId}</strong><b class="${risk ? 'dc-risk' : ''}">${widthStatus[w.status]}</b></div>`;
  if (w.measurement !== 'VALID') return heading + '<small>此窗不提供三点时长。</small>';
  return `${heading}
    <p>${w.protected ? '保护窗' : '未保护窗'} · 试算 / 目标（分）</p>
    <div class="dc-row">中心 ${w.center} / ${w.goalCenter}　 三点 ${w.edge3} / ${w.goal3}
      <b class="${w.margin3 < 0 ? 'dc-risk' : ''}">${signed(w.margin3)} 分</b></div>
    ${d ? `<small>分歧始于 ${clock(w.divergenceRanges[0][0])}:30 · 代表时刻 ${clock(d.minute)}:30<br>彩条下方虚线表示中心直射、端点受遮挡。</small>` : ''}
    <div class="dc-buttons"><button data-do="width-focus">${risk ? '定位风险窗' : '定位窗位'}</button>
      ${d ? '<button data-do="width-divergence">查看分歧时刻</button>' : ''}</div>`;
}

function widthCost(plan, constraints, conflict) {
  const title = `<div class="dc-row"><strong>面积代价反推</strong><small>已复核 ${plan.searchedCount} 项</small></div>`;
  if (!plan.found) return title + `<p>${plan.note}。</p>`;
  const { baseCandidate: base, recommended: next, extraAreaCost, edgeGainMinutes, firstImprovedMinute } = plan;
  const original = conflict ? '保日照边界' : '中心首选';
  const distance = candidate => candidate.title.match(/^顶段北退 ([\d.]+ m)$/)?.[1];
  const describe = item => `<b>${fmt(item.area)} ㎡</b>（${item.title}）`;
  const cost = extraAreaCost < 0 ? '多保留 ' + fmt(-extraAreaCost) : '额外面积代价 ' + fmt(extraAreaCost);
  const same = base.candidateId === next.candidateId;
  return `${title}
    <div class="dc-row">${original}<span>${describe(base)}</span></div>
    <div class="dc-row">三点复核建议<span>${describe(next)}</span></div>
    <p>${same ? '原方案已满足全部保护窗三点参考目标。' : `${cost} ㎡ · 三点直射 <b>${signed(edgeGainMinutes)} 分</b>`}</p>
    ${firstImprovedMinute !== null ? `<small>${plan.windowId} · 新增 ${plan.gainedMinutesList.length} 个分钟点，首个 ${clock(firstImprovedMinute)}:30</small>` : ''}
    <div class="dc-buttons">
      ${same ? '' : `<button data-do="width-base">对照 ${distance(base) ?? original}</button>`}
      <button data-do="width-next">预览 ${distance(next) ?? '建议'}${same ? '' : ' 差异'}</button></div>
    ${plan.meetsCurrentMinArea ? '' : `<p class="dc-risk">低于当前楼面底线 ${fmt(constraints.minArea)} ㎡，仅可只读预览。请回填后重新确认求解。</p>`}
    <div class="dc-buttons"><button data-do="width-fill">回填 ${next.area} ㎡ 重算</button><small>需再次确认求解</small></div>`;
}

function dualTermTable(audit, item, constraints) {
  const { majorCold, winterSolstice, baseUpperBound: bound } = audit;
  const days = [majorCold, winterSolstice];
  const row = (name, read) => `<tr><th scope="row">${name}</th>${days.map(d => `<td>${read(d)}</td>`).join('')}</tr>`;
  const reading = (n, id) => n === null ? '不可测' : `<b>${n}</b><small>${id}</small>`;
  const margin = n => n == null ? '—' : `<b class="${n < 0 ? 'dc-risk' : ''}">${signed(n)}</b>`;
  const limits = d => `${d.worstCenter.goalCenter} / ${d.missing ? '—' : d.worstEdge.goal3}`;
  let diagnosis = `<p class="dc-muted">${bound.reason}</p>`;
  if (bound.applicable) {
    const baseDays = [bound.majorCold, bound.winterSolstice];
    const failures = baseDays.filter(d => d.unreachableByTopOnly);
    diagnosis = `<div class="dc-base-bound ${failures.length ? 'limited' : ''}">
      <strong>固定基座上界 · 只保留下段</strong>
      <small>同一瓶颈窗 · 中心 / 三点同时直射（分）</small>
      ${baseDays.map(d => `<div class="dc-row">${d.term} · ${d.bottleneckWindowId}<b>${d.baseCenterMax} / ${d.baseEdgeMax ?? '—'} 分</b></div>`).join('')}
      ${(failures.length ? failures : [bound]).map(d => `<p>${d.explanation}</p>`).join('')}
      ${bound.winterSolstice.evidenceMinute != null ? '<button data-do="winter-section">查看冬至剖面</button>' : ''}
    </div>`;
  }
  return `<strong>${item.title} · ${fmt(item.area)} ㎡</strong>
    <table><thead><tr><th>保护窗 · 分</th>${days.map(d => `<th scope="col">${d.term}<small>${d.date}</small></th>`).join('')}</tr></thead>
    <tbody>${row('最低中心', d => reading(d.minCenter, d.minCenterWindowId))}
      ${row('最低三点', d => reading(d.minEdge3, d.minEdgeWindowId))}
      ${row('参考目标', limits)}
      ${row('最小余量', d => `${margin(d.centerMargin)} / ${margin(d.edgeMargin)}`)}
    </tbody></table>
    <small>目标与余量按中心 / 三点列示，逐日独立复核。${constraints.maxLossMinutes == null ? '' :
      '各按当日建前值计算净损失，目标取对应最小余量窗。'}
      ${days.some(d => d.missing) ? '有保护窗端点不可测，三点最低值留空。' : ''}</small>${diagnosis}`;
}

export function createDecisionDrawer({ source, preview, restore, apply, capture, choosePreset, applyPrepared }) {
  const root = $('decision'), form = $('dc-form'), results = $('dc-results'), gate = decisionGate();
  const body = root.querySelector('.dc-body'), text = $('dc-text');
  let configured = false, pending = false, draft, report, request, selected, explanation, showing = false;
  let imported, activeChips = [], resetForm = true, foldedSidebar = false;
  let relaxations = [], affected = [], eligible = [];
  const widthAudits = new Map(), dualAudits = new Map();
  let widthPlan, widthFocus, borrowed, concessionPanel, proposal, rounds;
  const builder = createSceneBuilder({ source, applyPrepared });
  createGuardrailDialog(source);
  $('dc-actions').innerHTML = '<span>允许操作</span>' + checkboxes('allowedActions', Object.entries(actionNames));
  $('dc-edges').innerHTML = '<span>锁定边界</span>' + checkboxes('lockedEdges', [['N', '北'], ['S', '南'], ['E', '东'], ['W', '西']]);
  function availability(ready) {
    configured = ready;
    builder.availability(ready);
    const name = ready ? 'AI 已就绪' : '离线求解模式（未配密钥）';
    $('assistant').title = name;
    $('dc-status').textContent = name;
    for (const node of [$('assistant'), $('dc-status')]) node.classList.toggle('ready', ready);
    $('dc-hint').textContent = ready ? '先转译，核对后再求解' : '未配置密钥，已启用离线确定性约束求解';
    text.disabled = $('dc-parse').disabled = !ready;
  }
  availability(false);
  fetch('/api/health').then(r => r.json()).then(r => availability(r.aiConfigured === true)).catch(() => availability(false));

  const tabs = [$('decision-tab'), $('builder-tab')];
  function activate(tab) {
    if (tab === tabs[1]) {
      if (showing) leavePreview();
      else if (pending) stop();
    }
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute('aria-selected', active);
      item.tabIndex = active ? 0 : -1;
      $(item.getAttribute('aria-controls')).hidden = !active;
    }
    $('dc-reading').hidden = tab === tabs[1];
  }
  for (const tab of tabs) {
    tab.onclick = () => activate(tab);
    tab.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[1] : tabs.find(item => item !== tab);
      activate(next); next.focus();
    };
  }
  function open(on, tab = tabs[0]) {
    root.hidden = !on;
    if (on) activate(tab);
    $('workspace').classList.toggle('deciding', on);
    $('assistant').setAttribute('aria-expanded', on);
    if (on && innerWidth <= 1190 && !$('workspace').classList.contains('closed')) {
      $('collapse').click();
      foldedSidebar = true;
    } else if (!on) {
      if (foldedSidebar && $('workspace').classList.contains('closed')) $('collapse').click();
      foldedSidebar = false;
      if (showing) leavePreview();
    }
  }
  $('assistant').onclick = () => open(root.hidden);
  $('dc-close').onclick = () => open(false);
  function message(value = '') {
    $('dc-message').hidden = !value;
    $('dc-message').textContent = value;
  }
  function busy(on) {
    pending = on;
    $('dc-solve').disabled = on;
    $('dc-parse').disabled = on || !configured;
    for (const button of results.querySelectorAll('#dc-explain, #dc-concession button')) button.disabled = on;
  }
  function stop() {
    gate.cancel();
    busy(false);
    message();
  }
  function clearResults() {
    stop();
    if (showing) restore();
    showing = false;
    report = request = selected = explanation = null;
    concessionPanel = proposal = rounds = null;
    widthPlan = widthFocus = borrowed = null;
    widthAudits.clear();
    dualAudits.clear();
    activeChips = [];
    relaxations = [];
    affected = [];
    results.replaceChildren();
    results.hidden = true;
  }
  function invalidate() {
    const hadBuilder = builder.invalidate();
    const hadDecision = Boolean(draft || report || pending || imported);
    if (hadDecision) {
      const stale = $('dc-stale');
      stale.hidden = false;
      stale.textContent = '场景已变更，原解说已过期。请重新确认约束。';
      stale.dataset.state = 'STALE';
      clearResults();
      imported = draft = null;
      $('dc-questions').replaceChildren();
      $('dc-badges').replaceChildren();
      originalSpans();
      $('dc-source').textContent = '手动约束';
      $('dc-solve').textContent = '确定性求解';
      $('dc-conditions').open = true;
      body.scrollTop = 0;
    }
    resetForm = true;
    return hadDecision || hadBuilder;
  }
  function readForm() {
    const f = new FormData(form);
    return { basePlan: f.get('basePlan'), preference: f.get('preference'),
      minDirectMinutes: Number(f.get('minDirectMinutes')), minArea: Number(f.get('minArea')),
      maxLossMinutes: f.get('maxLossMinutes') === '' ? null : Number(f.get('maxLossMinutes')),
      maxFloorCut: Number(f.get('maxFloorCut')), protectedWindowIds: f.getAll('protectedWindowIds'),
      lockedEdges: f.getAll('lockedEdges'), allowedActions: f.getAll('allowedActions') };
  }
  function badges() {
    const c = readForm();
    const count = c.protectedWindowIds.length;
    $('dc-scope').textContent = `保护窗位 · ${count ? `已选 ${count} 窗` : '全部未排除窗位'}`;
    const checked = new Set(c.protectedWindowIds);
    for (const button of $('dc-shortcuts').querySelectorAll('button')) {
      const ids = scopeIds(button.dataset.scope);
      const active = checked.size ? ids.length === checked.size && ids.every(id => checked.has(id)) :
        button.dataset.scope === 'all';
      button.setAttribute('aria-pressed', active);
    }
    const items = [$('dc-scope').textContent, `≥ ${c.minDirectMinutes} 分`, `≥ ${c.minArea} ㎡`,
      `锁边 ${c.lockedEdges.join(' / ') || '无'}`, c.allowedActions.map(k => actionNames[k]).join(' · '),
      form.elements.preference.selectedOptions[0].textContent];
    if (c.maxLossMinutes !== null) items.push(`净损失 ≤ ${c.maxLossMinutes} 分`);
    $('dc-badges').innerHTML = draft ? items.map(v => `<span>${v}</span>`).join('') : '';
  }
  function setFields(c) {
    for (const [key, v] of Object.entries(c)) {
      if (Array.isArray(v)) {
        for (const node of form.querySelectorAll(`[name="${key}"]`)) node.checked = v.includes(node.value);
      } else form.elements[key].value = v ?? '';
    }
  }
  function originalSpans(spans = {}) {
    const panel = root.querySelector('.dc-spans'), list = panel.querySelector('ul');
    list.replaceChildren();
    panel.open = false;
    for (const [field, span] of Object.entries(spans)) {
      const item = document.createElement('li');
      item.textContent = `${fieldNames[field]} · ${field}　「${span}」`;
      list.append(item);
    }
    panel.hidden = !list.childElementCount;
  }
  function fill(c, ai = null) {
    draft = ai;
    setFields(c);
    originalSpans(ai?.fieldSpans);
    $('dc-source').textContent = ai ? '待确认约束草案' : '手动约束';
    $('dc-solve').textContent = ai ? '确认约束并求解' : '确定性求解';
    $('dc-questions').replaceChildren();
    if (ai?.unmappedPhrases?.length) {
      const warning = document.createElement('strong');
      warning.className = 'dc-unmapped';
      warning.textContent = '未映射到求解条件，需另行核对 · ' + ai.unmappedPhrases.join('、');
      $('dc-questions').append(warning);
    }
    for (const question of ai?.questions ?? []) {
      const node = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox';
      input.required = true;
      node.append(input, `已核对并修正：${question}`);
      $('dc-questions').append(node);
    }
    badges();
  }
  function scopeIds(scope) {
    return eligible.filter(w => scope === 'all' || (scope === 'first' ? w.floor === 1 : w.buildingId === scope))
      .map(w => w.id);
  }
  // Keep all unrelated form values and any required acknowledgement boxes.
  // Only an explicit solve or second-round confirmation can start a solve.
  function patchForm(patch, notice = '') {
    clearResults();
    imported = null;
    $('dc-stale').hidden = true;
    $('dc-conditions').open = true;
    if (notice) $('dc-request').open = false;
    setFields(patch);
    badges();
    for (const button of root.querySelectorAll('[data-example]')) button.setAttribute('aria-pressed', false);
    for (const name of Object.keys(patch)) {
      const el = name === 'protectedWindowIds' ? form.querySelector('.dc-windows') :
        name === 'allowedActions' ? $('dc-actions') : form.elements[name].closest('label, .dc-minutes');
      if (!el) continue;
      if (name === 'protectedWindowIds' && notice) el.open = true;
      el.animate([{ boxShadow: '0 0 0 3px #e1ad53', backgroundColor: '#fff1cd' },
        { boxShadow: '0 0 0 0 transparent', backgroundColor: 'transparent' }], 1800);
    }
    if (notice) {
      message(notice);
      $('dc-message').scrollIntoView({ block: 'nearest' });
    }
  }
  function forWindow(id) {
    if (!scopeIds('all').includes(id)) return;
    open(true);
    patchForm({ protectedWindowIds: [id], minDirectMinutes: source().scene.threshold },
      `已选 ${id}，直射下限与参考线同步，请核对后点击求解。`);
    form.querySelector('[name="protectedWindowIds"]:checked').scrollIntoView({ block: 'nearest' });
  }
  $('dc-shortcuts').onclick = event => {
    const button = event.target.closest('[data-scope]');
    if (button) patchForm({ protectedWindowIds: scopeIds(button.dataset.scope) });
  };
  $('dc-use-threshold').onclick = () => patchForm({ minDirectMinutes: source().scene.threshold });
  function populate(key, scene) {
    const entry = example(key, scene);
    text.value = entry.text;
    fill(entry.constraints, entry.unmappedPhrases.length ? {
      unmappedPhrases: entry.unmappedPhrases, questions: ['是否暂不纳入外部诉求，仅试算窗点直射与楼面？'],
    } : null);
    for (const button of root.querySelectorAll('[data-example]')) button.setAttribute('aria-pressed', button.dataset.example === key);
  }
  function sceneChanged(force = false) {
    if (!resetForm && !force) return;
    resetForm = false;
    const { scene } = source();
    builder.sceneChanged();
    eligible = windows(scene).filter(w => !w.excluded);
    const ids = eligible.map(w => [w.id, w.id]);
    $('dc-window-options').innerHTML = checkboxes('protectedWindowIds', ids);
    const scopes = [['all', '全部'], ['first', '首层'], ...scene.neighbors.map(n => [n.id, '仅 ' + n.id])];
    $('dc-shortcuts').innerHTML = scopes.map(([key, name]) =>
      `<button type="button" data-scope="${key}" ${scopeIds(key).length ? '' : 'disabled'}>${name}</button>`).join('');
    const standard = scene.neighbors.length === 1 && ids.filter(([id]) => id.startsWith('N1-1F-')).length === 3;
    const preset = $('preset').value;
    const template = preset === 'T1' || preset === 'T2';
    populate(template ? preset : standard ? 'A' : 'C', scene);
    if (!template && !standard && scene.neighbors.length !== 2) text.value = '';
  }
  for (const button of root.querySelectorAll('[data-example]')) button.onclick = () => {
    const key = button.dataset.example;
    const preset = key === 'C' ? '2' : '1';
    if ($('preset').value !== preset && !choosePreset(preset)) return;
    clearResults();
    imported = null;
    $('dc-stale').hidden = true;
    $('dc-conditions').open = true;
    populate(key, source().scene);
  };
  form.oninput = () => {
    clearResults();
    imported = null;
    badges();
  };
  text.oninput = () => {
    clearResults();
    imported = null;
    if (draft) fill(example('C', source().scene).constraints);
  };

  async function send(path, data, receive) {
    stop();
    const ticket = gate.start(data.sceneVersion, data.parentSnapshotId ?? data.snapshotId, data.selectedCandidateId);
    busy(true);
    message(path.startsWith('solver/') ? '正在逐分钟复算…' : '正在核对程序事实与模型回复…');
    try {
      const response = await fetch(`/api/${path}`, { method: 'POST', signal: ticket.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      const value = await response.json();
      if (ticket.signal.aborted) return;
      if (!response.ok) throw Error(value.error);
      const binding = data.parentSnapshotId ? { snapshotId: value.parentSnapshotId, sceneVersion: value.sceneVersion } : value;
      if (!ticket.accepts(binding, source().sceneVersion)) throw Error('SNAPSHOT_MISMATCH');
      if (!data.snapshotId) {
        const constraints = data.parentSnapshotId ? { ...data.constraints, ...value.proposedPatch } : data.constraints ?? value.constraints;
        const id = await snapshotId(data.scene, constraints);
        if (ticket.signal.aborted) return;
        if ((data.parentSnapshotId ? value.nextSnapshotId : value.snapshotId) !== id ||
          !ticket.accepts(binding, source().sceneVersion)) throw Error('SNAPSHOT_MISMATCH');
      }
      message();
      receive(value);
    } catch (e) {
      if (ticket.signal.aborted) return;
      message(!report && e.message === 'AI_PROTOCOL_REJECTED' ? '模型草案未通过核验，请核对手动条件。' :
        errors[e.message] ?? '本机请求失败，请检查服务或改用手动约束。');
      $('dc-message').scrollIntoView({ block: 'nearest' });
    } finally {
      if (!ticket.signal.aborted) busy(false);
    }
  }
  $('dc-parse').onclick = () => {
    clearResults();
    imported = null;
    if (!text.value.trim()) return message('请填写退让诉求。');
    if (draft) fill(example('C', source().scene).constraints);
    send('ai/parse-constraints', { ...source(), text: text.value }, value => {
      $('dc-stale').hidden = true;
      fill(value.constraints, value);
      $('dc-conditions').open = true;
      $('dc-request').open = false;
      body.scrollTop = 0;
    });
  };
  form.onsubmit = event => {
    event.preventDefault();
    solveForm();
  };
  function solveForm(round) {
    if (pending) return;
    clearResults();
    const input = source();
    try {
      input.constraints = normalizeConstraints(input.scene, readForm());
    } catch (e) {
      message(e.message);
      $('dc-message').scrollIntoView({ block: 'nearest' });
      return;
    }
    send('solver/run', input, value => {
      if (round && value.snapshotId !== round.nextSnapshotId) throw Error('SNAPSHOT_MISMATCH');
      request = input;
      report = value;
      const options = choices(report);
      selected = options.find(c => c.candidateId === imported?.selectedCandidateId) ?? options[0] ?? report.baselineSummary;
      relaxations = relaxationOptions(input.scene, input.constraints, report);
      widthPlan = recommendWidthSafe(input.scene, input.constraints, report);
      if (widthPlan.found) {
        widthAudits.set(widthPlan.baseCandidate.candidateId, widthPlan.baseAudit);
        widthAudits.set(widthPlan.recommended.candidateId, widthPlan.recommendedAudit);
      }
      if (round) {
        const reviewed = round.decision.review === 'WINDOW_WIDTH' && widthPlan.found && widthPlan.meetsCurrentMinArea;
        rounds = { previousRound: round.previousRound, currentRound: summarizeRound(round.decision, reviewed), reviewed };
        if (reviewed) selected = options.find(c => c.candidateId === widthPlan.recommended.candidateId) ?? selected;
      } else concessionPanel = makeConcessionPanel();
      $('dc-stale').hidden = true;
      $('dc-conditions').open = $('dc-request').open = false;
      if (imported && imported.snapshotId === report.snapshotId) show(selected);
      imported = null;
      render();
      body.scrollTop = 0;
    });
  }

  function show(item, chip, focusId, extra) {
    if (borrowed || extra?.referenceOnly || item.candidateId !== selected.candidateId) {
      stop();
      explanation = null;
    }
    // Reference views must never replace the candidate used by AI, apply or export.
    borrowed = extra?.referenceOnly ? { ...item, previewKind: extra.previewKind ?? 'width' } : null;
    if (!borrowed) selected = item;
    showing = true;
    preview(item, chip, focusId, extra);
  }
  function leavePreview() {
    stop();
    restore();
    showing = false;
    borrowed = null;
    explanation = null;
    render();
  }
  function explain() {
    const negotiation = Boolean(report.infeasibleBoundary);
    if (!showing) show(selected);
    explanation = null;
    render();
    const data = { ...request, snapshotId: report.snapshotId };
    if (!negotiation) data.selectedCandidateId = selected.candidateId;
    send(negotiation ? 'ai/negotiate-infeasible' : 'ai/explain-comparison', data, value => {
      explanation = value;
      render();
      $('dc-notes').scrollIntoView({ block: 'nearest' });
    });
  }
  function summarizeRound(decision, reviewed = false) {
    const b = report.infeasibleBoundary, { constraints: c } = request;
    const keepArea = ['RELAX_SUN', 'RELAX_LOSS'].includes(decision.concession);
    const boundary = keepArea ? b?.bestWithinArea ?? b?.bestMeetingSun : b?.bestMeetingSun ?? b?.bestWithinArea;
    const item = reviewed ? widthPlan.recommended : report.candidates[0] ?? boundary ?? report.baselineSummary;
    const label = reviewed ? '三点建议' : item === b?.bestMeetingSun ? '保日照边界' :
      item === b?.bestWithinArea ? '保面积边界' : item === report.baselineSummary ? '起点' : '中心首选';
    const rows = widthAudit(item).windows.filter(w => w.protected);
    // Freeze the conditions and readings without retaining cross-snapshot candidate IDs.
    const constraints = structuredClone(c);
    for (const value of Object.values(constraints)) if (Array.isArray(value)) Object.freeze(value);
    return Object.freeze({ snapshotId: report.snapshotId, constraints: Object.freeze(constraints), label,
      area: item.area, center: item.minDirectMinutes,
      edge3: rows.every(w => w.edge3 !== null) ? Math.min(...rows.map(w => w.edge3)) : null });
  }

  function makeConcessionPanel() {
    const panel = document.createElement('details');
    panel.id = 'dc-concession';
    const options = concessionOptions(relaxations, widthPlan);
    const widthOnly = options.some(o => o.widthOnly);
    const baseAudit = widthPlan.baseAudit ?? (report.candidates.length ? widthAudit(report.candidates[0]) : null);
    const risk = baseAudit?.protectedSummary.centerOnlyRisk;
    panel.open = Boolean(report.infeasibleBoundary || risk);
    panel.innerHTML = `<summary>继续第二轮协商</summary>
      <small>程序计算边界。确认前保留本轮条件和结果。</small>
      ${risk ? `<p class="dc-risk">中心候选中有 ${risk} 扇保护窗三点不足。</p>` : ''}
      ${configured ? `<textarea id="dc-concession-text" maxlength="800" rows="2" aria-label="第二轮协商意向" placeholder="哪些底线必须保留？哪些可以商量？"></textarea>
        <div class="dc-row"><button data-do="concession-example">填入示例</button>
        <button id="dc-choose" data-do="concession-ai">AI 理解协商意向</button></div>` : ''}
      ${options.length ? `<fieldset><legend>手动选择让步方向</legend>
        ${options.map((o, i) => `<label><input type="radio" name="concession" value="${o.id}" ${i ? '' : 'checked'}>${directionNames[o.id]}</label>`).join('')}
        <label><input type="checkbox" id="dc-review-width" ${widthOnly ? 'checked disabled' : ''}>同时满足 1.5 m 窗宽三点复核</label>
        </fieldset><button data-do="concession-manual" id="dc-generate">生成程序协商草案</button>` :
        `<p>当前没有可放宽的条件。</p>${widthPlan.found && widthPlan.meetsCurrentMinArea ?
          `<button data-do="width-next">预览三点建议 · ${fmt(widthPlan.recommended.area)} ㎡</button>` : ''}`}
      <div id="dc-proposal" aria-live="polite" hidden></div>`;
    panel.oninput = clearProposal;
    return panel;
  }

  function clearProposal() {
    if (pending) stop();
    proposal = null;
    $('dc-proposal').hidden = true;
    $('dc-proposal').replaceChildren();
  }

  function propose(manual) {
    if (pending) return;
    const data = { ...request, parentSnapshotId: report.snapshotId };
    if (manual) {
      data.concession = concessionPanel.querySelector('input[name=concession]:checked').value;
      data.review = $('dc-review-width').checked ? 'WINDOW_WIDTH' : 'NONE';
    } else {
      data.text = $('dc-concession-text').value;
      if (!data.text.trim()) return $('dc-concession-text').focus();
    }
    clearProposal();
    send(manual ? 'solver/concession' : 'ai/choose-concession', data, value => {
      const { decision: d, proposedPatch, preservedConstraints, standardBoundaryValue, widthReviewedValue, guardrailChecks } = value;
      if (!guardrailChecks?.snapshotRecomputed || !guardrailChecks.noNumericOverride || !guardrailChecks.versionBound ||
        (!manual && !guardrailChecks.sourceAnchored)) throw Error('AI_PROTOCOL_REJECTED');
      const card = $('dc-proposal');
      const ask = d.concession === 'ASK';
      const check = receipt(manual ? '（手动免验）' : '');
      card.hidden = false;
      card.innerHTML = `<strong>${ask ? '需澄清 · 条件未变' : '待确认 · ' + directionNames[d.concession]}</strong><div class="dc-quotes"></div>`;
      const lines = manual ? ['手动选择 · ' + directionNames[d.concession] + (d.review === 'WINDOW_WIDTH' ? '，复核窗宽' : '')] :
        [['让步原文', d.concessionSpan], ['底线原文', d.lockedSpan], ['复核原文', d.reviewSpan]]
          .filter(([, span]) => span).map(([name, span]) => `${name}　「${span}」`);
      if (ask) lines.push(d.question);
      card.querySelector('.dc-quotes').textContent = lines.join('\n');
      if (!ask) {
        const [[field, next]] = Object.entries(proposedPatch), old = request.constraints[field];
        const diff = `${fieldNames[field]} ${Array.isArray(old) ? constraintValue(field, old) : old} → ${constraintValue(field, next)}`;
        const cost = widthReviewedValue == null || widthReviewedValue >= standardBoundaryValue ? '' :
          `（常规边界 ${standardBoundaryValue} ㎡，兼顾窗宽额外让步 ${fmt(standardBoundaryValue - widthReviewedValue)} ㎡）`;
        card.insertAdjacentHTML('beforeend', `<strong>保持不变的约束</strong><ul>
          ${Object.entries(preservedConstraints).map(([k, v]) => `<li>✓ ${fieldNames[k]}　${constraintValue(k, v)}</li>`).join('')}</ul>
          <div class="dc-patch"><strong>程序复核差异</strong><br>${diff}${cost}
          ${d.review === 'WINDOW_WIDTH' ? '<br>已找到满足保护窗三点参考目标的候选。' : ''}</div>
          <button class="dc-primary" data-do="concession-confirm">确认变更并重新求解</button>`);
        proposal = value;
      }
      card.insertAdjacentHTML('beforeend', check);
      card.scrollIntoView({ block: 'nearest' });
    });
  }

  function confirmConcession() {
    if (pending || !proposal || proposal.parentSnapshotId !== report.snapshotId ||
      proposal.sceneVersion !== source().sceneVersion) return;
    const { decision, nextSnapshotId, proposedPatch } = proposal;
    const previousRound = summarizeRound(decision);
    patchForm(proposedPatch);
    if (form.reportValidity()) solveForm({ previousRound, nextSnapshotId, decision });
  }

  function exportReport() {
    const wasShowing = showing;
    let frame;
    try {
      // A chip may already be showing A at a specific instant. Capture that
      // evidence as-is; borrow the candidate only for an unpreviewed result.
      if (!wasShowing) show(selected);
      frame = capture();
    } catch {
      message('简报导出失败，请检查三维视口后重试。');
      $('dc-message').scrollIntoView({ block: 'nearest' });
      return;
    } finally {
      if (!wasShowing) {
        showing = false;
        restore();
      }
    }
    const html = reportHTML({ ...request, report, candidate: selected, explanation, ...frame });
    const a = document.createElement('a');
    a.download = `荫时-概念体量窗点日照试算简报-${report.snapshotId}.html`;
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  function card(item, heading = '', rank = 1) {
    if (!item) return `<div class="dc-card"><strong>${heading}</strong><p>无对应候选</p></div>`;
    const active = !borrowed && selected.candidateId === item.candidateId && showing;
    const widthPick = rounds?.reviewed && item.candidateId === widthPlan.recommended.candidateId;
    const featured = rounds?.reviewed ? widthPick : rank === 1;
    const w = item.worstWindow;
    const buttons = `<div class="dc-buttons">
      <button data-do="preview">${featured ? '叠影预览' : '预览'}</button>
      ${heading || borrowed ? '' : `<button data-do="apply">${featured ? '确认应用为 B' : '应用'}</button>`}
      ${active ? '<button data-do="restore">还原</button>' : ''}</div>`;
    const attr = `data-id="${item.candidateId}"`;
    const cls = 'dc-card' + (active ? ' selected' : '');
    if (heading) {
      const gap = item.gapToMinArea !== undefined ? `面积差 ${fmt(item.gapToMinArea)} ㎡` : `约束差 ${item.gapToSunTargetMinutes} 分`;
      return `<div class="${cls}" ${attr}><strong>${heading}</strong>
        <p>${item.title}</p><b>${fmt(item.area)} ㎡ · ${item.minDirectMinutes} 分</b><p class="dc-risk">${gap}</p>${buttons}</div>`;
    }
    if (!featured) return `<div class="${cls} dc-compact" ${attr}>
      <span title="${item.title} · ${fmt(item.area)} ㎡ · ${item.minDirectMinutes} 分">${rank}. ${item.title}</span>
      <small>${fmt(item.area)} ㎡ · ${item.minDirectMinutes} 分</small>${buttons}</div>`;
    const comparison = request.constraints.basePlan === 'b' && request.scene.a
      ? `<div class="dc-versus">
        <div>基线 A 楼面 ${fmt(area(request.scene.a))} ㎡ <b>${signed(item.area - area(request.scene.a))} ㎡</b></div>
        <div>起点 B 直射 ${w.baselineMinutes} 分 <b>${signed(w.deltaVsBaseline)} 分</b></div></div>` : '';
    return `<div class="${cls} dc-featured" ${attr}>
      <div class="dc-pick"><span>${widthPick ? '三点复核建议' : '首选推荐'}</span><strong>${item.title}</strong></div>
      <div class="dc-kpis">
        <div>楼面面积<p><b>${fmt(item.area)}</b> ㎡ <em>${item.areaDelta ? signed(item.areaDelta) : '持平'}</em></p></div>
        <div>最不利窗直射<p><b>${w.minutes}</b> 分 <em>${w.deltaVsBaseline ? signed(w.deltaVsBaseline) : '持平'}</em></p></div>
      </div>
      <small>相对起点 ${request.constraints.basePlan.toUpperCase()} · ${w.windowId} · 余量 ${w.marginMinutes} 分</small>
      ${comparison}
      ${buttons}</div>`;
  }
  function spilloverCard() {
    if (!affected.length) return '';
    const protectedBuildings = [...new Set(selected.windows.map(w => w.windowId.split('-')[0]))];
    const cross = affected.some(g => !protectedBuildings.includes(g.buildingId));
    const title = affected.some(g => g.maxLossMinutes) ?
      (cross ? '跨楼栋利益转移告警' : '未保护窗直射下降') : '未保护窗低于参考线';
    const row = (label, base, next) => `<div class="dc-flow">
      <span>${label}</span><strong>${base} → ${next} 分</strong><b>${signed(next - base)}</b></div>`;
    return `<section id="dc-spillover" aria-label="${title}">
      <strong>${title}</strong><small>最低直射 · 起点 ${request.constraints.basePlan.toUpperCase()} → 候选</small>
      ${row('保护 ' + protectedBuildings.join('、'), report.baselineSummary.minDirectMinutes, selected.minDirectMinutes)}
      ${affected.map(g => `<div class="dc-impact" data-building="${g.buildingId}">
        ${row('未保护 ' + g.buildingId, g.baselineMin, g.candidateMin)}
        <p><b>${g.belowCount} 窗低于 ${request.scene.threshold} 分</b> · 新增 ${g.newBelowCount} 窗<br>
          ${g.worstWindowId} · ${g.maxLossMinutes ? '单窗最大降幅 ' + g.maxLossMinutes + ' 分' : '最低直射窗'}</p>
        <div class="dc-buttons"><button data-do="inspect">查看受影响窗</button>
          <button data-do="protect">将 ${g.buildingId} 纳入保护重算</button></div></div>`).join('')}
      <small>纳入保护仅回填条件，需确认后求解。</small></section>`;
  }

  function widthAudit(item) {
    if (!widthAudits.has(item.candidateId))
      widthAudits.set(item.candidateId, auditWindowWidth(request.scene, item.building, { constraints: request.constraints }));
    return widthAudits.get(item.candidateId);
  }

  function openWidth(panel) {
    if (!panel.open || !panel.isConnected || !report || panel.querySelector('table')) return;
    const { scene, constraints } = request, item = borrowed ?? selected;
    const audit = widthAudit(item);
    const { protectedSummary: p, unprotectedSummary: u } = audit;
    const unavailable = audit.windows.filter(w => w.protected && w.measurement !== 'VALID').length;
    if (!audit.windows.includes(widthFocus)) {
      widthFocus = audit.windows.find(w => w.protected && w.status === 'CENTER_ONLY_RISK') ??
        p.worstEdgeWindow ?? audit.windows.find(w => w.protected);
    }
    const summary = group => `三点满足 ${group.edgePass} / ${group.total}　<span>▲ ${group.centerOnlyRisk}</span>`;
    panel.querySelector('.dc-width-body').innerHTML = `
      <small>1.5 m 窗宽三点同时直射参考敏感性，非国标满窗审批</small>
      <p><strong>${item.title} · ${fmt(item.area)} ㎡</strong></p>
      <div class="dc-row">保护窗 · 求解目标<b>${summary(p)}</b></div>
      ${unavailable ? `<p class="dc-risk">${unavailable} 扇保护窗不可测，未计作 0 分。</p>` : ''}
      ${u.total ? `<div class="dc-row">未保护 · ${scene.threshold} 分<b>${summary(u)}</b></div>` : ''}
      <div class="dc-width-matrix">${widthMatrix(audit, widthFocus)}</div>
      <small>三点同时直射（分） · 粗体为保护窗<br>▲ 中心满足，三点不足 · 选窗查看详情</small>
      <div class="dc-width-detail">${widthDetail(widthFocus)}</div>
      <div class="dc-width-cost">${widthCost(widthPlan, constraints, report.infeasibleBoundary)}</div>`;
    const matrix = panel.querySelector('.dc-width-matrix'), active = matrix.querySelector('[aria-pressed=true]');
    const top = active.getBoundingClientRect().top - matrix.getBoundingClientRect().top;
    if (top + active.offsetHeight > matrix.clientHeight) matrix.scrollTop = top - matrix.clientHeight / 2;
  }

  function previewWidth(item, row, minute) {
    const candidate = choices(report).find(c => c.candidateId === item.candidateId);
    const edgeEvidence = minute == null ? null : {
      windowId: row.windowId, minute: minute + 0.5, divergenceRanges: row.divergenceRanges,
    };
    widthFocus = row;
    show(candidate ?? item, null, row.windowId, { edgeEvidence, referenceOnly: !candidate });
    render();
  }

  function openDual(panel) {
    if (!panel.open || !panel.isConnected || !report || panel.querySelector('table')) return;
    const item = borrowed ?? selected, id = item.candidateId;
    const { scene, constraints } = request;
    if (!dualAudits.has(id)) dualAudits.set(id, auditDualSolarTerms(scene, constraints, item.building));
    panel.querySelector('.dc-dual-body').innerHTML = dualTermTable(dualAudits.get(id), item, constraints);
  }

  function previewFrontier(point) {
    if (!report || report.sceneVersion !== source().sceneVersion) return;
    const item = { ...point, worstWindow: { windowId: point.worstWindowId } };
    show(item, null, null, { referenceOnly: true, previewKind: 'pareto' });
    render();
  }

  function render() {
    if (!report) return;
    const widthOpen = results.querySelector('.dc-width-audit')?.open;
    const dualOpen = results.querySelector('.dc-dual-term')?.open;
    const chartOpen = results.querySelector('.dc-pareto')?.open ?? true;
    const preference = results.querySelector('.pc-panel')?.dataset.preference ?? 'area';
    const current = borrowed ?? selected;
    const restoreBar = (kind, text) => borrowed?.previewKind === kind
      ? `<div class="dc-reference"><div class="dc-row"><strong>${text}</strong><button data-do="restore">还原</button></div>
        ${kind === 'pareto' ? `<small>${current.title} · ${fmt(current.area)} ㎡ · 余量 ${signed(current.minSafetyMargin)} 分<br>
          单窗最大下降 ${current.maxProtectedLoss} 分 · ${current.feasible ? '满足当前条件' : '未满足当前条件，需调整后重算'}</small>` : ''}</div>` : '';
    const { stats, infeasibleBoundary: b, snapshotId: id } = report;
    const title = b ? '本轮离散枚举未找到满足方案' : report.status === 'ALREADY_SATISFIED' ? '起点满足设定条件' : '满足设定条件的退让方案';
    const candidates = b ? `<div class="dc-boundaries">${card(b.bestWithinArea, '保面积 · 最长直射')}${card(b.bestMeetingSun, '保日照 · 最高楼面')}</div>`
      : report.candidates.map((c, i) => card(c, '', i + 1)).join('');
    affected = !borrowed && (!b || showing) ? spilloverAnalysis(request.scene, request.constraints, selected) : [];
    const relax = relaxations.length ? `<div id="dc-relax"><strong>一键松弛回填试算</strong>
      <div class="dc-chips">${relaxations.map(o => `<button data-do="relax" data-relax="${o.id}">${o.label}</button>`).join('')}</div>
      <small>仅回填所选条件，核对后再求解。</small></div>` : '';
    const bottleneck = b?.bestWithinArea?.worstWindow;
    const risk = bottleneck ? `保面积瓶颈 ${bottleneck.windowId} · ${bottleneck.minutes} 分${bottleneck.primaryBlockerId ? ` · ${label(bottleneck.primaryBlockerId)}` : ''}`
      : '本轮没有保住面积底线的候选。';
    const saved = selected.savedAreaVsLowering;
    const note = b ? risk : saved > 0 ? `较整栋降层（${fmt(report.loweringComparison.area)} ㎡）多保留 ${fmt(saved)} ㎡` : `最不利窗 ${selected.worstWindow.windowId} · 余量 ${selected.minSafetyMargin} 分`;
    activeChips = explanation?.evidenceChips ?? selected.evidenceAnchors.slice(0, 5);
    const chips = activeChips.map((e, i) => `<button data-do="chip" data-index="${i}" data-mode-ref="${e.mode}">${e.mode.toUpperCase()} · ${e.windowId} · ${clock(e.minute)} · ${label(e.blockerPartId)}</button>`).join('');
    results.hidden = false;
    results.innerHTML = `${rounds ? roundComparison(rounds) : ''}<div class="dc-title"><b>03</b>程序事实<small>${showing ? '候选只读预览' : `起点 ${request.constraints.basePlan.toUpperCase()}`} · ${current.candidateId}</small></div>
      <div class="dc-facts ${b ? 'conflict' : ''}"><header><strong>${title}</strong>
      检查 ${stats.examinedCount} 组 · 合法 ${stats.legalCount} 组 · 满足设定条件 ${stats.feasibleCount} 组${stats.capped ? ' · 已达上限' : ''}</header>${candidates}${relax}</div>
      ${spilloverCard()}
      ${restoreBar('width', `三点复核 · ${fmt(current.area)} ㎡ 只读预览`)}
      <details class="dc-width-audit"${widthOpen ? ' open' : ''}>
        <summary>1.5 m 窗宽风险体检<small>${current.candidateId}</small></summary>
        <div class="dc-width-body"></div>
      </details>
      ${restoreBar('winter', '冬至剖面 · 仅保留固定基座')}
      <details class="dc-dual-term"${dualOpen ? ' open' : ''}>
        <summary>双节气复核与基座上界<small>${current.candidateId}</small></summary>
        <div class="dc-dual-body"></div>
      </details>
      ${restoreBar('pareto', '前沿预览 · 确认条件后可应用')}
      <details class="dc-pareto"${chartOpen ? ' open' : ''}>
        <summary>三目标帕累托前沿<small>${report.pareto.frontier.length} 个前沿点</small></summary>
        <div class="pc-panel" data-preference="${preference}"></div>
      </details>
      <div class="dc-notes" id="dc-notes" ${borrowed ? 'hidden' : ''}><div class="dc-row"><strong>${explanation ? 'AI 绑定' : '程序'}${b ? '边界解读' : '证据解读'}</strong>
      ${configured ? `<button data-do="ai" id="dc-explain" ${pending ? 'disabled' : ''}>${b ? 'AI 谈判建议' : 'AI 对比解说'}</button>` : '<small>离线</small>'}</div>
      <p>${note}</p><div id="dc-comment"></div><div class="dc-chips">${chips}</div>
      <small>快照 ${id} · 1 分钟中点采样<br>仅限本轮离散候选，点击证据核对整分射线。</small></div>
      <button class="dc-primary" data-do="export" ${borrowed ? 'hidden' : ''}>导出决策简报</button>`;
    if (concessionPanel && !borrowed) results.querySelector('.dc-facts').after(concessionPanel);
    const panel = results.querySelector('.dc-width-audit');
    panel.ontoggle = () => openWidth(panel);
    if (widthOpen) openWidth(panel);
    const dual = results.querySelector('.dc-dual-term');
    dual.ontoggle = () => openDual(dual);
    if (dualOpen) openDual(dual);
    renderParetoChart(results.querySelector('.pc-panel'), { pareto: report.pareto, constraints: request.constraints,
      selectedId: current.candidateId, onPreview: previewFrontier });
    if (explanation) {
      const comment = $('dc-comment');
      comment.textContent = '程序复算 · ' + explanation.summary;
      const advice = document.createElement('p');
      advice.textContent = 'AI 建议 · ' + (explanation.conflictDiagnosis ?? [explanation.focusSummary, explanation.riskAdvice].join(' '));
      comment.append(advice);
      for (const option of explanation.relaxationOptions ?? []) {
        const button = document.createElement('button');
        button.className = 'dc-link';
        button.dataset.do = 'preview';
        button.dataset.id = option.boundaryCandidateId;
        button.textContent = `${option.boundaryCandidateId} · ${option.negotiationAdvice}`;
        comment.append(button);
      }
      const anchored = draft?.snapshotId === report.snapshotId && Object.keys(draft.fieldSpans ?? {}).length;
      comment.insertAdjacentHTML('beforeend', receipt(anchored ? '' : '（仅程序事实）'));
    }
  }

  results.onclick = event => {
    const button = event.target.closest('[data-do]');
    if (!button || !report || report.sceneVersion !== source().sceneVersion) return;
    const id = button.closest('[data-id]')?.dataset.id;
    const item = choices(report).find(c => c.candidateId === id);
    const building = button.closest('[data-building]')?.dataset.building;
    switch (button.dataset.do) {
      case 'concession-example':
        clearProposal();
        $('dc-concession-text').value = '住户的四小时不能动，楼面可以商量，窗边也要考虑';
        break;
      case 'concession-ai': propose(false); break;
      case 'concession-manual': propose(true); break;
      case 'concession-confirm': confirmConcession(); break;
      case 'winter-section': {
        const current = borrowed ?? selected;
        const bound = dualAudits.get(current.candidateId).baseUpperBound;
        const { date, evidenceMinute: minute, bottleneckWindowId: windowId } = bound.winterSolstice;
        show(current, null, null, { referenceOnly: true, previewKind: 'winter',
          section: { date, minute, windowId, building: bound.baseOnlyBuilding } });
        render();
        break;
      }
      case 'width-window': {
        const audit = widthAudits.get((borrowed ?? selected).candidateId);
        widthFocus = audit.windows.find(w => w.windowId === button.dataset.window);
        results.querySelector('.dc-width-matrix [aria-pressed=true]').setAttribute('aria-pressed', false);
        button.setAttribute('aria-pressed', true);
        results.querySelector('.dc-width-detail').innerHTML = widthDetail(widthFocus);
        break;
      }
      case 'width-focus':
        previewWidth(borrowed ?? selected, widthFocus, widthFocus.divergenceRanges[0]?.[0]);
        break;
      case 'width-divergence':
        previewWidth(borrowed ?? selected, widthFocus, widthFocus.divergenceMinute.minute);
        break;
      case 'width-base':
      case 'width-next': {
        const base = button.dataset.do === 'width-base';
        const audit = base ? widthPlan.baseAudit : widthPlan.recommendedAudit;
        const row = audit.windows.find(w => w.windowId === widthPlan.windowId);
        previewWidth(base ? widthPlan.baseCandidate : widthPlan.recommended, row,
          widthPlan.firstImprovedMinute ?? row.divergenceMinute?.minute);
        break;
      }
      case 'width-fill':
        patchForm({ minArea: widthPlan.recommended.area }, '已回填三点复核建议的楼面底线，请核对约束后重新确认求解。');
        break;
      case 'inspect': {
        const group = affected.find(g => g.buildingId === building);
        show(selected, null, group.worstWindowId);
        render();
        break;
      }
      case 'protect': {
        const ids = new Set([...request.constraints.protectedWindowIds, ...scopeIds(building)]);
        patchForm({ protectedWindowIds: [...ids] }, `已纳入 ${building} 全部未排除窗，请核对后点击求解。`);
        break;
      }
      case 'relax': {
        const option = relaxations.find(o => o.id === button.dataset.relax);
        patchForm(option.patch, '已按边界回填，请核对后点击求解');
        break;
      }
      case 'preview': show(item); render(); break;
      case 'restore': leavePreview(); break;
      case 'chip': show(selected, activeChips[+button.dataset.index]); render(); break;
      case 'apply':
        if (!borrowed && report.candidates.includes(item) && item.area >= request.constraints.minArea) apply(item);
        break;
      case 'ai': explain(); break;
      case 'export': exportReport(); break;
    }
  };
  function importDecision(doc) {
    imported = doc;
    $('dc-stale').hidden = true;
    open(true);
    text.value = '';
    fill(doc.constraints);
    $('dc-conditions').open = true;
    $('dc-request').open = false;
    message(`已载入快照 ${doc.snapshotId} 的原始条件，请确认后重新求解。`);
  }
  return { invalidate, sceneChanged, importDecision, leavePreview, forWindow,
    openBuilder() { open(true, tabs[1]); tabs[1].focus(); },
    readScope: () => [...form.querySelectorAll('[name=protectedWindowIds]:checked')].map(box => box.value),
    restoreScope(ids) { setFields({ protectedWindowIds: ids }); badges(); },
    setScope(ids) { builder.invalidate(); patchForm({ protectedWindowIds: ids }); },
  };
}
