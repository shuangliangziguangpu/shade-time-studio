import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cases, defaults } from '../scripts/ablation-cases.mjs';
import { keywords, score, probe, summarize, evaluate, replay } from '../scripts/eval-ai-ablation.mjs';

test('消融题集：15 条独立原文、9 字段、合法对照与单点篡改', () => {
  assert.equal(cases.length, 15);
  assert.equal(new Set(cases.map(c => c.id)).size, 15);
  assert.equal(new Set(cases.map(c => c.text)).size, 15);
  assert.equal(cases.filter(c => c.external).length, 4);
  assert.equal(cases.filter(c => c.alternative).length, 3);
  assert.equal(Object.keys(defaults).length, 9);
  for (const sample of cases) {
    assert.deepEqual(Object.keys(sample.gold), Object.keys(defaults));
    assert.equal(Object.keys(sample.mutation).length, 1);
    assert.ok(probe(sample), sample.id);
  }
});

test('消融评分：冲突仅允许给出的值，澄清另计且外部要求不得遗漏', () => {
  const conflict = cases.find(c => c.alternative);
  const answer = keywords(conflict.text);
  Object.assign(answer.constraints, conflict.alternative);
  assert.deepEqual(score(conflict, answer), { mismatches: [], hit: true, falseAlarm: false });
  answer.constraints.minArea = 699;
  assert.deepEqual(score(conflict, answer).mismatches, ['minArea']);
  assert.equal(score(conflict, { ...answer, questions: ['是否继续？'] }).hit, false);
  const external = cases.find(c => c.external);
  const rule = keywords(external.text);
  assert.equal(score(external, rule).hit, true);
  assert.equal(score(external, { ...rule, unmappedPhrases: rule.unmappedPhrases.slice(1) }).hit, false);
  assert.equal(score(external, { ...rule, questions: ['是否暂不考虑外部要求？仅按日照和楼面？'] }).hit, false);
  assert.equal(score(external).mismatches.length, 9);
});

test('消融统计：失败留在分母和中位数，区分本机拒收、上游故障与受控探针', () => {
  const sample = cases[0], right = score(sample, keywords(sample.text));
  const rows = [[200, 200, 10], [502, 200, 30], [503, 502, 50], [200, 200, 20]].map(([http, upstream, elapsedMs]) =>
    ({ sample, record: { http, elapsedMs, receipt: { http: upstream } }, ruleScore: right,
      aiScore: http === 200 ? right : score(sample), blocked: false }));
  const m = summarize(rows);
  assert.deepEqual([m.total, m.live.exact, m.firstPass, m.medianMs, m.local502, m.upstream502, m.blockedProbes],
    [4, 2, 2, 25, 1, 1, 0]);
});

test('M3 消融归档：逐题回放请求、回执、草案、金标与统计，交换回执即失败', async () => {
  const metrics = await replay();
  assert.deepEqual(metrics.baseline, { exact: 7, hits: 4, falseAlarms: 2 });
  const { rows } = JSON.parse(await readFile('docs/evidence/m3/ablation.json', 'utf8'));
  const records = rows.map(r => r.record);
  assert.equal(new Set(records.map(r => r.receipt.idDigest)).size, cases.length);
  assert.deepEqual(records.filter(r => r.http !== 200).map(r => [r.id, r.http, r.response.error, r.receipt.finish]),
    [['A04', 502, 'AI_PROTOCOL_REJECTED', 'length']]);
  for (const [i, r] of records.entries()) {
    const start = Date.parse(r.startedAtUtc), end = Date.parse(r.endedAtUtc);
    const a = Date.parse(r.receipt.startedAtUtc), b = Date.parse(r.receipt.endedAtUtc);
    assert.ok(start <= a && a <= b && b <= end && Math.abs(end - start - r.elapsedMs) < 10);
    assert.ok(!i || start >= Date.parse(records[i - 1].endedAtUtc));
    assert.equal(r.receipt.http, 200);
    assert.equal(r.receipt.model, 'deepseek-flash');
    assert.match(r.receipt.idDigest, /^[0-9a-f]{64}$/);
    assert.match(r.receipt.contentDigest, /^[0-9a-f]{64}$/);
  }
  const [a, b] = records.filter(r => r.receipt);
  [a.receipt, b.receipt] = [b.receipt, a.receipt];
  await assert.rejects(evaluate(records), /ABLATION_MISMATCH/);
});
