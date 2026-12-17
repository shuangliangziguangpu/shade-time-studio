// Local, read-only scan. Never read working files, print matches, or fetch missing objects.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const gitEnv = { ...process.env };
for (const name of Object.keys(gitEnv)) if (/^SHADETIME_AI_/i.test(name)) delete gitEnv[name];
const git = (...args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', ...args], {
  env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024,
});
const lines = (...args) => git(...args).toString().split('\n').filter(Boolean);
// Only the reviewed fixture strings in tests are exempt, never arbitrary
// values containing words such as “mock”. Store digest prefixes, not literals.
const fixtureDigests = new Set(['41d13d4f2167cbf2', '18dadb03c67fbca5', 'bc97f50395bb2224',
  '2465745f558ac766', '64af848afc4e5071', '4e43957abd8862fd', '2886b276e1c212fc']);
const rules = {
  keyPattern: /\b(?:sk-(?:proj-|svcacct-)?[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{22,}|AKIA[A-Z0-9]{16}|AIza[\w-]{35}|xox[baprs]-[\w-]{12,})\b|-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g,
  literal: /\b(?:[\w-]*api[_-]?key|access[_-]?token|auth[_-]?token|password|secret|token)["']?\s*[:=]\s*["'`]([\w./+=-]{6,})["'`]/gi,
  credential: /\b(?:Bearer|authorization["'`]?\s*[:=]\s*["'`]?Basic)\s+[\w+/.=-]{12,}|\bhttps?:\/\/[^\s/:@]+:[^\s/@]+@|^\s*[A-Z0-9_]*(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|PASSWORD|SECRET)\s*=\s*[\w./+=-]{6,}/gmi,
  userPath: /(?:[a-z]:[\\/]+(?:Users|Documents and Settings|AgentData)[\\/]+|\/(?:Users|home)\/)(?!\.{2})[\p{L}\d_.-]+[\\/]+/giu,
};
const archiveRules = {
  authHeader: /\bauthorization\b/gi,
  absolutePath: /\b[a-z]:[\\/]+[\w.-]+[\\/]+|file:\/\/\/|\/(?:Users|home)\/[\w.-]+\//gi,
};

function scan() {
  const compare = process.argv.includes('--verify-current-key');
  // Optional exact match when the caller already supplied a server environment.
  // Do not load any environment file or accept the value on the command line.
  const currentKey = compare ? process.env.SHADETIME_AI_API_KEY?.trim() : null;
  if (compare && !currentKey) throw Error();
  const reachable = new Set(lines('rev-list', '--all', '--objects', '--no-object-names', 'HEAD'));
  const index = git('ls-files', '--stage', '-z').toString().split('\0').filter(Boolean);
  const objects = new Map();
  // Length-delimited binary reads also cover dangling local objects. Missing or
  // truncated content must fail the audit rather than silently reduce its scope.
  const batch = git('cat-file', '--batch-all-objects', '--batch');
  for (let i = 0; i < batch.length;) {
    const line = batch.indexOf(10, i);
    const [id, type, size] = batch.toString('ascii', i, line).split(' ');
    const end = line + 1 + Number(size);
    if (line < 0 || batch[end] !== 10) throw Error();
    objects.set(id, { type, data: batch.subarray(line + 1, end) });
    i = end + 1;
  }
  if (git('rev-parse', '--is-shallow-repository').toString().trim() !== 'false' ||
      [...reachable].some(id => !objects.has(id))) throw Error();

  const archive = /^docs\/(?:evidence|reports)\/m2/i;
  const paths = new Map(), staged = new Map(), head = new Map();
  function remember(map, id, name) {
    if (!map.has(id)) map.set(id, new Set());
    map.get(id).add(name);
  }
  for (const record of index) {
    const [, id, name] = /^\d+ (\w+) \d\t([\s\S]+)$/.exec(record);
    if (!objects.has(id)) throw Error();
    remember(staged, id, name);
  }
  for (const record of git('ls-tree', '-rz', 'HEAD').toString().split('\0').filter(Boolean)) {
    const [, id, name] = /^\d+ blob (\w+)\t([\s\S]+)$/.exec(record);
    remember(head, id, name);
  }
  // rev-list reports only one name per blob. Traverse each tree under its
  // actual prefix so renames into a forbidden directory cannot be missed.
  const visited = new Set();
  function walk(id, prefix = '') {
    if (visited.has(id + prefix)) return;
    visited.add(id + prefix);
    const { data } = objects.get(id);
    for (let i = 0; i < data.length;) {
      const zero = data.indexOf(0, i);
      if (zero < 0) throw Error();
      const name = prefix + data.toString('utf8', data.indexOf(32, i) + 1, zero);
      i = zero + 1 + id.length / 2;
      const child = data.toString('hex', zero + 1, i);
      if (objects.get(child)?.type === 'tree') walk(child, name + '/');
      else remember(paths, child, name);
    }
  }
  for (const { type, data } of objects.values()) {
    if (type === 'commit') walk(data.toString('ascii', 5, data.indexOf(10)));
  }

  function scope() {
    return { commits: 0, tags: 0, trees: 0, blobs: 0, templates: 0, nonemptyKeyTemplates: 0, envFiles: 0, tmpFiles: 0,
      keyPattern: 0, literal: 0, credential: 0, testLiterals: 0, userPath: 0, userPathObjects: 0,
      gzipPayloads: 0, exactKeyObjects: compare ? 0 : null };
  }
  const report = { history: scope(), head: scope(), index: scope(), otherLocal: scope(),
    m2Evidence: { ...scope(), authHeader: 0, absolutePath: 0 } };
  function checkNames(scope, names) {
    for (const name of names ?? []) {
      if (/(^|\/)\.env\.example$/i.test(name)) scope.templates++;
      else if (/(^|\/)\.env(?:\.|$)/i.test(name)) scope.envFiles++;
      if (/(^|\/)tmp\//i.test(name)) scope.tmpFiles++;
    }
  }
  for (const [id, { type, data }] of objects) {
    const names = [...new Set([...(paths.get(id) ?? []), ...(staged.get(id) ?? [])])];
    const evidenceNames = names.filter(name => archive.test(name));
    const scopes = [];
    function include(scope, names) {
      scopes.push(scope);
      checkNames(scope, names);
    }
    if (reachable.has(id)) include(report.history, paths.get(id));
    if (head.has(id)) include(report.head, head.get(id));
    if (staged.has(id)) include(report.index, staged.get(id));
    if (!scopes.length) include(report.otherLocal, paths.get(id));
    if (evidenceNames.length) include(report.m2Evidence, evidenceNames);
    const count = (key, n = 1) => scopes.forEach(s => { s[key] += n; });
    count(type + 's');
    const fixture = names.length && names.every(n => /^tests?\//i.test(n));
    const texts = [data.toString(data[0] === 0xff && data[1] === 0xfe ? 'utf16le' : 'utf8')];
    if (names.some(n => /(^|\/)\.env\.example$/i.test(n)) &&
        /^\s*SHADETIME_AI_API_KEY\s*=[ \t]*[^\s#]/mi.test(texts[0])) count('nonemptyKeyTemplates');
    if (data[0] === 0x1f && data[1] === 0x8b) {
      count('gzipPayloads');
      texts.push(gunzipSync(data, { maxOutputLength: 256 * 1024 * 1024 }).toString('utf8'));
    }
    if (compare && texts.some(text => text.includes(currentKey))) count('exactKeyObjects');
    let hasUserPath = false;
    for (const text of texts) {
      if (evidenceNames.length) {
        for (const [key, pattern] of Object.entries(archiveRules)) {
          report.m2Evidence[key] += Array.from(text.matchAll(pattern)).length;
        }
      }
      for (const [key, pattern] of Object.entries(rules)) {
        for (const match of text.matchAll(pattern)) {
          if (key === 'userPath') hasUserPath = true;
          if (key === 'literal' && fixture && fixtureDigests.has(
            createHash('sha256').update(match[1]).digest('hex').slice(0, 16))) count('testLiterals');
          else count(key);
        }
      }
    }
    if (hasUserPath) count('userPathObjects');
  }
  // Legacy user-directory remnants are reported, never silently declared absent.
  const blocked = Object.values(report).some(s => s.keyPattern || s.literal || s.credential || s.exactKeyObjects || s.envFiles ||
    s.tmpFiles || s.nonemptyKeyTemplates || s.authHeader || s.absolutePath) || report.head.userPath || report.index.userPath || report.m2Evidence.userPath;
  console.log(JSON.stringify(report, null, 2));
  if (blocked) process.exitCode = 1;
}

try { scan(); } catch {
  console.error('History audit incomplete. No private data printed.');
  process.exitCode = 2;
}
