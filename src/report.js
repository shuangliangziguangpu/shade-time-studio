import { analyze, area, serialize, clockName, windowEdgeMinutes } from './engine/index.js';
import { snapshotId } from './engine/solver.js';
import { previewScene } from './decision-state.js';
import { fmt, signed, sensitivityLabel, timeOffsetLabel } from './ui.js';

const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const link = (data, filename, title) => `<a download="${filename}.json" href="data:application/json;charset=utf-8,${encodeURIComponent(data)}">${title}</a>`;

export async function readDecision(text) {
  const doc = JSON.parse(text);
  if (doc?.format !== 'ShadeTime-Decision' || doc.version !== 1 ||
      Object.keys(doc).sort().join() !== 'constraints,format,scene,selectedCandidateId,snapshotId,version' ||
      typeof doc.selectedCandidateId !== 'string' || !/^CAND_\d{2}$/.test(doc.selectedCandidateId))
    throw new RangeError('决策文件无效');
  if (await snapshotId(doc.scene, doc.constraints) !== doc.snapshotId) throw new RangeError('决策快照与场景不一致');
  return doc;
}

const style = `
@page { size: A4 portrait; margin: 11mm 12mm; }
*{box-sizing:border-box}body{margin:0;background:#edece5;color:#223f36;font:12px/1.55 Arial,'Microsoft YaHei',sans-serif;font-variant-numeric:tabular-nums}
main{width:186mm;margin:22px auto;background:#fffef9;box-shadow:0 5px 30px #27382718}
header{background:#144638;color:#fffef9;padding:16px 20px}header div,footer,nav,.section{display:flex;justify-content:space-between;align-items:center;gap:10px}
header div{font-size:10px;letter-spacing:1.3px;color:#d7e9dc}h1{font-size:24px;margin:6px 0 0;letter-spacing:2px}h2{font-size:14px;margin:0}
article{padding:0 18px 12px}p{margin:6px 0}small,footer,nav{color:#5b7167;font-size:10.5px}.meta{color:#51695f;padding:10px 0;font-size:11px}
figure{margin:0;background:#eeeae0;position:relative}img{display:block;width:100%;height:232px;object-fit:contain}figcaption{position:absolute;bottom:7px;left:9px;background:#fffcf2e6;padding:2px 8px;font-size:10px}
.metrics{display:grid;grid-template-columns:repeat(3,1fr);padding:11px 0;border-bottom:1px solid #b6c7be}.metrics div{padding-left:12px;border-left:1px solid #dbe1d9}.metrics div:first-child{border:0;padding-left:0}
.metrics b{font-size:21px;display:block;line-height:1.35}.section{margin:12px 0 6px}.tables{display:grid;grid-template-columns:repeat(2,1fr);gap:16px}
table{border-collapse:collapse;width:100%;font-size:11px}td,th{text-align:right;padding:2px 5px;border-bottom:1px solid #e4e8df;white-space:nowrap}th{background:#e7eee7}td:first-child,th:first-child{text-align:left}
tr.protected td:first-child{font-weight:bold}tr.worst{background:#fbefda}.finding{padding:9px 12px;background:#eef3ed;border-left:3px solid #205345;margin:12px 0 8px}.bad{background:#faf0e8;border-color:#ac4e36}
footer{border-top:1px solid #cdd7cd;padding-top:8px}nav{padding:10px 0 0;justify-content:flex-start}a{color:#165c4b}details{margin:6px 0}
@media print{html,body{background:white;print-color-adjust:exact;-webkit-print-color-adjust:exact}main{margin:0;box-shadow:none;width:auto}nav,details{display:none}article{padding-bottom:0}}
`;

export function reportHTML({ scene, constraints: c, report: r, candidate, explanation, image, minute, mode = 'overlay', windowId }) {
  const { snapshotId: id, stats, infeasibleBoundary: boundary } = r;
  if (explanation && (explanation.snapshotId !== id || explanation.sceneVersion !== r.sceneVersion ||
      (explanation.recommendedCandidateId && explanation.recommendedCandidateId !== candidate.candidateId)))
    throw new RangeError('解说已过期');
  const shown = previewScene(scene, candidate), result = analyze(shown), worst = candidate.worstWindow;
  const selected = result.windows.find(w => w.id === (windowId ?? worst.windowId));
  if (!selected) throw new RangeError('截图窗位不存在');
  const edges = ['before', 'a', 'b'].map(m => windowEdgeMinutes(shown, m, selected) ?? '—');
  const protectedIds = new Set(candidate.windows.map(w => w.windowId));
  const points = result.windows.filter(w => !w.excluded);
  const ordered = points.length > 24 ? [...points].sort((a, b) =>
    Number(b.id === worst.windowId) - Number(a.id === worst.windowId) ||
    Number(protectedIds.has(b.id)) - Number(protectedIds.has(a.id)) || result.b[a.id].minutes - result.b[b.id].minutes) : points;
  function table(rows) {
    if (!rows.length) return '';
    return `<table><thead><tr><th>窗位</th><th>建前</th><th>A</th><th>B</th><th>Δ A</th></tr></thead><tbody>${rows.map(({ id }) => {
      const [before, a, b] = ['before', 'a', 'b'].map(mode => result[mode][id].minutes);
      return `<tr class="${protectedIds.has(id) ? 'protected' : ''} ${id === worst.windowId ? 'worst' : ''}"><td>${id}</td><td>${before}</td><td>${a}</td><td>${b}</td><td>${signed(b - a)}</td></tr>`;
    }).join('')}</tbody></table>`;
  }
  const keep = boundary?.bestWithinArea, sun = boundary?.bestMeetingSun;
  const finding = boundary ? `本轮离散枚举未找到满足方案 · ${keep ? `保面积 · 本轮候选最长直射 ${keep.minDirectMinutes} 分` : '本轮无满足面积下限的候选'} · ${sun ? `保日照 · 本轮候选最高面积 ${fmt(sun.area)} ㎡` : '本轮无满足直射条件的候选'}`
    : `${r.status === 'ALREADY_SATISFIED' ? '起点满足设定条件' : '满足设定条件'} · ${candidate.title} · 相对起点 ${signed(candidate.areaDelta)} ㎡`;
  const decision = JSON.stringify({ format: 'ShadeTime-Decision', version: 1, scene, constraints: c,
    snapshotId: id, selectedCandidateId: candidate.candidateId });
  const details = explanation ? [explanation.summary, 'AI 建议｜', explanation.conflictDiagnosis ?? explanation.focusSummary,
    explanation.riskAdvice, ...(explanation.relaxationOptions ?? []).map(o => `${o.boundaryCandidateId} · ${o.negotiationAdvice}`)].filter(Boolean).join(' ')
    : `起点 ${c.basePlan.toUpperCase()} · ${worst.windowId} 直射 ${worst.baselineMinutes} → ${worst.minutes} 分，约束余量 ${signed(worst.marginMinutes)} 分。${candidate.savedAreaVsLowering > 0 ? `比纯降层保留 ${fmt(candidate.savedAreaVsLowering)} ㎡。` : ''}`;
  const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  const time = [Math.floor(minute / 60), Math.floor(minute % 60)].map(v => String(v).padStart(2, '0')).join(':');
  const view = { before: '建前', a: '基线 A', b: '候选 B', overlay: 'A/B 叠影' }[mode];
  const half = Math.ceil(Math.min(24, ordered.length) / 2);
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>概念体量窗点日照试算简报 · ${id}</title><style>${style}</style>
  <main><header><div><b>荫时　/　SHADETIME STUDIO</b><span>生成于北京时间 · ${stamp}</span></div><h1>概念体量窗点日照试算简报</h1><p>窗点累计直射 · 前期概念推敲，非报建满窗审查</p></header>
  <article><div class="meta">${scene.date}　${scene.start}–${scene.end} ${clockName(scene)}　·　${timeOffsetLabel(scene)}<br>纬度 ${scene.lat}°　经度 ${scene.lon}°　·　1 分钟中点采样　·　${scene.neighbors.length} 栋邻楼</div>
  <figure><img style="height:${points.length <= 12 ? 300 : 185}px" alt="${view} 三维视口" src="${escape(image)}"><figcaption>${time}　/　${view} · ${selected.id}　/　对比 ${candidate.candidateId} · ${escape(candidate.title)}</figcaption></figure>
  <div class="metrics"><div>建前 / A / B 楼面（㎡）<b>0 / ${fmt(area(scene.a))} / ${fmt(candidate.area)}</b></div><div>最不利保护窗 · ${worst.windowId}<b>${worst.minutes} 分</b></div><div>最小约束余量<b>${signed(worst.marginMinutes)} 分</b></div></div>
  <p><b>${selected.id} · 左中右同时直射（建前 / A / B） ${edges.join(' / ')} 分钟</b><br><small>${sensitivityLabel}${edges.includes('—') ? ' · — 表示端点超出立面或测点无效' : ''}</small></p>
  <div class="section"><h2>01　逐窗直射 / 分钟</h2><small>粗体为保护窗 · 不含排除窗${points.length > 24 ? ' · 印刷列示重点 24 窗' : ''}</small></div>
  <div class="tables">${table(ordered.slice(0, half))}${table(ordered.slice(half, 24))}</div>
  ${points.length > 24 ? `<details><summary>其余 ${points.length - 24} 窗（电子版）</summary>${table(ordered.slice(24))}</details>` : ''}
  <div class="section"><h2>02　${boundary ? '退让边界' : '候选复核'}</h2><small>检查 ${stats.examinedCount} 组 · 合法 ${stats.legalCount} 组 · 满足设定条件 ${stats.feasibleCount} 组${stats.capped ? ' · 已达上限' : ''}</small></div>
  <p>保护 ${protectedIds.size} 窗　直射 ≥ ${c.minDirectMinutes} 分　楼面 ≥ ${fmt(c.minArea)} ㎡　净损失 ${c.maxLossMinutes === null ? '不限' : `≤ ${c.maxLossMinutes} 分`}　锁边 ${c.lockedEdges.join(' / ') || '无'}</p>
  <small>红线 ${fmt(scene.site.width)} × ${fmt(scene.site.depth)} m　·　窗点参考高 ${scene.neighbors.map(n => `${n.id} ${fmt(n.refHeight)} m`).join(' / ')}　·　起点 ${c.basePlan.toUpperCase()}</small>
  <div class="finding ${boundary ? 'bad' : ''}"><strong>${escape(finding)}</strong><p>程序摘要｜${escape(details)}</p></div>
  <footer><span>城市近似坐标 · 简化正交盒体试算，仅限本轮离散候选。<br>不代表室内采光、现场实测或法定审批结论。</span><b>快照　${id}</b></footer>
  <nav>${link(decision, `ShadeTime-${id}`, '下载复算 JSON')}${link(serialize(shown), `ShadeTime-B-${id}`, '下载选定场景 JSON')}<span>在工作室导入复算 · Ctrl+P 打印 A4</span></nav></article></main></html>`;
}
