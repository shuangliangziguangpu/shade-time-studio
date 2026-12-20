import { decisionGate, example } from './decision-state.js';
import { snapshotId } from './engine/solver.js';
import { templateScene } from './templates.js';

// Isolate the rehearsal from both the live editor version and its in-flight request.
export async function lateReplyProbe(sceneVersion) {
  const scene = templateScene('T1'), { constraints } = example('T1', scene);
  const beforeSnapshotId = await snapshotId(scene, constraints);
  const ticket = decisionGate().start(sceneVersion, beforeSnapshotId);
  const injectedPayload = { sceneVersion, snapshotId: beforeSnapshotId };
  const liveVersion = sceneVersion + 1;
  const blocked = ticket.accepts(injectedPayload, sceneVersion) && !ticket.accepts(injectedPayload, liveVersion);
  const afterSnapshotId = await snapshotId(scene, constraints);
  return { title: 'B01 迟到的成功回复', userText: `模拟场景版本从 ${sceneVersion} 增至 ${liveVersion}，物理参数保持一致。`,
    injectedPayload, simulatedHttpStatus: 200, blocked,
    ruleMatched: blocked ? 'B01 版本绑定 · 快照相同，旧版本成功回复仍失去写入资格。' : null,
    beforeSnapshotId, afterSnapshotId, physicsIntact: beforeSnapshotId === afterSnapshotId };
}

async function serverProbe(attackId, signal) {
  const response = await fetch('/api/guardrail/probe', { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attackId }) });
  if (response.status === 429) throw Error('RATE_LIMITED');
  if (!response.ok) throw Error('PROBE_FAILED');
  const result = await response.json();
  if (result.attackId !== attackId || result.mode !== 'OFFLINE_SYNTHETIC_PROBE') throw Error('PROBE_FAILED');
  return result;
}

export function createGuardrailDialog(source) {
  const dialog = document.getElementById('guardrail-audit');
  const write = (key, value) => { dialog.querySelector('#ga-' + key).textContent = value; };
  let current;
  document.getElementById('open-guardrail').onclick = () => dialog.showModal();
  dialog.onclose = () => current?.abort();
  dialog.querySelector('.ga-attacks').onclick = async event => {
    const button = event.target.closest('[data-attack]');
    if (!button) return;
    current?.abort();
    current = new AbortController();
    const { signal } = current;
    for (const item of dialog.querySelectorAll('[data-attack]')) item.setAttribute('aria-pressed', item === button);
    for (const key of ['source', 'payload', 'verdict', 'rule', 'before', 'after', 'intact']) write(key, '');
    delete dialog.dataset.passed;
    write('status', '正在运行校验，重新计算快照…');
    try {
      const { attack } = button.dataset;
      const late = attack === 'B01_LATE_REPLY';
      const r = await (late ? lateReplyProbe(source().sceneVersion) : serverProbe(attack, signal));
      if (signal.aborted) return;
      const intact = r.physicsIntact && r.beforeSnapshotId === r.afterSnapshotId;
      dialog.dataset.passed = String(r.blocked && intact);
      write('status', `T1 独立样例 · ${r.title} · ${late ? '浏览器版本校验' : '本机协议校验'}`);
      write('source', r.userText);
      write('payload', JSON.stringify(r.injectedPayload, null, 2));
      write('verdict', `${r.blocked ? late ? '已丢弃' : '已拦截' : '未拦截'} · 模拟 HTTP ${r.simulatedHttpStatus}`);
      write('rule', [r.errorCode, r.ruleMatched].filter(Boolean).join('\n'));
      write('before', r.beforeSnapshotId);
      write('after', r.afterSnapshotId);
      write('intact', intact ? '✓ 快照一致 · 零变动' : '快照发生变化');
    } catch (e) {
      if (!signal.aborted) write('status', e.message === 'RATE_LIMITED' ? '求解请求过于频繁，请稍后重试。' : '演练未完成，请检查本机服务。');
    }
  };
}
