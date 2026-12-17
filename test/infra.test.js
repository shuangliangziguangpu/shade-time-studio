import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { loadEnv, studioServer } from '../server.js';
import { createAiClient } from '../server/ai-client.js';
import { preset } from '../src/engine/index.js';
import { example } from '../src/decision-state.js';

test('启动无需额外 Node 参数；原生 .env 读取可选，保留进程中已设置的值和空值', async t => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  assert.equal(pkg.scripts.start, 'node server.js');
  const root = mkdtempSync(join(tmpdir(), 'shadetime-env-'));
  t.after(() => {
    assert.equal(dirname(root), resolve(tmpdir()));
    rmSync(root, { recursive: true });
  });
  const file = join(root, '.env');
  const target = { PORT: '2100', EXISTING: '' };
  await loadEnv(file, target);
  assert.deepEqual(target, { PORT: '2100', EXISTING: '' });
  writeFileSync(file, '\uFEFFPORT=4096\r\nEXISTING=new\r\n# optional\r\nEXAMPLE="a=b # c"\r\nPLAIN=value # note\r\n');
  await loadEnv(file, target);
  assert.deepEqual(target, { PORT: '2100', EXISTING: '', EXAMPLE: 'a=b # c', PLAIN: 'value' });
  await assert.rejects(loadEnv(root, target));
});

test('默认模型、模板与 README 一致；上游失败只记录 HTTP 状态码，密钥和正文不得回显', async t => {
  const logs = [];
  for (const method of ['warn', 'error', 'log']) t.mock.method(console, method, (...args) => logs.push(args.join(' ')));
  for (const path of ['../.env.example', '../README.md']) {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.match(text, /SHADETIME_AI_MODEL=deepseek-flash/);
    assert.ok(!text.includes(['deepseek', 'v4', 'flash'].join('-')));
  }
  for (const status of [401, 404, 429, 503]) {
    const client = createAiClient({ apiKey: 'mock-only', fetchImpl: async (_, req) => {
      assert.equal(JSON.parse(req.body).model, 'deepseek-flash');
      return new Response('untrusted body: mock-only', { status, statusText: 'sensitive reason' });
    } });
    assert.equal(client.model, 'deepseek-flash');
    await assert.rejects(client.complete('private prompt', {}), { code: 'AI_UNAVAILABLE', status: 503, message: 'AI_UNAVAILABLE' });
  }
  const invalid = createAiClient({ apiKey: 'mock-only', fetchImpl: async () => ({ ok: false, status: '401 mock-only' }) });
  await assert.rejects(invalid.complete('test', {}), { code: 'AI_UNAVAILABLE' });
  assert.deepEqual(logs, [401, 404, 429, 503].map(n => '[ai] upstream HTTP ' + n));
});

test('回环 POST 限流在 AI 三链间共享，独立于求解与健康检查，到期恢复', async t => {
  let calls = 0, now = 0;
  const scene = preset(), { constraints } = example('A', scene);
  const client = { configured: true, model: 'local-mock', complete: async () => {
    calls++;
    return { constraints, needsClarification: false, questions: [], unmappedPhrases: [], fieldSpans: {} };
  } };
  const server = studioServer(client, () => now);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/api/';
  const post = (path, body) => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
  const parse = () => post('ai/parse-constraints', { scene, text: '北退' });
  for (let i = 0; i < 20; i++) assert.equal((await parse()).status, 200);
  now = 5000;
  for (const route of ['ai/parse-constraints', 'ai/explain-comparison', 'ai/negotiate-infeasible']) {
    const rejected = await post(route, { scene, text: '北退' });
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get('retry-after'), '55');
    assert.deepEqual(await rejected.json(), { error: 'RATE_LIMITED' });
  }
  assert.equal(calls, 20);
  assert.equal((await fetch(url + 'health')).status, 200);
  assert.equal((await post('solver/run', { scene, constraints })).status, 200);
  now = 60000;
  assert.equal((await parse()).status, 200);
  assert.equal(calls, 21);
});
