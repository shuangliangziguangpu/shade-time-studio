import { windows } from './engine/index.js';
import { normalizeConstraints, snapshotId } from './engine/solver.js';
import { decisionGate, choices, example } from './decision-state.js';
import { reportHTML } from './report.js';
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

export function createDecisionDrawer({ source, preview, restore, apply, capture, choosePreset }) {
  const root = $('decision'), form = $('dc-form'), results = $('dc-results'), gate = decisionGate();
  const body = root.querySelector('.dc-body'), text = $('dc-text');
  let configured = false, pending = false, draft, report, request, selected, explanation, showing = false;
  let imported, activeChips = [], resetForm = true, foldedSidebar = false;
  $('dc-actions').innerHTML = '<span>允许操作</span>' + checkboxes('allowedActions', Object.entries(actionNames));
  $('dc-edges').innerHTML = '<span>锁定边界</span>' + checkboxes('lockedEdges', [['N', '北'], ['S', '南'], ['E', '东'], ['W', '西']]);
  function availability(ready) {
    configured = ready;
    const name = ready ? 'AI 已就绪' : '离线求解模式（未配密钥）';
    $('assistant').title = name;
    $('dc-status').textContent = name;
    for (const node of [$('assistant'), $('dc-status')]) node.classList.toggle('ready', ready);
    $('dc-hint').textContent = ready ? '先转译，核对后再求解' : '未配置密钥，已启用离线确定性约束求解';
    text.disabled = $('dc-parse').disabled = !ready;
  }
  availability(false);
  fetch('/api/health').then(r => r.json()).then(r => availability(r.aiConfigured === true)).catch(() => availability(false));

  function open(on) {
    root.hidden = !on;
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
    results.replaceChildren();
    results.hidden = true;
  }
  function invalidate() {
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
    return hadDecision;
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
    const items = [$('dc-scope').textContent, `≥ ${c.minDirectMinutes} 分`, `≥ ${c.minArea} ㎡`,
      `锁边 ${c.lockedEdges.join(' / ') || '无'}`, c.allowedActions.map(k => actionNames[k]).join(' · '),
      form.elements.preference.selectedOptions[0].textContent];
    if (c.maxLossMinutes !== null) items.push(`净损失 ≤ ${c.maxLossMinutes} 分`);
    $('dc-badges').innerHTML = draft ? items.map(v => `<span>${v}</span>`).join('') : '';
  }
  function fill(c, ai = null) {
    draft = ai;
    for (const [key, v] of Object.entries(c)) {
      if (Array.isArray(v)) {
        for (const node of form.querySelectorAll(`[name="${key}"]`)) node.checked = v.includes(node.value);
      } else form.elements[key].value = v ?? '';
    }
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
    const ids = windows(scene).filter(w => !w.excluded).map(w => [w.id, w.id]);
    $('dc-window-options').innerHTML = checkboxes('protectedWindowIds', ids);
    const standard = scene.neighbors.length === 1 && ids.filter(([id]) => id.startsWith('N1-1F-')).length === 3;
    populate(standard ? 'A' : 'C', scene);
    if (!standard && scene.neighbors.length !== 2) text.value = '';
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

  function show(item, chip) {
    if (item.candidateId !== selected.candidateId) {
      stop();
      explanation = null;
    }
    selected = item;
    showing = true;
    preview(item, chip);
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

  function card(item, heading = '') {
    if (!item) return `<div class="dc-card"><strong>${heading}</strong><p>无对应候选</p></div>`;
    const active = selected.candidateId === item.candidateId && showing;
    const w = item.worstWindow;
    const gap = item.gapToMinArea !== undefined ? `面积差 ${fmt(item.gapToMinArea)} ㎡` : `约束差 ${item.gapToSunTargetMinutes} 分`;
    return `<div class="dc-card ${active ? 'selected' : ''}" data-id="${item.candidateId}">
      <strong>${heading || item.title}</strong>
      ${heading ? `<p>${item.title}</p><b>${fmt(item.area)} ㎡ · ${item.minDirectMinutes} 分</b><p class="dc-risk">${gap}</p>` : `
      <p><b>${fmt(item.area)}</b> ㎡ (${signed(item.areaDelta)})　<b>${w.minutes}</b> 分 (${signed(w.deltaVsBaseline)})</p>
      <small>${w.windowId} · 余量 ${w.marginMinutes} 分${item.zeroMarginWindows.length ? ` · ${item.zeroMarginWindows.length} 窗踩线` : ''}</small>`}
      <div class="dc-buttons"><button data-do="preview">叠影预览</button>
      ${heading ? '' : '<button data-do="apply">确认应用为 B</button>'}
      ${active ? '<button data-do="restore">还原</button>' : ''}</div></div>`;
  }
  function render() {
    if (!report) return;
    const { stats, infeasibleBoundary: b, snapshotId: id } = report;
    const title = b ? '本轮离散枚举未找到满足方案' : report.status === 'ALREADY_SATISFIED' ? '起点满足设定条件' : '满足设定条件的退让方案';
    const candidates = b ? `<div class="dc-boundaries">${card(b.bestWithinArea, '保面积 · 本轮候选最长直射')}${card(b.bestMeetingSun, '保日照 · 本轮候选最高面积')}</div>` : report.candidates.map(c => card(c)).join('');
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
      检查 ${stats.examinedCount} 组 · 合法 ${stats.legalCount} 组 · 满足设定条件 ${stats.feasibleCount} 组${stats.capped ? ' · 已达上限' : ''}</header>${candidates}</div>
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
    switch (button.dataset.do) {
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
  return { invalidate, sceneChanged, importDecision, leavePreview };
}
