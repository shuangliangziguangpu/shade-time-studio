import { validate, windows } from './engine/index.js';

export const examples = {
  A: '北楼1层3扇窗大寒日保住240分钟，楼面不低于680㎡，南边锁死，优先局部退台',
  B: '北楼1层3扇窗保住240分钟，楼面至少保760㎡，南边锁死且不能整栋降层',
  C: '全部窗位保住120分钟参考线，面积尽量高，允许东西错位与北向退台',
};

export function example(key, scene) {
  const first = windows(scene).filter(w => w.buildingId === 'N1' && w.floor === 1 && !w.excluded);
  const all = key === 'C';
  return { text: examples[key], constraints: {
    basePlan: scene.a ? 'a' : 'b', protectedWindowIds: all ? [] : first.map(w => w.id),
    minDirectMinutes: all ? 120 : 240, minArea: all ? 0 : key === 'A' ? 680 : 760,
    maxLossMinutes: null, lockedEdges: all ? [] : ['S'], maxFloorCut: key === 'B' ? 0 : 2,
    allowedActions: all ? ['north_setback', 'shift_ew'] : key === 'A' ? ['north_setback', 'lower_floors'] : ['north_setback'],
    preference: 'preserve_area',
  } };
}

export function choices(report) {
  const b = report.infeasibleBoundary;
  return b ? [b.bestWithinArea, b.bestMeetingSun].filter(Boolean) : report.candidates;
}

export function previewScene(source, candidate) {
  return validate({ ...structuredClone(source), b: structuredClone(candidate.building) });
}

// Even a transport that finishes after abort, or an edit followed by an exact
// undo (same fingerprint), must not restore a previous card.
export function decisionGate() {
  let current;
  function cancel() {
    current?.abort();
    current = null;
  }
  function start(version, snapshotId, candidateId) {
    cancel();
    current = new AbortController();
    const { signal } = current;
    return { signal, accepts: (response, liveVersion) => !signal.aborted && version === liveVersion &&
      response.sceneVersion === version && (!snapshotId || response.snapshotId === snapshotId) &&
      (!candidateId || response.recommendedCandidateId === candidateId) };
  }
  return { start, cancel };
}
