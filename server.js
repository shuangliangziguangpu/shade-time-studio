import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { createAiClient } from './server/ai-client.js';
import { createAiService } from './server/ai-service.js';
import { AiError } from './server/ai-protocol.js';

const paths = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/brand.svg', 'brand.svg'],
  ['/lib/three.js', 'node_modules/three/build/three.module.js'],
  ['/lib/OrbitControls.js', 'node_modules/three/examples/jsm/controls/OrbitControls.js'],
  ['/lib/suncalc.js', 'node_modules/suncalc/suncalc.js'],
]);
const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml' };
const routes = new Map([
  ['/api/health', 'health'], ['/api/solver/run', 'run'],
  ['/api/ai/parse-constraints', 'parse'], ['/api/ai/explain-comparison', 'explain'],
  ['/api/ai/negotiate-infeasible', 'negotiate'], ['/api/ai/prepare-intent', 'prepare'],
  ['/api/ai/choose-concession', 'concession'], ['/api/solver/concession', 'manualConcession'],
  ['/api/guardrail/probe', 'probe'],
]);

export async function loadEnv(file = new URL('./.env', import.meta.url), env = process.env) {
  try {
    const values = parseEnv((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(env, key)) env[key] = value;
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error('无法读取本地环境配置');
  }
}

// This server binds only to loopback. Share a bounded rolling minute across
// all AI routes and host aliases, with a separate budget for local solves.
function minuteLimit(limit, now) {
  const hits = [];
  return () => {
    const time = now();
    while (hits.length && time - hits[0] >= 60000) hits.shift();
    if (hits.length === limit) return Math.ceil((hits[0] + 60000 - time) / 1000);
    hits.push(time);
    return 0;
  };
}

async function jsonBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new AiError('JSON_REQUIRED', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 65536) {
      req.resume();
      throw new AiError('BODY_TOO_LARGE', 413);
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function api(req, res, path, service, limits) {
  function send(status, data) {
    if (!res.destroyed) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(JSON.stringify(data));
  }
  const method = routes.get(path);
  if (!method) return send(404, { error: 'NOT_FOUND' });
  if (req.method !== (method === 'health' ? 'GET' : 'POST')) return send(405, { error: 'METHOD_NOT_ALLOWED' });
  const { host, origin } = req.headers;
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) || (origin && origin !== `http://${host}`))
    return send(403, { error: 'LOCAL_ONLY' });
  if (method !== 'health') {
    const wait = method === 'run' || method === 'probe' || method === 'manualConcession' ? limits.solver() : limits.ai();
    if (wait) {
      req.resume();
      res.setHeader('Retry-After', wait);
      return send(429, { error: 'RATE_LIMITED' });
    }
  }
  const cancel = new AbortController();
  res.on('close', () => cancel.abort());
  try {
    const body = method === 'health' ? null : await jsonBody(req);
    send(200, await service[method](body, cancel.signal));
  } catch (e) {
    if (e instanceof AiError) return send(e.status, { error: e.code, detail: e.detail });
    if (e instanceof SyntaxError || e instanceof RangeError) return send(400, { error: 'INVALID_INPUT' });
    send(500, { error: 'INTERNAL_ERROR' });
  }
}

async function serveFile(req, res, path) {
  const file =
    paths.get(path) ?? (/^\/src\/(?:[\w-]+\/)*[\w-]+\.(js|css)$/.test(path) ? path.slice(1) : null);
  if (!['HEAD', 'GET'].includes(req.method)) return res.writeHead(405).end();
  try {
    if (!file) return res.writeHead(404).end();
    const bytes = await readFile(new URL(file, import.meta.url));
    res
      .writeHead(200, {
        'Content-Type': `${types[extname(file)]}; charset=utf-8`,
        'Cache-Control': file.startsWith('node_modules/') ? 'private, max-age=3600' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(bytes);
  } catch {
    res.writeHead(404).end();
  }
}

export function studioServer(client = createAiClient(), now = Date.now) {
  const service = createAiService(client);
  const limits = { ai: minuteLimit(20, now), solver: minuteLimit(120, now) };
  return createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path.startsWith('/api/')) return api(req, res, path, service, limits);
    return serveFile(req, res, path);
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await loadEnv();
  const port = Number(process.env.PORT || 43151);
  const client = createAiClient({ apiKey: process.env.SHADETIME_AI_API_KEY, baseUrl: process.env.SHADETIME_AI_BASE_URL,
    model: process.env.SHADETIME_AI_MODEL });
  studioServer(client).listen(port, '127.0.0.1', () => console.log(`荫时 · ShadeTime Studio  http://127.0.0.1:${port}/`));
}
