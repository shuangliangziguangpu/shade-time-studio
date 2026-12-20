// Local, read-only scan. Working files are opt-in. Never print matches or fetch missing objects.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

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
  absolutePath: /\b[a-z]:[\\/]+[\w.-]+[\\/]+|file:\/\/\/|\/(?:Users|home)\/[\w.-]+\/|(?<![\w./])\/(?:root|tmp|mnt|opt|Volumes|private|var|etc|usr)\/[\w.-]+|\\\\[\w.-]+\\+[\w.-]+/gi,
};
const evidencePaths = {
  m2Evidence: /^docs\/(?:evidence|reports)\/m2/i,
  m3Evidence: /^docs\/(?:evidence|reports)\/m3/i,
  v23Evidence: /^docs\/(?:evidence|reports)\/v23\//i,
  v24Evidence: /^docs\/(?:evidence|reports)\/v24\//i,
};

function scope(compare) {
  return { commits: 0, tags: 0, trees: 0, blobs: 0, templates: 0, nonemptyKeyTemplates: 0, envFiles: 0, tmpFiles: 0,
    keyPattern: 0, literal: 0, credential: 0, testLiterals: 0, userPath: 0, userPathObjects: 0,
    gzipPayloads: 0, exactKeyObjects: compare ? 0 : null };
}

const evidenceScope = compare => ({ ...scope(compare), authHeader: 0, absolutePath: 0 });

function checkNames(scope, names) {
  for (const name of names ?? []) {
    if (/(^|\/)\.env\.example$/i.test(name)) scope.templates++;
    else if (/\.env(?:\.|\/|$)/i.test(name)) scope.envFiles++;
    if (/(^|\/)\.?tmp\//i.test(name)) scope.tmpFiles++;
  }
}

function inspect(type, data, names, scopes, currentKey, archives = [], zipRootLength = 0) {
  const count = (key, n = 1) => scopes.forEach(s => { s[key] += n; });
  count(type + 's');
  const fixture = names.length && names.every(n => /^tests?\//i.test(n.slice(zipRootLength)));
  const texts = [data.toString(data[0] === 0xff && data[1] === 0xfe ? 'utf16le' : 'utf8')];
  if (names.some(n => /(^|\/)\.env\.example$/i.test(n)) &&
      /^\s*SHADETIME_AI_API_KEY\s*=[ \t]*[^\s#]/mi.test(texts[0])) count('nonemptyKeyTemplates');
  if (data[0] === 0x1f && data[1] === 0x8b) {
    count('gzipPayloads');
    texts.push(zlib.gunzipSync(data, { maxOutputLength: 256 * 1024 * 1024 }).toString('utf8'));
  }
  if (currentKey && texts.some(text => text.includes(currentKey))) count('exactKeyObjects');
  let hasUserPath = false;
  for (const text of texts) {
    for (const evidence of archives) {
      for (const [key, pattern] of Object.entries(archiveRules)) {
        evidence[key] += Array.from(text.matchAll(pattern)).length;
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

// Read ordinary stored/deflated single-disk ZIPs in memory, never extract.
// Reject unsupported layouts, truncated entries and mismatched local names.
function readZip(file, visit) {
  const limit = 256 * 1024 * 1024;
  if (statSync(file).size > limit) throw Error();
  const data = readFileSync(file);
  const u16 = i => data.readUInt16LE(i), u32 = i => data.readUInt32LE(i);
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 + u16(end + 20) !== data.length || u32(end + 4) ||
      u16(end + 8) !== u16(end + 10)) throw Error();
  let pos = u32(end + 16), total = 0;
  if (pos + u32(end + 12) !== end) throw Error();
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(pos) !== 0x02014b50 || (u16(pos + 8) & 1) || u16(pos + 34)) throw Error();
    const method = u16(pos + 10), compressed = u32(pos + 20), size = u32(pos + 24);
    const name = data.subarray(pos + 46, pos + 46 + u16(pos + 28));
    const local = u32(pos + 42), crc = u32(pos + 16);
    if (u32(local) !== 0x04034b50 || u16(local + 6) !== u16(pos + 8) ||
        u16(local + 8) !== method || ![0, 8].includes(method) ||
        !name.equals(data.subarray(local + 30, local + 30 + u16(local + 26)))) throw Error();
    const start = local + 30 + name.length + u16(local + 28);
    total += size;
    if (total > limit || start + compressed > u32(end + 16)) throw Error();
    visit(name.toString('utf8'), () => {
      const bytes = data.subarray(start, start + compressed);
      const content = method === 0 ? bytes : zlib.inflateRawSync(bytes, { maxOutputLength: size || 1 });
      if (content.length !== size || (zlib.crc32 && zlib.crc32(content) !== crc)) throw Error();
      return content;
    });
    pos += 46 + name.length + u16(pos + 30) + u16(pos + 32);
  }
  if (pos !== end) throw Error();
}

export function auditFiles({ workdir, zip }, currentKey) {
  const report = {}, archives = new Set(zip ? [resolve(zip)] : []);
  const normalize = raw => raw.replaceAll('\\', '/').replace(/ +(?=\/|$)/g, '');
  function visit(target, name, read, zipRootLength = 0) {
    if (!name || /[\0\uFFFD]|(^|\/)\.\.(\/|$)/.test(name)) throw Error();
    const before = target.envFiles + target.tmpFiles;
    checkNames(target, [name]);
    // Count private paths without opening their contents.
    if (target.envFiles + target.tmpFiles !== before || name.endsWith('/')) return;
    const evidence = Object.values(evidencePaths).some(pattern =>
      pattern.test(name) || (zipRootLength && pattern.test(name.slice(zipRootLength))));
    inspect('blob', read(), [name], [target], currentKey, evidence ? [target] : [], zipRootLength);
  }
  function walk(dir, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const path = join(dir, entry.name), name = prefix + entry.name;
      if (entry.isDirectory()) {
        checkNames(report.workdir, [name + '/']);
        if (!/^(?:\.?tmp|\.env(?:\..*)?)$/i.test(entry.name)) walk(path, name + '/');
      } else if (!entry.isFile()) throw Error();
      else if (/\.zip$/i.test(name) && !/\.env\./i.test(name)) archives.add(resolve(path));
      else visit(report.workdir, normalize(name), () => readFileSync(path));
    }
  }
  if (workdir) {
    report.workdir = evidenceScope(currentKey);
    walk(workdir);
  }
  if (archives.size) {
    report.zip = evidenceScope(currentKey);
    for (const path of archives) {
      // Decide per archive, including directory entries. Keep the full path for
      // private-file checks; evidence and fixture rules also see the inner path.
      const entries = [];
      readZip(path, (name, read) => entries.push([normalize(name), read]));
      const root = entries[0]?.[0].match(/^[^/]+\//)?.[0];
      const shared = root && !/^(?:\.env|\.?tmp\/|\.\/|[a-z]:\/)/i.test(root) &&
        entries.every(([name]) => name.startsWith(root));
      for (const [name, read] of entries) {
        const directTest = /^tests?\/[^/]+$/i.test(name);
        visit(report.zip, name, read, shared && !directTest ? root.length : 0);
      }
    }
  }
  return report;
}

function scan() {
  const { values, positionals } = parseArgs({ options: {
    'verify-current-key': { type: 'boolean' }, workdir: { type: 'boolean' }, zip: { type: 'string' },
  }, allowPositionals: true });
  if (values.zip === '' || (positionals.length && (!values.workdir || positionals.length !== 1 || values.zip))) throw Error();
  const compare = values['verify-current-key'];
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

  const report = { history: scope(compare), head: scope(compare), index: scope(compare), otherLocal: scope(compare) };
  for (const key of Object.keys(evidencePaths)) report[key] = evidenceScope(compare);
  for (const [id, { type, data }] of objects) {
    const names = [...new Set([...(paths.get(id) ?? []), ...(staged.get(id) ?? [])])];
    const scopes = [], evidence = [];
    function include(scope, names) {
      scopes.push(scope);
      checkNames(scope, names);
    }
    if (reachable.has(id)) include(report.history, paths.get(id));
    if (head.has(id)) include(report.head, head.get(id));
    if (staged.has(id)) include(report.index, staged.get(id));
    if (!scopes.length) include(report.otherLocal, paths.get(id));
    for (const [key, pattern] of Object.entries(evidencePaths)) {
      const archived = names.filter(name => pattern.test(name));
      if (archived.length) {
        include(report[key], archived);
        evidence.push(report[key]);
      }
    }
    inspect(type, data, names, scopes, currentKey, evidence);
  }
  Object.assign(report, auditFiles({ workdir: values.workdir && process.cwd(), zip: values.zip ?? positionals[0] }, currentKey));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = auditExitCode(report);
}

export function auditExitCode(report) {
  // Legacy user-directory remnants are reported, never silently declared absent.
  const blocked = Object.entries(report).some(([key, s]) => s.keyPattern || s.literal || s.credential || s.exactKeyObjects ||
    s.envFiles || s.tmpFiles || s.nonemptyKeyTemplates || s.authHeader || s.absolutePath ||
    (s.userPath && key !== 'history' && key !== 'otherLocal'));
  return blocked ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { scan(); } catch {
    console.error('Audit incomplete. No private data printed.');
    process.exitCode = 2;
  }
}
