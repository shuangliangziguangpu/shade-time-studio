// Offline replay: local consistency, not a provider signature or a second live run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import SunCalc from 'suncalc';
import { partBoxes, preset, solarOffsetMinutes, trace, windows } from '../src/engine/index.js';
import { snapshotId, solve } from '../src/engine/solver.js';
import { validateDraft, validateComparison, validateNegotiation, comparisonSummary, negotiationSummary } from '../server/ai-protocol.js';
import { coreText, externalText, projectReport, safeEvidence, verifyRecord } from '../scripts/provider-observer.mjs';

const evidence = name => safeEvidence(JSON.parse(readFileSync(new URL(`../docs/evidence/m3/${name}.json`, import.meta.url))));
const business = evidence('business'), upstream = evidence('receipts');
const { records, confirmations } = business, { receipts } = upstream;
const scene = preset(1);
const constraints = { basePlan: 'a', preference: 'preserve_area', protectedWindowIds: [], minDirectMinutes: 240,
  minArea: 680, maxLossMinutes: null, lockedEdges: ['S'], allowedActions: ['north_setback'], maxFloorCut: 0 };
const hash = /^[0-9a-f]{64}$/;

test('M3 NOAA 外部基准：五整点、正午、临界退台及三维前缘与归档逐项一致', () => {
  const root = new URL('../docs/evidence/m3/', import.meta.url);
  const doc = readFileSync(new URL('noaa-calibration.md', root), 'utf8');
  const image = 'screens/noaa-solcalc-20260120-1200.jpg';
  const checksum = createHash('sha256').update(readFileSync(new URL(image, root))).digest('hex');
  assert.equal(checksum, '45797f1bde5fe6ebe6b99c38416893a7f0a35f2b93120e9b48864608629e5b65');
  assert.ok(doc.includes(`](${image})`) && doc.includes(checksum));
  const s = preset(1), win = windows(s).find(w => w.id === 'N1-1F-W2');
  assert.deepEqual([s.date, s.lat, s.lon, s.timeMode], ['2026-01-20', 38.914, 121.614, 'beijing']);
  const at = time => new Date(`${s.date}T${time}+08:00`);
  const rows = doc.split(/\r?\n/).filter(line => line.startsWith('| ')).map(line => line.split('|').slice(1, -1).map(v => v.trim()));
  function checkRow(label, ...values) {
    assert.deepEqual(rows.filter(row => row[0] === label), [[label, ...values]]);
  }
  // NOAA values are fixed external observations, never synthesized from the engine.
  const noaa = [[8, 7.95, 123.94], [10, 24.18, 147.89], [12, 30.97, 178.78], [14, 25.11, 210.05], [16, 9.41, 234.55]];
  const degrees = rad => rad * 180 / Math.PI;
  const angle = x => `${x.toFixed(2)}°`;
  const delta = (x, ref) => angle(Number(x.toFixed(2)) - ref).replace(/^(?!-)/, '+');
  for (const [hour, refAlt, refAz] of noaa) {
    const clock = `${String(hour).padStart(2, '0')}:00`;
    const pos = SunCalc.getPosition(at(clock + ':00'), s.lat, s.lon);
    const { altitude, direction } = trace(s, 'b', win, hour * 60);
    const alt = degrees(altitude), az = (degrees(Math.atan2(direction.x, -direction.z)) + 360) % 360;
    assert.equal(altitude, pos.altitude);
    assert.ok(Math.abs(az - (degrees(pos.azimuth) + 180)) < 1e-10);
    checkRow(clock, angle(alt), angle(refAlt), delta(alt, refAlt), angle(az), angle(refAz), delta(az, refAz));
  }

  const { solarNoon } = SunCalc.getTimes(at('12:00:00'), s.lat, s.lon);
  const noon = new Date(+solarNoon + 8 * 3600000).toISOString().slice(11, -1);
  const gap = (solarNoon - at('12:04:19')) / 1000;
  const offset = solarOffsetMinutes(s);
  assert.equal(offset, (at('12:00:00') - solarNoon) / 60000);
  checkRow('太阳正午（截至秒）', noon.slice(0, 8), '12:04:19', `+${Math.trunc(gap)} s`);
  assert.ok(doc.includes(noon) && doc.includes(`+${gap.toFixed(3)} s`) && doc.includes(`solarOffsetMinutes = ${offset.toFixed(2)} min`));

  const [base, top] = partBoxes(s.b), distance = base.minZ - win.z;
  const slope = Math.tan(trace(s, 'b', win, 720).altitude);
  const reference = Math.tan(noaa[2][1] * Math.PI / 180);
  const critical = x => (top.maxY - win.y) / x - distance;
  const metres = x => `${x.toFixed(2)} m`;
  const cm = x => Math.round(x * 100);
  checkRow('d_crit', metres(critical(slope)), metres(critical(reference)), `+${cm(critical(slope)) - cm(critical(reference))} cm`);
  for (const d of [4, 5]) {
    s.b.segments.at(-1).n = d;
    const ray = trace(s, 'b', win, 720);
    const y = win.y + (distance + d) * slope, ref = win.y + (distance + d) * reference;
    const actual = win.y + (partBoxes(s.b).at(-1).minZ - win.z) * ray.direction.y / ray.direction.z;
    const blocked = d === 4;
    assert.equal(y < top.maxY, blocked);
    assert.equal(ref < top.maxY, blocked);
    assert.equal(ray.blockerId, blocked ? 'P_TOP' : null);
    if (blocked) assert.ok(Math.abs(ray.hit.y - actual) < 1e-10);
    checkRow(`${d} m`, metres(y), metres(ref), blocked ? '均受遮挡' : '均越顶');
    checkRow(`三维 ${d} m`, metres(actual), `+${((actual - y) * 1000).toFixed(3)} mm`, `+${metres((cm(actual) - cm(y)) / 100)}`);
  }
});

function bound({ request, ...record }, receipt) {
  return verifyRecord({ ...record, receipt }, { scene, ...request });
}

test('M3 手动观测：测试进程不允许调用，归档拒绝地址和敏感内容', async () => {
  const { openObserver } = await import('../scripts/provider-observer.mjs');
  await assert.rejects(openObserver('business'), /MANUAL_ONLY/);
  assert.throws(() => safeEvidence({ text: 'https:' }), /UNSAFE_EVIDENCE/);
});

test('M3 每条请求和响应绑定同序上游回执；含全部拒收、重试和无上游的本机检查', () => {
  assert.equal(business.scenePreset, 1);
  assert.equal(business.model, 'deepseek-flash');
  assert.equal(upstream.model, business.model);
  assert.deepEqual(records.map(r => r.id), ['draft-1', 'feasible-1', 'comparison-1', 'comparison-2', 'mismatch-1',
    'external-1', 'infeasible-1', 'negotiation-1', 'negotiation-2', 'negotiation-3']);
  assert.deepEqual(records.map(r => r.http), [200, 200, 502, 200, 409, 200, 200, 502, 502, 200]);
  assert.equal(receipts.length, 7);
  assert.equal(new Set(receipts.map(r => r.idDigest)).size, receipts.length);
  let i = 0, last = 0;
  for (const r of records) {
    const start = Date.parse(r.startedAtUtc), end = Date.parse(r.endedAtUtc);
    assert.ok(last <= start && start <= end && Math.abs(end - start - r.elapsedMs) < 10);
    last = end;
    const receipt = r.route === 'solver/run' || r.http === 409 ? null : receipts[i++];
    assert.ok(bound(r, receipt), r.id);
    if (!receipt) continue;
    const a = Date.parse(receipt.startedAtUtc), b = Date.parse(receipt.endedAtUtc);
    assert.ok(start <= a && a <= b && b <= end);
    assert.equal(receipt.http, 200);
    assert.equal(receipt.model, business.model);
    assert.equal(receipt.finish, 'stop');
    assert.ok(Number.isInteger(receipt.tokens) && receipt.tokens > 0);
    for (const key of ['contentDigest', 'idDigest', 'projectionDigest']) assert.match(receipt[key], hash);
    if (r.http === 502) assert.deepEqual(r.response, { error: 'AI_PROTOCOL_REJECTED' });
    // Exercise every cross-pair, including retries of the same payload.
    for (const other of receipts) {
      if (other === receipt) continue;
      assert.equal(bound(r, other), false);
      for (const key of ['contentDigest', 'idDigest', 'projectionDigest']) {
        assert.equal(bound(r, { ...receipt, [key]: other[key] }), false);
      }
    }
  }
  assert.equal(i, receipts.length);
});

async function checkDraft(r, text, expected) {
  assert.equal(r.route, 'ai/parse-constraints');
  assert.deepEqual(r.request, { text });
  const { snapshotId: id, sceneVersion, ...value } = r.response;
  const draft = validateDraft(value, scene, text);
  assert.deepEqual(draft.constraints, expected);
  assert.equal(id, await snapshotId(scene, expected));
  assert.equal(sceneVersion, 0);
  return draft;
}

function checkReply(response, report) {
  const { snapshotId: id, sceneVersion, summary, ...slots } = response;
  assert.equal(id, report.snapshotId);
  assert.equal(sceneVersion, report.sceneVersion);
  if (report.infeasibleBoundary) {
    const b = report.infeasibleBoundary;
    assert.equal(summary, negotiationSummary(b));
    validateNegotiation(slots, b);
    assert.equal(slots.relaxationOptions.length, 2);
    for (const { boundaryCandidateId, negotiationAdvice } of slots.relaxationOptions) {
      const keepArea = boundaryCandidateId === b.bestWithinArea.candidateId;
      assert.match(negotiationAdvice, keepArea ? /直射|日照/ : /楼面|面积/);
    }
  } else {
    const best = report.candidates[0];
    assert.equal(summary, comparisonSummary(best));
    validateComparison(slots, best);
    const preview = { ...scene, b: best.building };
    assert.ok(slots.evidenceChips.length > 0);
    for (const chip of slots.evidenceChips) {
      const win = windows(preview).find(w => w.id === chip.windowId);
      assert.equal(trace(preview, chip.mode, win, chip.minute).blockerId, chip.blockerPartId);
    }
  }
}

test('M3 同一口语 → 显式确认 → 原约束求解 → 首选绑定、定性槽与逐枚射线；错候选不调用模型', async () => {
  const [parse, run, failed, comparison, mismatch] = records;
  const draft = await checkDraft(parse, coreText, constraints);
  assert.equal(draft.needsClarification, false);
  assert.equal(confirmations.length, 1);
  const [event] = confirmations;
  assert.equal(event.method, 'explicit-snapshot-entry');
  assert.equal(event.draftId, parse.id);
  assert.equal(event.snapshotId, parse.response.snapshotId);
  assert.ok(parse.endedAtUtc <= event.confirmedAtUtc && event.confirmedAtUtc <= run.startedAtUtc);
  assert.equal(run.route, 'solver/run');
  assert.deepEqual(run.request, { constraints: draft.constraints });
  const report = await solve(scene, draft.constraints);
  assert.deepEqual(run.response, projectReport(report, constraints));
  assert.equal(report.status, 'FEASIBLE');
  const best = report.candidates[0];
  assert.deepEqual([best.area, best.worstWindow.minutes, best.building.segments.at(-1).n], [706, 246, 4.7]);
  for (const r of [failed, comparison, mismatch]) {
    assert.equal(r.route, 'ai/explain-comparison');
    assert.deepEqual(r.request, { constraints, snapshotId: event.snapshotId,
      selectedCandidateId: r === mismatch ? 'CAND_99' : best.candidateId });
  }
  checkReply(comparison.response, report);
  assert.equal(comparison.response.evidenceChips.length, 4);
  assert.ok(!report.candidates.some(c => c.candidateId === 'CAND_99'));
  assert.deepEqual(mismatch.response, { error: 'CANDIDATE_MISMATCH' });
});

test('M3 词表外双诉求保留原文，单句中文澄清不丢数值、动作和锁边', async () => {
  const draft = await checkDraft(records[5], externalText, { ...constraints, minDirectMinutes: 210, minArea: 695, maxFloorCut: 2 });
  assert.equal(draft.needsClarification, true);
  assert.deepEqual(draft.unmappedPhrases, ['留出校车掉头区', '避开纪念石碑']);
  assert.equal(draft.questions.length, 1);
  const [q] = draft.questions;
  assert.match(q, /^[^。！？!?；;]{1,80}？$/);
  for (const term of ['暂不考虑', '校车掉头区', '纪念石碑', '日照', '楼面']) assert.ok(q.includes(term));
});

test('M3 仅改面积下限后无解，保面积差 58 分、保日照差 54 ㎡，两边建议不互换', async () => {
  const [run, ...attempts] = records.slice(6);
  const conflict = { ...constraints, minArea: 760 };
  assert.equal(run.route, 'solver/run');
  assert.deepEqual(run.request, { constraints: conflict });
  const report = await solve(scene, conflict);
  assert.deepEqual(run.response, projectReport(report, conflict));
  assert.equal(report.status, 'INFEASIBLE');
  assert.equal(report.stats.feasibleCount, 0);
  const { bestWithinArea: a, bestMeetingSun: b } = report.infeasibleBoundary;
  assert.deepEqual([a.area, a.gapToSunTargetMinutes, b.area, b.gapToMinArea], [800, 58, 706, 54]);
  for (const r of attempts) {
    assert.equal(r.route, 'ai/negotiate-infeasible');
    assert.deepEqual(r.request, { constraints: conflict, snapshotId: report.snapshotId });
  }
  checkReply(attempts.at(-1).response, report);
});

test('M3 两次独立浏览器会话：PNG 摘要、确认前后请求、程序事实、AI 槽位和高亮射线', async () => {
  const { captures } = evidence('screens/captures');
  assert.deepEqual(captures.map(c => c.flow), ['feasible', 'negotiation']);
  for (const capture of captures) {
    const { file, requests, clicked, flow } = capture;
    const isConflict = flow === 'negotiation';
    assert.equal(file, `live-chain-${flow}.png`);
    const image = readFileSync(new URL(`../docs/evidence/m3/screens/${file}`, import.meta.url));
    assert.equal(createHash('sha256').update(image).digest('hex'), capture.sha256);
    assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], capture.pixels);
    assert.ok(capture.pixels[0] >= 1920 && capture.pixels[1] >= 1080);
    assert.equal(capture.pageErrors + capture.unexpected, 0);
    assert.deepEqual(requests.map(r => r.route), ['health', 'ai/parse-constraints', 'solver/run',
      isConflict ? 'ai/negotiate-infeasible' : 'ai/explain-comparison']);
    assert.ok(requests.every(r => r.http === 200));
    const [health, parse, run, reply] = requests;
    assert.equal(health.response.aiConfigured, true);
    assert.equal(health.response.modelConfigured, business.model);
    const { snapshotId: id, sceneVersion, ...draft } = parse.response;
    const minArea = isConflict ? 760 : 680;
    const text = coreText.replace('680', String(minArea));
    assert.deepEqual(parse.request, { sceneVersion, text });
    assert.deepEqual(validateDraft(draft, scene, text).constraints, { ...constraints, minArea });
    assert.equal(draft.needsClarification, false);
    assert.deepEqual(run.request, { sceneVersion, constraints: draft.constraints });
    const report = await solve(scene, draft.constraints, sceneVersion);
    assert.equal(report.snapshotId, id);
    const { elapsedMs, ...stats } = run.response.stats;
    assert.deepEqual({ ...run.response, stats }, { status: report.status, sceneVersion, snapshotId: id,
      stats: projectReport(report, draft.constraints).stats });
    const item = isConflict ? report.infeasibleBoundary.bestWithinArea : report.candidates[0];
    assert.deepEqual(reply.request, { ...run.request, snapshotId: id, ...(!isConflict && { selectedCandidateId: item.candidateId }) });
    checkReply(reply.response, report);
    const chips = isConflict ? item.evidenceAnchors : reply.response.evidenceChips;
    assert.ok(chips.some(c => Object.entries(clicked).every(([key, value]) => c[key] === value)));
    const win = windows(scene).find(w => w.id === clicked.windowId);
    assert.equal(trace({ ...scene, b: item.building }, clicked.mode, win, clicked.minute).blockerId, clicked.blockerPartId);
  }
});
