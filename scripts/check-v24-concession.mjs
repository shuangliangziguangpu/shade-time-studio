// One explicit paid run. The fixed expectations are never sent to the provider.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { example } from '../src/decision-state.js';
import { snapshotId } from '../src/engine/solver.js';
import { templateScene } from '../src/templates.js';
import { digest, openObserver, safeEvidence, verifyRecord } from './provider-observer.mjs';

export const samples = [
  ['C01', '住户的日照不能动，开发商说楼面可以商量。', 'RELAX_AREA'],
  ['C02', '开发商的楼面不能动，住户说日照可以商量。', 'RELAX_SUN'],
  ['C03', '住户的四小时不能动，楼面可以商量，窗边也要考虑。', 'RELAX_AREA', 'WINDOW_WIDTH'],
  ['C04', '住户坚持四小时，开发商坚持楼面底线，双方都不可让。', 'ASK'],
  ['C05', '我们允许增开侧退和东西错位，请把这些操作纳入试算。', 'EXPAND_ACTIONS'],
  ['C06', '直射下限不能降，较建前的净损失上限可以放宽。', 'RELAX_LOSS'],
  ['C07', '消防车道要另行核对。日照必须保住，楼面可以商量。', 'RELAX_AREA'],
  ['C08', '楼面这条线咱们得守住，日照倒是可以商量。', 'RELAX_SUN'],
].map(([id, text, concession, review = 'NONE']) => ({ id, text, concession, review }));

export async function requestFor({ id, text }) {
  const scene = templateScene('T1');
  const { constraints } = example('T1', scene);
  constraints.minArea = 760;
  if (id === 'C06') Object.assign(constraints, { minDirectMinutes: 180, maxLossMinutes: 250 });
  return { scene, constraints, parentSnapshotId: await snapshotId(scene, constraints), sceneVersion: 0, text };
}

export function matches(sample, record) {
  const decision = record.response.decision;
  return record.http === 200 && decision?.concession === sample.concession && decision.review === sample.review;
}

export async function observeCases(observer, save) {
  for (const sample of samples) {
    const body = await requestFor(sample);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const bound = await observer.post(`${sample.id}-${attempt}`, 'ai/choose-concession', body);
      await save(sample, body, bound);
      if (bound.http !== 502 || bound.receipt?.http !== 200 || bound.response.error !== 'AI_PROTOCOL_REJECTED') break;
    }
  }
}

async function live() {
  await mkdir('tmp', { recursive: true });
  const dir = await mkdtemp('tmp/v24-concession-');
  console.log('本轮目录', dir);
  const observer = await openObserver('concession');
  const model = 'deepseek-flash', records = [], receipts = [];
  const save = (name, data) => writeFile(`${dir}/${name}.json`, JSON.stringify(safeEvidence(data), null, 2) + '\n');
  try {
    await observeCases(observer, async (sample, body, bound) => {
      const { scene, ...request } = body;
      const { receipt, ...local } = bound;
      receipts.push(receipt);
      records.push({ ...local, request: { templateId: 'T1', ...request } });
      // Persist both sides before retrying. Rejected upstream text is never retained.
      await save('receipts', { model, receipts });
      await save('concession-live', { model, samplesDigest: digest(samples), records });
      const verified = verifyRecord(bound, body);
      console.log(local.id, 'local', local.http, 'upstream', receipt?.http ?? '-', local.elapsedMs, 'ms',
        receipt?.tokens ?? '-', 'tokens', 'binding', verified, 'matches', matches(sample, bound));
      if (!verified) process.exitCode = 1;
    });
  } finally { await observer.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.env.NODE_TEST_CONTEXT || process.argv.length !== 3 || process.argv[2] !== '--live') {
    console.error('仅手动联网观测，需明确授权并指定 --live。');
    process.exitCode = 2;
  } else {
    try { await live(); }
    catch {
      console.error('观测中止。已完成的记录保留在本轮临时目录，不自动重启。');
      process.exitCode = 1;
    }
  }
}
