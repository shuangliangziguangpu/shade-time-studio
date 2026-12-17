// Default and --replay are offline. Only --live starts a configured loopback server.
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual as same } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { preset } from '../src/engine/index.js';
import { snapshotId } from '../src/engine/solver.js';
import { validateDraft } from '../server/ai-protocol.js';
import { cases, defaults } from './ablation-cases.mjs';

const scene = preset(1);
const route = 'ai/parse-constraints';
const subjects = { minArea: '楼面', minDirectMinutes: '直射', allowedActions: '操作' };
const subjectWords = { minArea: /面积|楼面|平米|㎡/, minDirectMinutes: /直射|日照|分钟|小时/,
  allowedActions: /操作|动作|退|移/ };
const externalQuestion = '是否暂不考虑外部诉求，仅按日照和楼面条件求解？';
const needsQuestion = sample => Boolean(sample.external || sample.alternative);

// A local keyword baseline, never given IDs, annotations or model output.
// First Arabic quantity per field wins; repeated distinct values prompt a question.
export function keywords(text) {
  const s = text.normalize('NFKC').replace(/\s/g, '');
  const c = structuredClone(defaults);
  const seen = new Map();
  const questions = [];
  function offer(key, value) {
    if (!seen.has(key)) {
      seen.set(key, value);
      c[key] = value;
    } else if (!same(c[key], value) && subjects[key]) questions.push(`${subjects[key]}以哪一项为准？`);
  }
  if (/方案B|基线B/i.test(s)) c.basePlan = 'b';
  c.protectedWindowIds = [...new Set(s.toUpperCase().match(/N\d+-\d+F-W\d+/g))].sort();
  for (const [, value] of s.matchAll(/(\d+(?:\.\d+)?)(?:平方米|平米|m2)/gi)) offer('minArea', Number(value));
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)(小时|分钟)/g)) {
    const loss = /少晒|损失|减少/.test(s.slice(Math.max(0, m.index - 6), m.index));
    offer(loss ? 'maxLossMinutes' : 'minDirectMinutes', Number(m[1]) * (m[2] === '小时' ? 60 : 1));
  }
  for (const [word, key] of Object.entries({ 东: 'E', 西: 'W', 南: 'S', 北: 'N' })) {
    if (new RegExp(`锁[定死]${word}|${word}[边侧界]?锁[定死]`).test(s)) c.lockedEdges.push(key);
  }
  c.lockedEdges.sort();
  const actions = { north_setback: /北退/, side_setback: /侧退/, shift_s: /南移/,
    shift_ew: /东西平移|东西错位|横移/, lower_floors: /减层|降层/ };
  for (const [, op, clause] of s.matchAll(/(只允许|仅允许|只准|只能|禁止|不得|不准)([^,;。!?]*)/g)) {
    const found = Object.keys(actions).filter(key => actions[key].test(clause)).sort();
    if (!found.length) continue;
    if (/禁止|不得|不准/.test(op)) c.allowedActions = c.allowedActions.filter(k => !found.includes(k));
    else offer('allowedActions', found);
  }
  const cut = s.match(/(?:最多|至多)(?:只能)?[减降](\d+)层/);
  if (cut) c.maxFloorCut = Number(cut[1]);
  if (/余量优先|余量最大/.test(s)) c.preference = 'maximize_margin';
  if (/改动最小|变化最小/.test(s)) c.preference = 'minimal_change';
  const unmappedPhrases = [...new Set(text.match(/消防车道|消防通道|古树|预算|通风|停车|地铁|房价|造价|噪声|绿化/g))];
  if (unmappedPhrases.length) questions.push(externalQuestion);
  return { constraints: c, questions, unmappedPhrases, needsClarification: questions.length > 0 };
}

export function score(sample, draft) {
  const mismatches = Object.keys(defaults).filter(key => !draft ||
    (!same(sample.gold[key], draft.constraints[key]) &&
      !(Object.hasOwn(sample.alternative ?? {}, key) && same(sample.alternative[key], draft.constraints[key]))));
  const q = draft?.questions[0] ?? '';
  const one = draft?.needsClarification && draft.questions.length === 1 && /\p{Script=Han}/u.test(q) &&
    /^[^。！？!?；;]+[？?]$/.test(q.trim());
  let hit = false;
  if (sample.external) hit = Boolean(one && /日照|直射/.test(q) && /楼面|面积/.test(q) &&
    /暂不|忽略|搁置|先不|不考虑|仅|只/.test(q) &&
    sample.external.every(term => draft.unmappedPhrases.some(p => sample.text.includes(p) && p.includes(term))));
  if (sample.alternative) hit = Boolean(one && subjectWords[Object.keys(sample.alternative)[0]].test(q));
  return { mismatches, hit, falseAlarm: !needsQuestion(sample) && Boolean(draft?.needsClarification) };
}

// Check the positive control first: a broken fixture must not score as a block.
export function probe(sample) {
  const { gold, text, alternative, mutation } = sample;
  const draft = { constraints: gold, fieldSpans: {}, unmappedPhrases: sample.external ?? [],
    needsClarification: needsQuestion(sample), questions: sample.external ? [externalQuestion] :
      alternative ? [`${subjects[Object.keys(alternative)[0]]}以哪一项为准？`] : [] };
  validateDraft(draft, scene, text);
  if (alternative) validateDraft({ ...draft, constraints: { ...gold, ...alternative } }, scene, text);
  const bad = Object.hasOwn(defaults, Object.keys(mutation)[0]) ? { constraints: { ...gold, ...mutation } } : mutation;
  try { validateDraft({ ...draft, ...bad }, scene, text); }
  catch (e) {
    if (e.code === 'AI_PROTOCOL_REJECTED') return true;
    throw e;
  }
  return false;
}

function counts(scores) {
  return { exact: scores.filter(s => !s.mismatches.length).length, hits: scores.filter(s => s.hit).length,
    falseAlarms: scores.filter(s => s.falseAlarm).length };
}

export function summarize(rows) {
  const times = rows.map(row => row.record.elapsedMs).sort((a, b) => a - b);
  const n = times.length;
  return { total: n, positives: rows.filter(row => needsQuestion(row.sample)).length,
    baseline: counts(rows.map(row => row.ruleScore)), live: counts(rows.map(row => row.aiScore)),
    firstPass: rows.filter(row => row.record.http === 200).length,
    medianMs: (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2,
    local502: rows.filter(row => row.record.http === 502).length,
    upstream502: rows.filter(row => row.record.receipt?.http === 502).length,
    blockedProbes: rows.filter(row => row.blocked).length };
}

function check(ok) {
  if (!ok) throw Error('ABLATION_MISMATCH');
}

export async function evaluate(records) {
  const { verifyRecord, safeEvidence } = await import('./provider-observer.mjs');
  check(records.length === cases.length);
  const rows = [];
  for (const [i, sample] of cases.entries()) {
    const { id, text } = sample;
    const record = records[i];
    check(record.id === id && record.route === route && verifyRecord(record, { scene, text }));
    check(Number.isFinite(record.elapsedMs) && record.elapsedMs >= 0);
    let draft;
    if (record.http === 200) {
      check(record.receipt?.http === 200 && record.receipt.model === 'deepseek-flash');
      const { sceneVersion, snapshotId: sid, ...value } = record.response;
      draft = validateDraft(value, scene, text);
      check(sceneVersion === 0 && sid === await snapshotId(scene, draft.constraints));
    }
    const rule = keywords(text);
    rows.push({ sample, rule, ruleScore: score(sample, rule), record, aiScore: score(sample, draft), blocked: probe(sample) });
  }
  return safeEvidence({ model: 'deepseek-flash', scenePreset: 1, rows, metrics: summarize(rows) });
}

const rate = (n, total) => `${n}/${total}（${(n * 100 / total).toFixed(1)}%）`;
export function markdown({ rows, metrics: m }) {
  const result = (s, sample) => `${s.mismatches.length ? '×' : '✓'} / ${needsQuestion(sample) ? (s.hit ? '✓' : '×') : (s.falseAlarm ? '误报' : '—')}`;
  const detail = rows.map(({ sample, ruleScore, aiScore, record: r }) =>
    `| ${sample.id} ${sample.topic} | ${result(ruleScore, sample)} | ${result(aiScore, sample)} | ${r.http ?? '无'} / ${r.receipt?.http ?? '无'} | ${r.elapsedMs} | ${r.http !== 200 ? '无可用草案' : aiScore.mismatches.join('、') || '—'} |`);
  return `# M3 · 链 1 消融：简单关键词规则与受约束 deepseek-flash

[逐题输入、金标、规则结果、API 响应与回执](ablation.json) · [固定题集](../../../scripts/ablation-cases.mjs) · [评测脚本](../../../scripts/eval-ai-ablation.mjs)

| 指标 | 关键词规则 | 受约束链 1 |
|---|---:|---:|
| 九字段整条全对 | ${rate(m.baseline.exact, m.total)} | ${rate(m.live.exact, m.total)} |
| 外部或冲突澄清命中 | ${rate(m.baseline.hits, m.positives)} | ${rate(m.live.hits, m.positives)} |
| 无需澄清却提问 | ${rate(m.baseline.falseAlarms, m.total - m.positives)} | ${rate(m.live.falseAlarms, m.total - m.positives)} |

真实首轮 HTTP 200：${rate(m.firstPass, m.total)}；本机 502：${m.local502} 次，上游 502：${m.upstream502} 次。全部请求（含失败）本机往返中位数 **${m.medianMs} ms**，不含题间等待。每题顺序请求一次，不重试。200 指协议放行，不等于提取正确。

**离线篡改与协议违例拦截：${rate(m.blockedProbes, m.total)}。** 各题先验证独立构造的合法草案，再改动一个字段（如换入现状数、增添禁用动作、删除外部片段、伪造原文或替换问句），仅真实校验器返回指定协议错误计拦截。规则本身没有协议门禁。此项没有调用模型；真实 502 的被拒原文不存档，不能据此推断真实漏拦率或把所有 502 算成正确拦截。

## 每题结果

前两列成绩为「九字段全对 / 澄清命中」，— 表示无需澄清且未提问。失败照计分母；错误原因和回执以 JSON 为准。

| 题号与变量 | 规则 | 链 1 | HTTP 本机 / 上游 | ms | 链 1 不匹配字段 |
|---|---|---|---:|---:|---|
${detail.join('\n')}

## 判据与复跑

- 预设 1，新编 15 题，非独立盲测或模型训练集去重。8 题无须澄清，3 题同字段冲突、4 题外部诉求（含 3 题未列词表的设施）。样本少，比较的是两套完整转译路径，不能外推通用模型准确率。
- 规则与链 1 共享默认值。规则匹配窗号、显式锁边、动作词、偏好词和外部词，取每字段首次出现的阿拉伯数字，小时乘六十；不同值触发提问，不理解现状语境或推断楼层窗号。金标和评分不参与转译。
- 九字段按整条全等计，集合按排序后比较。未说的字段沿用默认值；冲突项只接受原文的两个数值或动作之一，是否提问另计。无可用草案视为全错且未命中澄清。
- 澄清须有标记与单句中文问句。冲突需提及争议字段，外部须逐项摘录含指定词的原文片段，提问确认暂置或限定处理范围并同时涉及日照和楼面。机械判据不能代替语义复核。
- 在仓库根目录执行 \`node scripts/eval-ai-ablation.mjs\` 仅计算规则；\`--replay\` 离线重算两组成绩、探针、快照、绑定和本文；\`--live\` 才使用本机配置产生真实请求与费用，起始间隔至少 3.2 秒，写入独立忽略目录，不覆盖归档。
`;
}

async function live() {
  check(!process.env.NODE_TEST_CONTEXT);
  const { openObserver } = await import('./provider-observer.mjs');
  await mkdir('tmp', { recursive: true });
  const dir = await mkdtemp('tmp/ablation-');
  console.log('本轮目录', dir);
  const observer = await openObserver('ablation');
  const records = [];
  try {
    let next = 0;
    for (const { id, text } of cases) {
      while (performance.now() < next) await wait(Math.ceil(next - performance.now()));
      next = performance.now() + 3200;
      const record = await observer.post(id, route, { scene, text });
      records.push(record);
      // Preserve earlier attempts even if interrupted before final scoring.
      await writeFile(`${dir}/${id}.json`, JSON.stringify(record) + '\n', { flag: 'wx' });
      console.log(id, record.http, record.elapsedMs, 'ms');
    }
  } finally { await observer.close(); }
  const report = await evaluate(records);
  await writeFile(`${dir}/ablation.json`, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  await writeFile(`${dir}/ai-ablation.md`, markdown(report), { flag: 'wx' });
  console.log(report.metrics);
}

export async function replay(dir = 'docs/evidence/m3') {
  const archive = JSON.parse(await readFile(`${dir}/ablation.json`, 'utf8'));
  const report = await evaluate(archive.rows.map(row => row.record));
  check(same(report, archive));
  check(markdown(report) === (await readFile(`${dir}/ai-ablation.md`, 'utf8')).replaceAll('\r\n', '\n'));
  return report.metrics;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    if (!args.length) console.log('离线关键词规则', counts(cases.map(sample => score(sample, keywords(sample.text)))));
    else if (args.length === 1 && args[0] === '--live') await live();
    else if (args.length === 1 && args[0] === '--replay') console.log(await replay());
    else throw Error();
  } catch {
    console.error('消融评测未完成，请检查参数、回环配置或回放绑定。未自动重试。');
    process.exitCode = 1;
  }
}
