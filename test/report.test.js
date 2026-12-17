import test from 'node:test';
import assert from 'node:assert/strict';
import { preset, deserialize } from '../src/engine/index.js';
import { solve } from '../src/engine/solver.js';
import { choices, example } from '../src/decision-state.js';
import { reportHTML, readDecision } from '../src/report.js';
import { comparisonSummary, negotiationSummary } from '../server/ai-protocol.js';

test('简报为离线单文件：整页打印样式、截图、逐窗结果、可复算原快照与可导入预览几何', async () => {
  for (const key of ['A', 'B', 'C']) {
    const scene = preset(key === 'C' ? 2 : 1), { constraints } = example(key, scene);
    const report = await solve(scene, constraints, 2), candidate = choices(report)[0] ?? report.baselineSummary;
    const html = reportHTML({ scene, constraints, report, candidate, image: 'data:image/png;base64,AAAA', minute: 720 });
    assert.match(html, /@page\s*\{\s*size:\s*A4/);
    assert.match(html, /data:image\/png;base64,AAAA/);
    assert.doesNotMatch(html, /<script|https?:\/\//i);
    assert.ok(html.includes(report.snapshotId) && html.includes('N1-1F-W2'));
    assert.match(html, /<h1>概念体量窗点日照试算简报<\/h1>.*窗点累计直射 · 前期概念推敲，非报建满窗审查/);
    assert.match(html, /满足设定条件 \d+ 组/);
    assert.doesNotMatch(html, /无几何可行解|达标|面积上限|满足当前约束/);
    if (key === 'B') assert.match(html, /本轮离散枚举未找到满足方案.*本轮候选最高面积.*706/);
    const [source, preview] = [...html.matchAll(/href="data:application\/json;charset=utf-8,([^"]+)"/g)].map(m => decodeURIComponent(m[1]));
    assert.deepEqual(deserialize(preview).b, candidate.building);
    const doc = await readDecision(source);
    assert.equal((await solve(doc.scene, doc.constraints)).snapshotId, report.snapshotId);
    const altered = JSON.parse(source);
    altered.constraints.minArea++;
    await assert.rejects(readDecision(JSON.stringify(altered)), /快照/);
    await assert.rejects(readDecision(JSON.stringify({ ...JSON.parse(source), minutes: 900 })), RangeError);
    assert.throws(() => reportHTML({ scene, constraints, report, candidate, explanation: { snapshotId: 'old' } }), /过期/);
  }
});

test('简报分列复算事实与定性建议，谈判选项绑定各自的候选编号', async () => {
  for (const key of ['A', 'B']) {
    const scene = preset(), { constraints } = example(key, scene);
    const report = await solve(scene, constraints), [candidate] = choices(report);
    const binding = { snapshotId: report.snapshotId, sceneVersion: report.sceneVersion };
    const explanation = key === 'A'
      ? { ...binding, recommendedCandidateId: candidate.candidateId, summary: comparisonSummary(candidate),
        focusSummary: '满足设定条件。', riskAdvice: '先复核窗点。' }
      : { ...binding, summary: negotiationSummary(report.infeasibleBoundary), conflictDiagnosis: '需要权衡。',
        relaxationOptions: choices(report).map(o => ({ boundaryCandidateId: o.candidateId, negotiationAdvice: '先协商。' })) };
    const html = reportHTML({ scene, constraints, report, candidate, explanation, image: '', minute: 720 });
    assert.ok(html.includes('程序摘要｜' + explanation.summary));
    if (key === 'A') assert.match(html, /AI 建议｜ 满足设定条件。 先复核窗点。/);
    else for (const o of choices(report)) assert.ok(html.includes(o.candidateId + ' · 先协商。'));
  }
});

test('简报按当前时制和截图所选窗列示三点同时直射，保留独立的中心点目标与复算口径', async () => {
  for (const timeMode of ['beijing', 'trueSolar']) {
    const scene = { ...preset(), timeMode }, { constraints } = example('A', scene);
    const report = await solve(scene, constraints), candidate = report.candidates[0];
    const input = { scene, constraints, report, candidate, image: '', minute: 720 };
    const html = reportHTML(input), solar = timeMode === 'trueSolar';
    assert.ok(html.includes('08:00–16:00 ' + (solar ? '真太阳时' : '北京时间')));
    assert.ok(html.includes('真太阳时相对北京时间 -5.51 分'));
    assert.ok(html.includes('窗宽 1.5 m 端点参考敏感性，非国标满窗'));
    assert.ok(html.includes('N1-1F-W2 · 左中右同时直射（建前 / A / B） 480 / 163 / ' + (solar ? 228 : 227)));
    assert.equal(candidate.worstWindow.minutes, solar ? 247 : 246);
    assert.match(reportHTML({ ...input, windowId: 'N1-1F-W1' }), /N1-1F-W1 · 左中右同时直射.*480 \/ 182 \/ 261/);
    const source = decodeURIComponent(html.match(/href="data:application\/json;charset=utf-8,([^"]+)"/)[1]);
    assert.equal((await readDecision(source)).scene.timeMode, timeMode);
  }
});
