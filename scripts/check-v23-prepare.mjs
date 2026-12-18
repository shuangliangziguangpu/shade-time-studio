// One manual batch per invocation. Never overwrite an earlier observation or the archive.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { templateScene } from '../src/templates.js';
import { openObserver, safeEvidence, verifyRecord } from './provider-observer.mjs';

export const samples = [
  ['P01', '3', '哈尔滨冬至日，建一栋4层22×11米社区楼，北侧邻楼5层间距15米。'],
  ['P02', '3', '在大连大寒建一栋3层20×10米楼，北侧邻楼4层间距12米，还要保留露天棋桌并避开古树。'],
  ['P03', '1', '帮我给当前拟建楼加建一层看看影响。'],
  ['P04', '2', '住户说先保护 N1 首层窗位。'],
  ['P05', '1', '切换老旧小区加建看看效果。'],
  ['P06', '1', '当前楼体禁止加层，帮我减一层。'],
];

const model = 'deepseek-flash';
const route = 'ai/prepare-intent';

async function live() {
  const observer = await openObserver('prepare');
  try {
    await mkdir('tmp', { recursive: true });
    const dir = await mkdtemp('tmp/v23-prepare-');
    console.log('本轮目录', dir);
    const records = [], receipts = [];
    const save = (name, value) => writeFile(`${dir}/${name}.json`, JSON.stringify(safeEvidence(value), null, 2) + '\n');
    for (const [id, templateId, text] of samples) {
      const body = { scene: templateScene(templateId), sceneVersion: 0, text };
      for (let attempt = 1; attempt <= 2; attempt++) {
        const record = await observer.post(`${id}-${attempt}`, route, body);
        const { receipt, ...local } = record;
        records.push({ ...local, request: { templateId, sceneVersion: body.sceneVersion, text } });
        receipts.push(receipt);
        // Flush both sides before deciding about a retry, including rejected responses.
        await save('receipts', { model, receipts });
        await save('prepare-live', { model, records });
        console.log(local.id, 'local', local.http, local.elapsedMs, 'ms, upstream', receipt?.http ?? '-', receipt?.tokens ?? '-', 'tokens');
        if (!verifyRecord(record, body) || (local.http !== 200 && (local.http !== 502 || attempt === 2))) process.exitCode = 1;
        if (local.http !== 502) break;
      }
    }
  } finally { await observer.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.env.NODE_TEST_CONTEXT || process.argv.length !== 3 || process.argv[2] !== '--live') {
    console.error('仅手动联网观测：node scripts/check-v23-prepare.mjs --live');
    process.exitCode = 2;
  } else {
    try { await live(); } catch {
      console.error('观测中止，请检查配置和本轮临时目录；未自动重启批次。');
      process.exitCode = 1;
    }
  }
}
