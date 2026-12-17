import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, area, preset } from '../src/engine/index.js';
import { solve } from '../src/engine/solver.js';
import { decisionGate, example, previewScene, choices } from '../src/decision-state.js';

test('B01：撤销、版本前进、过期快照、候选切换与迟到响应均不再有写入资格', () => {
  const gate = decisionGate();
  const ticket = gate.start(1, 'id1', 'CAND_01');
  const reply = { sceneVersion: 1, snapshotId: 'id1', recommendedCandidateId: 'CAND_01' };
  assert.ok(ticket.accepts(reply, 1));
  assert.ok(!ticket.accepts(reply, 2));
  assert.ok(!ticket.accepts({ ...reply, snapshotId: 'id2' }, 1));
  assert.ok(!ticket.accepts({ ...reply, recommendedCandidateId: 'CAND_02' }, 1));
  const next = gate.start(1);
  assert.ok(ticket.signal.aborted && !ticket.accepts(reply, 1));
  gate.cancel();
  assert.ok(next.signal.aborted && !next.accepts(reply, 1));
});

test('示例不改原场景；叠影 B 独立于已编辑 B 和锁定 A；无解两界均可预览', async () => {
  const s = preset();
  s.b.segments[1].n = 4;
  const a = example('A', s);
  assert.equal(a.constraints.protectedWindowIds.length, 3);
  const options = choices(await solve(s, a.constraints));
  assert.equal(options[0].area, 706);
  const shown = previewScene(s, options[0]);
  assert.equal(analyze(shown).b['N1-1F-W2'].minutes, 246);
  assert.deepEqual([area(s.a), area(s.b), area(shown.b)], [800, 720, 706]);
  const b = await solve(s, example('B', s).constraints);
  assert.equal(b.status, 'INFEASIBLE');
  assert.equal(choices(b).length, 2);
  assert.equal(example('C', preset(2)).constraints.minDirectMinutes, 120);
  const d = example('D', s);
  assert.match(d.text, /开发商.*760㎡.*北楼.*4小时.*消防车道.*古树/);
  assert.ok(d.unmappedPhrases.every(p => d.text.includes(p)));
  assert.equal((await solve(s, d.constraints)).status, 'INFEASIBLE');
});
