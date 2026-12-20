// Manual only. Observe the real client's response, never its request headers.
// The browser screenshots use a separate, uninstrumented `node server.js`.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { loadEnv, studioServer } from '../server.js';
import { createAiClient } from '../server/ai-client.js';
import { validateDraft, comparisonFacts, negotiationFacts } from '../server/ai-protocol.js';
import { preset } from '../src/engine/index.js';

const model = 'deepseek-flash';
const parse = 'ai/parse-constraints', explain = 'ai/explain-comparison';
const negotiate = 'ai/negotiate-infeasible', run = 'solver/run';
const prepare = 'ai/prepare-intent', concession = 'ai/choose-concession';
const utc = () => new Date().toISOString();
const sha = value => createHash('sha256').update(value).digest('hex');
export const digest = value => sha(JSON.stringify(value, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v));

export function safeEvidence(value) {
  const text = JSON.stringify(value);
  if (/authorization|bearer\s|api[_-]?key|sk-[\w-]{12,}|[a-z]:[\\/]|file:|https?:|\/(?:users|home)\/|[\w.-]+@[\w.-]+/i.test(text))
    throw Error('UNSAFE_EVIDENCE');
  return value;
}

// Only a projection of a solver response is archived. Wall time is recorded
// separately and is never part of the deterministic replay comparison.
export function projectReport(report, constraints) {
  const { status, snapshotId, sceneVersion, stats: { elapsedMs, ...stats } } = report;
  const facts = report.infeasibleBoundary ? negotiationFacts(report.infeasibleBoundary, constraints)
    : comparisonFacts(report.candidates[0], constraints);
  return { status, snapshotId, sceneVersion, stats, facts };
}

export function verifyRecord(record, body) {
  const { bindingHash, ...bound } = record;
  if (bindingHash !== digest(bound) || record.requestDigest !== digest(body)) return false;
  const { receipt, id, route, http, response } = record;
  if (receipt && receipt.id !== id) return false;
  if (route === run || (http === 409 && (route !== concession || response?.error === 'SNAPSHOT_MISMATCH')))
    return receipt === null;
  if (http !== 200) return true;
  const { snapshotId, sceneVersion, summary, ...projection } = response;
  const modelOutput = route === concession ? response.decision : route === prepare ? response.draft : projection;
  return modelOutput != null && receipt?.http === 200 && receipt.model === model && receipt.finish === 'stop' &&
    receipt.projectionDigest === digest(modelOutput);
}

// The upstream projection is derived from the provider response itself, before
// service-generated IDs and numeric summaries are added. Rejected prose is not saved.
async function observe(receipt, response, { route, body }) {
  receipt.http = response.status;
  if (!response.ok) return;
  const data = await response.clone().json();
  const first = data?.choices?.[0], content = first?.message?.content;
  if (typeof data?.id === 'string' && data.id) receipt.idDigest = sha(data.id);
  if (data?.model === model) receipt.model = model;
  if (['stop', 'length', 'content_filter'].includes(first?.finish_reason)) receipt.finish = first.finish_reason;
  if (Number.isSafeInteger(data?.usage?.total_tokens)) receipt.tokens = data.usage.total_tokens;
  if (typeof content !== 'string') return;
  receipt.contentDigest = sha(content);
  const reply = JSON.parse(content);
  receipt.projectionDigest = digest(route === parse ? validateDraft(reply, body.scene, body.text) : reply);
}

export async function openObserver(purpose) {
  const flag = { business: '--business', ablation: '--live', prepare: '--live', concession: '--live' }[purpose];
  if (process.env.NODE_TEST_CONTEXT || !flag || !process.argv.includes(flag)) throw Error('MANUAL_ONLY');
  const env = {};
  await loadEnv(undefined, env);
  const apiKey = env.SHADETIME_AI_API_KEY?.trim();
  const baseUrl = env.SHADETIME_AI_BASE_URL ?? 'https://api.deepseek.com';
  if (!apiKey || !/^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/.test(baseUrl) ||
      (env.SHADETIME_AI_MODEL ?? model) !== model) throw Error('CONFIG_MISMATCH');
  let active;
  const client = createAiClient({ apiKey, baseUrl, model, async fetchImpl(url, options) {
    const job = active;
    if (!job || job.receipt) throw Error('UNBOUND_CALL');
    const receipt = job.receipt = { id: job.id, startedAtUtc: utc(), http: null };
    try {
      const response = await fetch(url, options);
      try { await observe(receipt, response, job); } catch { receipt.projectionDigest = null; }
      return response;
    } finally { receipt.endedAtUtc = utc(); }
  } });
  const server = studioServer(client).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}/api/`;
  const close = () => new Promise(resolve => server.close(resolve));
  try {
    const health = await (await fetch(origin + 'health', { redirect: 'error' })).json();
    if (!health.aiConfigured || health.modelConfigured !== model) throw Error('NOT_READY');
  } catch (error) { await close(); throw error; }

  async function post(id, route, body) {
    const permitted = purpose === 'concession' ? [concession] : purpose === 'prepare' ? [prepare] : [parse, explain, negotiate, run];
    if (active || !permitted.includes(route))
      throw Error('INVALID_OBSERVATION');
    const startedAtUtc = utc(), start = performance.now();
    const job = active = { id, route, body, receipt: null };
    let http = null, response;
    try {
      const local = await fetch(origin + route, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      http = local.status;
      response = await local.json();
      if (route === run && http === 200) response = projectReport(response, body.constraints);
      safeEvidence(response);
      if (JSON.stringify(response).includes(apiKey)) throw Error('UNSAFE_EVIDENCE');
    } catch { response = { error: 'OBSERVATION_FAILED' }; }
    finally { active = null; }
    const bound = safeEvidence({ id, route, startedAtUtc, endedAtUtc: utc(), elapsedMs: Math.round(performance.now() - start),
      http, requestDigest: digest(body), response, receipt: job.receipt });
    return { ...bound, bindingHash: digest(bound) };
  }
  return { post, close };
}

export const coreText = '住户代表说，所有窗户每天得晒够四个小时。投资方说，楼面底线是680平方米，能多留就多留。设计师说，以方案A为起点，南边不能动，只允许北退，不许减层。';
export const externalText = '校方说，楼面要留足695平方米。居民说，每扇窗至少三个半小时。建筑师说，只准北退，南边不能动。物业另提两件事：留出校车掉头区、避开纪念石碑。';

async function business() {
  const scene = preset(), records = [], receipts = [], confirmations = [];
  await mkdir('tmp', { recursive: true });
  const dir = await mkdtemp('tmp/m3-business-');
  console.log(dir);
  const observer = await openObserver('business');
  const io = createInterface({ input: process.stdin, output: process.stdout });
  async function persist() {
    const save = (name, value) => writeFile(`${dir}/${name}.json`, JSON.stringify(safeEvidence(value), null, 2) + '\n');
    await save('receipts', { model, receipts });
    await save('business', { model, scenePreset: 1, confirmations, records });
  }
  async function check(step, route, request, expected = 200) {
    const body = { scene, ...request };
    // Fixed policy, no retry for a semantic miss, wrong candidate, or a 429.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const record = await observer.post(`${step}-${attempt}`, route, body);
      const { receipt, ...local } = record;
      records.push({ ...local, request });
      if (receipt) receipts.push(receipt);
      await persist();
      console.log(local.id, local.http, local.elapsedMs, receipt?.http ?? '-', receipt?.tokens ?? '-');
      if (!verifyRecord(record, body)) throw Error('BINDING_FAILED');
      if (local.http === expected) return local.response;
      if (local.http !== 502) break;
    }
    throw Error('CHECK_FAILED');
  }
  try {
    const draft = await check('draft', parse, { text: coreText });
    if (draft.needsClarification) throw Error('UNCLEAR_DRAFT');
    const { constraints, snapshotId } = draft;
    console.log('请核对草案：', JSON.stringify(constraints));
    const answer = await io.question(`确认原样求解请输入快照 ${snapshotId}：`);
    if (answer.trim() !== snapshotId) throw Error('NOT_CONFIRMED');
    confirmations.push({ draftId: records.at(-1).id, snapshotId, confirmedAtUtc: utc(), method: 'explicit-snapshot-entry' });
    const report = await check('feasible', run, { constraints });
    if (report.status !== 'FEASIBLE' || report.snapshotId !== snapshotId) throw Error('WRONG_SNAPSHOT');
    const selectedCandidateId = report.facts.selected.candidateId;
    await check('comparison', explain, { constraints, snapshotId, selectedCandidateId });
    await check('mismatch', explain, { constraints, snapshotId, selectedCandidateId: 'CAND_99' }, 409);
    await check('external', parse, { text: externalText });
    const conflict = { ...constraints, minArea: 760 };
    const boundary = await check('infeasible', run, { constraints: conflict });
    if (boundary.status !== 'INFEASIBLE') throw Error('EXPECTED_CONFLICT');
    await check('negotiation', negotiate, { constraints: conflict, snapshotId: boundary.snapshotId });
  } finally {
    io.close();
    await observer.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.env.NODE_TEST_CONTEXT || process.argv.length !== 3 || process.argv[2] !== '--business') {
    console.error('仅手动联网核验：node scripts/provider-observer.mjs --business');
    process.exitCode = 2;
  } else {
    try { await business(); } catch {
      console.error('取证中止，已记录的请求保留在本轮临时目录。');
      process.exitCode = 1;
    }
  }
}
