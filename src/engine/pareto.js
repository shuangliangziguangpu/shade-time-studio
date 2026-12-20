const scalarKeys = ['candidateId', 'title', 'area', 'minDirectMinutes', 'minSafetyMargin', 'maxProtectedLoss', 'feasible'];
const frontierKeys = [...scalarKeys, 'areaDelta', 'is2DFrontier', 'isKnee', 'marginalMinPer10Sqm',
  'worstWindowId', 'lossWindowId', 'lossBaselineMinutes'];

// The wire format uses fixed-order tuples so dozens of tiny scalar records
// don't repeat their property names. In memory the engine and chart use names.
function packPareto() {
  const pack = (keys, p) => {
    const row = keys.map(k => p[k]);
    if (/^CAND_\d{2}$/.test(p.candidateId)) row[0] = Number(p.candidateId.slice(5));
    return row;
  };
  const frontier = this.frontier.map(p => {
    const { x, z, width, depth, segments } = p.building;
    return [...pack(frontierKeys, p), [x, z, width, depth,
      ...segments.map(({ floors, n, s, e, w }) => [floors, n, s, e, w])]];
  });
  return { totalLegal: this.totalLegal, capped: this.capped,
    frontier, dominated: this.dominated.map(p => pack(scalarKeys, p)) };
}

export function unpackPareto(data) {
  if (!Array.isArray(data.frontier[0])) return data;
  function unpack(keys, row) {
    const p = Object.fromEntries(keys.map((key, i) => [key, row[i]]));
    if (Number.isInteger(p.candidateId)) p.candidateId = 'CAND_' + String(p.candidateId).padStart(2, '0');
    return p;
  }
  const frontier = data.frontier.map(row => {
    const [x, z, width, depth, ...parts] = row.at(-1);
    const segments = parts.map(([floors, n, s, e, w]) => ({ floors, n, s, e, w }));
    return { ...unpack(frontierKeys, row), isFrontier: true, building: { x, z, width, depth, segments } };
  });
  return { totalLegal: data.totalLegal, capped: data.capped, frontier,
    dominated: data.dominated.map(row => unpack(scalarKeys, row)) };
}

function dominates(a, b, includeLoss) {
  return a.area >= b.area && a.minSafetyMargin >= b.minSafetyMargin &&
    (!includeLoss || a.maxProtectedLoss <= b.maxProtectedLoss) &&
    (a.area > b.area || a.minSafetyMargin > b.minSafetyMargin ||
      (includeLoss && a.maxProtectedLoss < b.maxProtectedLoss));
}

function markKnee(frontier) {
  const curve = frontier.filter(p => p.is2DFrontier).sort((a, b) => b.area - a.area);
  const first = curve[0], last = curve.at(-1);
  if (!first || first.area === last.area) return;
  // Normalize both axes. The knee has the largest positive gain above the
  // chord between the two extremes. Equal coordinates share their annotations.
  let prior, current, kneeArea, best = 1e-10;
  for (const p of curve) {
    if (current?.area !== p.area) {
      prior = current;
      current = p;
    }
    if (!prior) continue;
    p.marginalMinPer10Sqm = (p.minSafetyMargin - prior.minSafetyMargin) * 10 / (prior.area - p.area);
    const gain = (p.minSafetyMargin - first.minSafetyMargin) / (last.minSafetyMargin - first.minSafetyMargin);
    const cost = (first.area - p.area) / (first.area - last.area);
    if (gain - cost > best) {
      best = gain - cost;
      kneeArea = p.area;
    }
  }
  for (const p of curve) p.isKnee = p.area === kneeArea;
}

export function computeParetoFrontier(options, constraints, capped = false) {
  const points = options.map(o => {
    const loss = o.windows.reduce((worst, w) => w.deltaVsBaseline < (worst?.deltaVsBaseline ?? 0) ? w : worst, null);
    const { candidateId, title, area, minDirectMinutes, minSafetyMargin } = o;
    return { candidateId, title, area, minDirectMinutes, minSafetyMargin,
      maxProtectedLoss: loss ? -loss.deltaVsBaseline : 0, feasible: area >= constraints.minArea && minSafetyMargin >= 0,
      loss };
  });
  const frontier = [], dominated = [];
  for (const [i, point] of points.entries()) {
    const { loss, ...scalars } = point;
    if (points.some(q => dominates(q, point, true))) {
      dominated.push(scalars);
      continue;
    }
    const o = options[i];
    frontier.push({ ...scalars, areaDelta: o.areaDelta, isFrontier: true,
      is2DFrontier: !points.some(q => dominates(q, point, false)), isKnee: false, marginalMinPer10Sqm: null,
      worstWindowId: o.worstWindow.windowId, lossWindowId: loss?.windowId ?? null,
      lossBaselineMinutes: loss?.baselineMinutes ?? null, building: o.building });
  }
  markKnee(frontier);
  const pareto = { totalLegal: options.length, capped, frontier, dominated };
  return Object.defineProperty(pareto, 'toJSON', { value: packPareto });
}
