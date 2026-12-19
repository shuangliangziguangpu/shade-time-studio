import { area, windows } from './engine/index.js';
import { normalizeConstraints, snapshotId } from './engine/solver.js';
import { decisionGate, choices, example } from './decision-state.js';
import { relaxationOptions, spilloverAnalysis } from './decision-insights.js';
import { reportHTML } from './report.js';
import { createSceneBuilder } from './scene-builder.js';
import { label, fmt, signed } from './ui.js';

const $ = id => document.getElementById(id);
const clock = m => [Math.floor(m / 60), m % 60].map(v => String(v).padStart(2, '0')).join(':');
const actionNames = { north_setback: '北退', side_setback: '侧退', shift_ew: '东西错位', shift_s: '南移', lower_floors: '减层' };
const errors = {
  RATE_LIMITED: '本机请求过于频繁，请稍后重试。',
  AI_UNAVAILABLE: 'AI 暂不可用，请使用手动条件与确定性求解。',
  AI_TIMEOUT: 'AI 请求超时，仍可使用程序结果。',
  AI_PROTOCOL_REJECTED: '模型回复未通过事实核验，已展示程序确定性边界结果',
  SNAPSHOT_MISMATCH: '快照不一致，请重新求解。', STATUS_MISMATCH: '求解状态不匹配，请重新求解。',
  INVALID_INPUT: '请核对场景和约束。', BODY_TOO_LARGE: '场景请求超过 64 KB。',
};
const checkboxes = (name, pairs) => pairs.map(([id, title]) =>
  `<label><input type="checkbox" name="${name}" value="${id}">${title}</label>`).join('');

export function createDecisionDrawer({ source, preview, restore, apply, capture, choosePreset, applyPrepared }) {
  const root = $('decision'), form = $('dc-form'), results = $('dc-results'), gate = decisionGate();
  const body = root.querySelector('.dc-body'), text = $('dc-text');
  let configured = false, pending = false, draft, report, request, selected, explanation, showing = false;
  let imported, activeChips = [], resetForm = true, foldedSidebar = false;
  let relaxations = [], affected = [], eligible = [];
  const builder = createSceneBuilder({ source, applyPrepared });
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
    const ai = $('dc-explain');
    if (ai) ai.disabled = on;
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
  function fill(c, ai = null) {
    draft = ai;
    setFields(c);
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
  // Only the submit handler can start a solver request.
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
    const ticket = gate.start(data.sceneVersion, data.snapshotId, data.selectedCandidateId);
    busy(true);
    message(path === 'solver/run' ? '正在逐分钟复算…' : '正在核对程序事实与模型回复…');
    try {
      const response = await fetch(`/api/${path}`, { method: 'POST', signal: ticket.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      const value = await response.json();
      if (ticket.signal.aborted) return;
      if (!response.ok) throw Error(value.error);
      if (!ticket.accepts(value, source().sceneVersion)) throw Error('SNAPSHOT_MISMATCH');
      if (!data.snapshotId) {
        const id = await snapshotId(data.scene, data.constraints ?? value.constraints);
        if (ticket.signal.aborted) return;
        if (value.snapshotId !== id || !ticket.accepts(value, source().sceneVersion)) throw Error('SNAPSHOT_MISMATCH');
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
      request = input;
      report = value;
      const options = choices(report);
      selected = options.find(c => c.candidateId === imported?.selectedCandidateId) ?? options[0] ?? report.baselineSummary;
      $('dc-stale').hidden = true;
      $('dc-conditions').open = $('dc-request').open = false;
      if (imported && imported.snapshotId === report.snapshotId) show(selected);
      imported = null;
      render();
      body.scrollTop = 0;
    });
  };

  function show(item, chip, focusId) {
    if (item.candidateId !== selected.candidateId) {
      stop();
      explanation = null;
    }
    selected = item;
    showing = true;
    preview(item, chip, focusId);
  }
  function leavePreview() {
    stop();
    restore();
    showing = false;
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
    const active = selected.candidateId === item.candidateId && showing;
    const w = item.worstWindow;
    const buttons = `<div class="dc-buttons">
      <button data-do="preview">${rank > 1 ? '预览' : '叠影预览'}</button>
      ${heading ? '' : `<button data-do="apply">${rank > 1 ? '应用' : '确认应用为 B'}</button>`}
      ${active ? '<button data-do="restore">还原</button>' : ''}</div>`;
    const attr = `data-id="${item.candidateId}"`;
    const cls = 'dc-card' + (active ? ' selected' : '');
    if (heading) {
      const gap = item.gapToMinArea !== undefined ? `面积差 ${fmt(item.gapToMinArea)} ㎡` : `约束差 ${item.gapToSunTargetMinutes} 分`;
      return `<div class="${cls}" ${attr}><strong>${heading}</strong>
        <p>${item.title}</p><b>${fmt(item.area)} ㎡ · ${item.minDirectMinutes} 分</b><p class="dc-risk">${gap}</p>${buttons}</div>`;
    }
    if (rank > 1) return `<div class="${cls} dc-compact" ${attr}>
      <span title="${item.title} · ${fmt(item.area)} ㎡ · ${item.minDirectMinutes} 分">${rank}. ${item.title}</span>
      <small>${fmt(item.area)} ㎡ · ${item.minDirectMinutes} 分</small>${buttons}</div>`;
    const comparison = request.constraints.basePlan === 'b' && request.scene.a
      ? `<div class="dc-versus">
        <div>基线 A 楼面 ${fmt(area(request.scene.a))} ㎡ <b>${signed(item.area - area(request.scene.a))} ㎡</b></div>
        <div>起点 B 直射 ${w.baselineMinutes} 分 <b>${signed(w.deltaVsBaseline)} 分</b></div></div>` : '';
    return `<div class="${cls} dc-featured" ${attr}>
      <div class="dc-pick"><span>首选推荐</span><strong>${item.title}</strong></div>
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
  function render() {
    if (!report) return;
    const { stats, infeasibleBoundary: b, snapshotId: id } = report;
    const title = b ? '本轮离散枚举未找到满足方案' : report.status === 'ALREADY_SATISFIED' ? '起点满足设定条件' : '满足设定条件的退让方案';
    const candidates = b ? `<div class="dc-boundaries">${card(b.bestWithinArea, '保面积 · 最长直射')}${card(b.bestMeetingSun, '保日照 · 最高楼面')}</div>`
      : report.candidates.map((c, i) => card(c, '', i + 1)).join('');
    affected = !b || showing ? spilloverAnalysis(request.scene, request.constraints, selected) : [];
    relaxations = relaxationOptions(request.scene, request.constraints, report);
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
    results.innerHTML = `<div class="dc-title"><b>03</b>程序事实<small>${showing ? '候选只读预览' : `起点 ${request.constraints.basePlan.toUpperCase()}`} · ${selected.candidateId}</small></div>
      <div class="dc-facts ${b ? 'conflict' : ''}"><header><strong>${title}</strong>
      检查 ${stats.examinedCount} 组 · 合法 ${stats.legalCount} 组 · 满足设定条件 ${stats.feasibleCount} 组${stats.capped ? ' · 已达上限' : ''}</header>${candidates}${relax}</div>
      ${spilloverCard()}
      <div class="dc-notes" id="dc-notes"><div class="dc-row"><strong>${explanation ? 'AI 绑定' : '程序'}${b ? '边界解读' : '证据解读'}</strong>
      ${configured ? `<button data-do="ai" id="dc-explain" ${pending ? 'disabled' : ''}>${b ? 'AI 谈判建议' : 'AI 对比解说'}</button>` : '<small>离线</small>'}</div>
      <p>${note}</p><div id="dc-comment"></div><div class="dc-chips">${chips}</div>
      <small>快照 ${id} · 1 分钟中点采样<br>仅限本轮离散候选，点击证据核对整分射线。</small></div>
      <button class="dc-primary" data-do="export">导出决策简报</button>`;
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
    }
  }

  results.onclick = event => {
    const button = event.target.closest('[data-do]');
    if (!button || !report || report.sceneVersion !== source().sceneVersion) return;
    const id = button.closest('[data-id]')?.dataset.id;
    const item = choices(report).find(c => c.candidateId === id);
    const building = button.closest('[data-building]')?.dataset.building;
    switch (button.dataset.do) {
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
      case 'apply': apply(item); break;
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
