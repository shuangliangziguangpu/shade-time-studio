import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { auditExitCode, auditFiles } from '../scripts/audit-history.js';

// Minimal single-disk ZIP fixtures. No checkout, external archiver or extraction.
function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text, stored] of entries) {
    const path = Buffer.from(name), raw = Buffer.from(text), data = stored ? raw : deflateRawSync(raw);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(stored ? 0 : 8, 8);
    // The gzip trailer supplies CRC32 even on early Node 22 builds.
    gzipSync(raw).subarray(-8, -4).copy(header, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(path.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    header.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    local.push(header, path, data);
    central.push(record, path);
    offset += header.length + path.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'shadetime-audit-'));
  t.after(() => {
    assert.equal(dirname(root), resolve(tmpdir()));
    rmSync(root, { recursive: true });
  });
  return root;
}

test('工作目录独立于 Git 忽略规则，识别嵌套 .env 与 tmp，汇总不输出内容', t => {
  const workdir = temp(t);
  writeFileSync(join(workdir, '.gitignore'), '.env\ntmp/\n');
  writeFileSync(join(workdir, '.env.example'), 'SHADETIME_AI_API_KEY=\n');
  assert.equal(auditFiles({ workdir }).workdir.templates, 1);
  mkdirSync(join(workdir, 'nested', 'tmp'), { recursive: true });
  writeFileSync(join(workdir, 'nested', 'tmp', 'result.txt'), 'private contents');
  writeFileSync(join(workdir, '.env'), 'private contents');
  writeFileSync(join(workdir, 'nested', '.ENV.local'), 'private contents');
  const result = auditFiles({ workdir });
  assert.equal(result.workdir.envFiles, 2);
  assert.ok(result.workdir.tmpFiles > 0);
  assert.equal(result.workdir.nonemptyKeyTemplates, 0);
  assert.doesNotMatch(JSON.stringify(result), /private contents|result\.txt|\.ENV\.local/);
});

test('ZIP 检测目录前缀、反斜线、大小写、伪模板与损坏文件，和工作区分开计数', t => {
  const workdir = temp(t), target = join(workdir, 'delivery.zip');
  writeFileSync(target, zip([['src/entry.js', 'export {}', true], ['.env.example', 'SHADETIME_AI_API_KEY=\n']]));
  const clean = auditFiles({ workdir, zip: target });
  assert.equal(clean.zip.templates, 1);
  assert.equal(clean.zip.envFiles + clean.zip.tmpFiles + clean.zip.nonemptyKeyTemplates, 0);
  const entries = [['prefix/.env', 'private'], ['prefix\\TMP\\result.log', 'private'],
    ['.env.example.bak', 'private'], ['.env.example', 'SHADETIME_AI_API_KEY=' + 'private']];
  writeFileSync(target, zip(entries));
  const checked = auditFiles({ workdir, zip: target });
  assert.equal(checked.workdir.envFiles, 0);
  assert.equal(checked.zip.envFiles, 2);
  assert.equal(checked.zip.tmpFiles, 1);
  assert.equal(checked.zip.nonemptyKeyTemplates, 1);
  assert.equal(auditFiles({ workdir }).zip.envFiles, 2);
  assert.doesNotMatch(JSON.stringify(checked), /private|result\.log/);
  const badName = zip([['good', '']]);
  badName.write('.env', 30);
  writeFileSync(target, badName);
  assert.throws(() => auditFiles({ zip: target }));
  writeFileSync(target, 'invalid ZIP');
  assert.throws(() => auditFiles({ zip: target }));
});

test('ZIP 仅剥一层统一安全根目录，测试路径和已审核摘要须同时匹配', t => {
  const target = join(temp(t), 'release.zip');
  const fixture = value => `const config = { apiKey: '${value}' };`;
  const reviewed = fixture('mock-only');
  function check(entries, exitCode, approved = 0) {
    writeFileSync(target, zip(entries));
    const report = auditFiles({ zip: target });
    assert.equal(report.zip.testLiterals, approved);
    assert.equal(auditExitCode(report), exitCode);
    return report.zip;
  }
  const clean = check([['release/', ''], ['release/test/x.js', reviewed], ['release/src/main.js', 'export {}']], 0, 1);
  assert.equal(clean.literal, 0);
  check([['release\\tests\\x.js', reviewed], ['release/README.md', 'ok']], 0, 1);
  check([['test/x.js', reviewed], ['src/main.js', '']], 0, 1);
  check([['test/x.js', reviewed]], 0, 1);
  check([['test/src/test/x.js', reviewed]], 1);
  check([['release/src/test/x.js', reviewed]], 1);
  check([['release/test/x.js', fixture('not-reviewed')]], 1);
  check([['release/test/x.js', reviewed], ['other/', '']], 1);
  check([['release/test/x.js', reviewed], ['README.md', '']], 1);
  for (const root of ['.env', '.ENV.local', '.envExtra', 'tmp', '.TMP']) {
    check([[`${root}/test/x.js`, reviewed]], 1);
  }
  const privateFiles = check([['release/test/x.js', reviewed], ['release/.env', ''], ['release/tmp/x', '']], 1, 1);
  assert.deepEqual([privateFiles.envFiles, privateFiles.tmpFiles], [1, 1]);
});

for (const version of ['v23', 'v24']) test(version + ' 证据在工作区、带前缀和无前缀 ZIP 中均执行专项脱敏规则', t => {
  const workdir = temp(t), target = join(workdir, 'candidate.zip');
  const evidence = `docs/evidence/${version}/screens/captures.json`;
  const markers = ['Auth' + 'orization', 'file:' + '///sample', 'sample-marker', '/' + 'tmp/example'];
  mkdirSync(dirname(join(workdir, evidence)), { recursive: true });
  writeFileSync(join(workdir, evidence), markers[0]);
  const files = auditFiles({ workdir });
  assert.equal(files.workdir.authHeader, 1);
  assert.equal(auditExitCode(files), 1);
  for (const root of ['', `ShadeTime-Studio-${version}-check/`]) {
    for (const [i, field] of ['authHeader', 'absolutePath', 'exactKeyObjects', 'absolutePath'].entries()) {
      writeFileSync(target, zip([[root + evidence, markers[i]]]));
      const report = auditFiles({ zip: target }, markers[2]);
      assert.equal(report.zip[field], 1);
      assert.equal(auditExitCode(report), 1);
      assert.ok(!JSON.stringify(report).includes(markers[i]));
    }
  }
  writeFileSync(target, zip([['release/' + evidence, '{}'], ['release/src/client.js', markers[0]]]));
  assert.equal(auditExitCode(auditFiles({ zip: target })), 0);
});
