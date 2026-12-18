import { decisionGate } from './decision-state.js';
import { canonicalJSON, editActions, intentDigest, materializeIntent, sideNames } from './scene-draft.js';
import { cities, solarTerms, templateNames } from './templates.js';
import { fmt } from './ui.js';

const byId = id => document.getElementById(id);
const examples = {
  mass: '在大连大寒的空白沙盘建楼，拟建楼宽20米、深10米、三层，北侧邻楼间距12米。',
  edit: '给当前三层拟建楼加建一层。', scope: '保护邻楼 N1 的首层窗位。',
};
const numberField = (name, label, hint, min = 4, max = 200, step = 'any') =>
  `<label>${label}<input name="${name}" type="number" min="${min}" ${max == null ? '' : `max="${max}"`} step="${step}" placeholder="${hint}"></label>`;
const floorField = (name, label, hint) => numberField(name, label, hint, 1, 12, 1);
const radios = (name, title, options, selected) => `<fieldset class="builder-choices"><legend>${title}</legend>${options.map(([value, label]) =>
  `<label><input type="radio" name="${name}" value="${value}" ${value === selected ? 'checked' : ''}><span>${label}</span></label>`).join('')}</fieldset>`;
const calendar = `<div class="dc-grid"><label>城市<input name="city" list="builder-cities" placeholder="大连"></label>
  <label>2026 节气<input name="solarTerm" list="builder-terms" placeholder="大寒"></label></div>`;
const submit = label => `<button class="dc-primary" type="submit">${label}</button>`;
const directionOptions = Object.entries(sideNames);

function listText(node, rows) {
  node.replaceChildren(...rows.map(row => {
    const item = document.createElement('li');
    item.textContent = row;
    return item;
  }));
}

export function createSceneBuilder({ source, applyPrepared }) {
  const panel = byId('builder-panel'), form = byId('builder-form'), card = byId('builder-card');
  const confirm = byId('builder-confirm'), text = byId('builder-text'), gate = decisionGate();
  let kind = 'draft_massing', configured = false, fetching = false, pending, nextNeighborKey = 0;
  for (const [id, choices] of [['builder-cities', cities], ['builder-terms', solarTerms]]) {
    byId(id).replaceChildren(...Object.keys(choices).map(name => new Option(name, name)));
  }
  function message(value = '') {
    byId('builder-message').textContent = value;
    byId('builder-message').hidden = !value;
  }
  function availability(ready) {
    configured = ready;
    text.disabled = !ready;
    byId('builder-send').disabled = !ready || fetching;
    for (const button of panel.querySelectorAll('[data-builder-example]')) button.disabled = !ready;
    byId('builder-ai-hint').textContent = ready ? '转译后逐项核对' : '未配密钥 · 可使用下方离线向导';
  }
  function invalidate(stale = true) {
    const active = Boolean(pending || fetching);
    gate.cancel();
    fetching = false;
    pending = null;
    card.hidden = true;
    confirm.disabled = true;
    byId('builder-send').disabled = !configured;
    if (active || !stale) message(stale ? '场景已变更，草案已失效，请重新准备。' : '');
    return active;
  }
  function checks() {
    confirm.disabled = !pending || !pending.ticket.accepts(pending, source().sceneVersion) ||
      [...card.querySelectorAll('input[type=checkbox]')].some(input => !input.checked);
  }
  function display(ticket, sceneVersion, built, draft, inputText) {
    if (!ticket.accepts({ sceneVersion }, source().sceneVersion)) return;
    pending = { ticket, sceneVersion, built, intent: draft.intent };
    const stats = built.previewStats, worst = stats.worstWindow;
    byId('builder-origin').textContent = inputText ? 'AI 转译' : '离线向导';
    byId('builder-summary').textContent = built.summary;
    const readings = [['楼栋', `${stats.buildingCount} 栋`], ['拟建楼面', `${fmt(stats.projectArea)} ㎡`],
      ['总窗位', `${stats.totalWindows} 扇`], [`低于 ${stats.threshold} 分`, `${stats.belowThresholdCount} 扇`]];
    byId('builder-stats').replaceChildren(...readings.map(([name, value]) => {
      const cell = document.createElement('div'), term = document.createElement('dt'), number = document.createElement('dd');
      term.textContent = name; number.textContent = value;
      cell.append(term, number); return cell;
    }));
    byId('builder-worst').textContent = worst ? `最不利窗 ${worst.id} · ${worst.minutes} 分钟（参评 ${stats.measuredWindows} 窗）` : '暂无可参与预检的窗位';
    const params = byId('builder-params');
    params.open = true;
    listText(params.querySelector('ul'), built.details);
    const evidence = byId('builder-evidence');
    evidence.hidden = !inputText;
    evidence.open = false;
    evidence.querySelector('blockquote').textContent = inputText ?? '';
    listText(evidence.querySelector('ul'), Object.entries(draft.fieldSpans ?? {}).map(([field, span]) => `${field} · ${span}`));
    const clarify = byId('builder-clarify');
    clarify.replaceChildren();
    if (draft.unmappedPhrases?.length) {
      const warning = document.createElement('strong');
      warning.textContent = `需另行核对 · ${draft.unmappedPhrases.join('、')}`;
      clarify.append(warning);
    }
    for (const question of draft.questions ?? []) {
      const label = document.createElement('label'), box = document.createElement('input');
      box.type = 'checkbox';
      label.append(box, question);
      clarify.append(label);
    }
    byId('builder-impact').textContent = built.overwritesScene ? '将替换当前场景（支持 Ctrl+Z 撤销）' :
      built.kind === 'edit_action' ? '本次仅编辑拟建楼 B（支持 Ctrl+Z 撤销）' : '本次更新退让决策的保护窗位（支持 Ctrl+Z 撤销）';
    confirm.textContent = built.overwritesScene ? '确认载入沙盘' : built.kind === 'edit_action' ? '应用到 B' : '应用保护范围';
    byId('builder-ack').checked = false;
    checks();
    message();
    card.hidden = false;
    byId('builder-wizard').open = byId('builder-request').open = false;
    panel.scrollTop = 0;
  }
  card.onchange = checks;
  confirm.onclick = () => {
    checks();
    if (confirm.disabled) return;
    const { built, intent } = pending;
    invalidate(false);
    if (applyPrepared(built, intent)) {
      message(built.kind === 'protect_scope' ? '保护范围已回填，可前往退让决策核对。' : '已应用到沙盘，可按 Ctrl+Z 撤销。');
    }
  };
  for (const button of panel.querySelectorAll('[data-builder-example]')) button.onclick = () => {
    invalidate(false);
    text.value = examples[button.dataset.builderExample];
    text.focus();
  };
  text.oninput = () => invalidate(false);
  byId('builder-send').onclick = async () => {
    invalidate(false);
    const data = { ...source(), text: text.value };
    if (!data.text.trim()) return message('请填写准备建楼或操作的原文。');
    const ticket = gate.start(data.sceneVersion);
    fetching = true;
    availability(configured);
    message('正在准备草案并核对程序预检…');
    try {
      const response = await fetch('/api/ai/prepare-intent', { method: 'POST', signal: ticket.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      const value = await response.json();
      if (ticket.signal.aborted) return;
      if (!response.ok) {
        const reasons = { AI_PROTOCOL_REJECTED: '模型草案未通过核验', RATE_LIMITED: '本机请求过于频繁，请稍后重试', AI_UNAVAILABLE: 'AI 暂不可用，请使用离线向导' };
        return message([reasons[value.error] ?? '草案请求失败', value.detail].filter(Boolean).join(' · '));
      }
      if (!ticket.accepts(value, source().sceneVersion) || await intentDigest(data, value.draft) !== value.intentDigest) throw Error();
      if (ticket.signal.aborted) return;
      const built = materializeIntent(data.scene, value.draft.intent);
      if (canonicalJSON(built) !== canonicalJSON(value.materialized)) throw Error();
      display(ticket, value.sceneVersion, built, value.draft, data.text);
    } catch {
      if (!ticket.signal.aborted) message('草案与当前场景或程序预检不一致，请重新准备。');
    } finally {
      if (!ticket.signal.aborted) { fetching = false; availability(configured); }
    }
  };

  function addNeighbor() {
    const key = `neighbor${++nextNeighborKey}`, row = document.createElement('fieldset');
    row.className = 'builder-neighbor'; row.dataset.key = key;
    row.innerHTML = `<legend>邻楼</legend><div class="builder-neighbor-head">${radios(key + 'side', '相对拟建楼', directionOptions, 'N')}
      <button type="button" data-remove aria-label="移除此邻楼">移除</button></div>
      <div class="dc-grid">${numberField(key + 'gapMeters', '与拟建楼净距 / m', '12', 0.5, null)}${floorField(key + 'floors', '邻楼层数', '3')}</div>
      <details class="builder-extra"><summary>邻楼尺寸、沿边对齐与测点</summary><div class="dc-grid">
        ${numberField(key + 'width', '宽 / m', '18')}${numberField(key + 'depth', '深 / m', '8')}
        ${numberField(key + 'refHeight', '窗位测点高 / m', '1.5', 0.5, 2.2)}</div>
        ${radios(key + 'align', '沿边对齐（默认居中）', [['west', '西端 / 北端'], ['center', '居中'], ['east', '东端 / 南端']], '')}</details>`;
    byId('builder-neighbors').append(row);
    neighborLabels();
  }
  function neighborLabels() {
    const rows = form.querySelectorAll('.builder-neighbor');
    rows.forEach((row, index) => { row.firstElementChild.textContent = `邻楼 N${index + 1}`; });
    byId('builder-add-neighbor').disabled = rows.length >= 4;
  }
  function renderForm() {
    if (kind === 'draft_massing') {
      form.innerHTML = `<div class="builder-three">${numberField('width', '拟建楼宽 / m', '20')}${numberField('depth', '深 / m', '10')}${floorField('floors', '层数', '3')}</div>
        <details class="builder-extra"><summary>用地、城市与拟建楼定位</summary>${calendar}<div class="dc-grid">
          ${numberField('siteWidth', '用地宽 / m', '36')}${numberField('siteDepth', '用地深 / m', '24')}</div>
          ${radios('anchorEdge', '定位边（默认居中）', [['center', '居中'], ...directionOptions], '')}</details>
        <div id="builder-neighbors"></div><button type="button" id="builder-add-neighbor">＋ 添加邻楼</button>${submit('准备建楼草案')}`;
      addNeighbor();
    } else if (kind === 'seed_template') {
      form.innerHTML = `<details class="builder-extra"><summary>城市、节气与层数调整</summary>${calendar}<div class="dc-grid">
        ${floorField('neighborFloors', '全部邻楼层数', '随模板')}${floorField('projectFloors', '拟建楼 B 层数', '随模板')}</div></details>
        <div class="builder-tiles">${Object.entries(templateNames).map(([id, title]) => `<button data-template="${id}">${title}</button>`).join('')}</div>`;
    } else if (kind === 'edit_action') {
      form.innerHTML = `<div class="builder-tiles">${Object.entries(editActions).map(([id, title]) =>
        `<button data-edit="${id}" ${source().scene.b ? '' : 'disabled'}>${title}</button>`).join('')}</div>` +
        (source().scene.b ? '' : '<small>请先放置拟建楼 B。</small>');
    } else {
      const ids = source().scene.neighbors.map(neighbor => [neighbor.id, neighbor.id]);
      form.innerHTML = ids.length ? radios('buildingId', '保护楼栋', ids, ids[0][0]) +
        '<label><input type="checkbox" name="groundOnly">仅首层未排除窗位</label>' + submit('准备保护范围草案') : '<small>请先放置邻楼与窗位。</small>';
    }
  }
  for (const button of panel.querySelectorAll('[data-builder-kind]')) button.onclick = () => {
    invalidate(false);
    kind = button.dataset.builderKind;
    for (const item of panel.querySelectorAll('[data-builder-kind]')) item.setAttribute('aria-pressed', item === button);
    renderForm();
  };
  form.oninput = () => invalidate(false);
  form.onclick = event => {
    if (event.target.closest('#builder-add-neighbor')) { invalidate(false); addNeighbor(); }
    const remove = event.target.closest('[data-remove]');
    if (remove) { invalidate(false); remove.closest('.builder-neighbor').remove(); neighborLabels(); }
  };
  form.onsubmit = event => {
    event.preventDefault();
    invalidate(false);
    const fields = new FormData(form);
    const numeric = name => fields.get(name) ? Number(fields.get(name)) : null;
    const location = { city: fields.get('city')?.trim() || null, solarTerm: fields.get('solarTerm')?.trim() || null };
    let intent;
    if (kind === 'draft_massing') {
      const neighbors = [...form.querySelectorAll('.builder-neighbor')].map(row => {
        const key = row.dataset.key;
        return { side: fields.get(key + 'side'), align: fields.get(key + 'align') || null,
          gapMeters: numeric(key + 'gapMeters'), width: numeric(key + 'width'), depth: numeric(key + 'depth'),
          floors: numeric(key + 'floors'), refHeight: numeric(key + 'refHeight') };
      });
      intent = { kind, ...location, site: { width: numeric('siteWidth'), depth: numeric('siteDepth') },
        project: { width: numeric('width'), depth: numeric('depth'), floors: numeric('floors'), anchorEdge: fields.get('anchorEdge') || null }, neighbors };
    } else if (kind === 'seed_template') intent = { kind, ...location, templateId: event.submitter?.dataset.template,
      neighborFloors: numeric('neighborFloors'), projectFloors: numeric('projectFloors') };
    else if (kind === 'edit_action') intent = { kind, actionId: event.submitter?.dataset.edit };
    else intent = { kind, buildingId: fields.get('buildingId'), groundOnly: fields.has('groundOnly') };
    const { scene, sceneVersion } = source(), ticket = gate.start(sceneVersion);
    try { display(ticket, sceneVersion, materializeIntent(scene, intent), { intent }); }
    catch (error) { message(error.message); }
  };
  renderForm();
  return { availability, invalidate, sceneChanged() {
    if (kind === 'edit_action' || kind === 'protect_scope') renderForm();
  } };
}
