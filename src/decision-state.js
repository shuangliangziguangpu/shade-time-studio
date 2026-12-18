import { validate, windows } from './engine/index.js';

export const examples = {
  A: '北楼1层3扇窗大寒日保住240分钟，楼面不低于680㎡，南边锁死，优先局部退台',
  B: '北楼1层3扇窗保住240分钟，楼面至少保760㎡，南边锁死且不能整栋降层',
  C: '全部窗位保住120分钟参考线，面积尽量高，允许东西错位与北向退台',
  T1: '基线 A 为既有 3 层，当前 B 直接加建第 4 层。从 B 起算，北楼首层 3 窗保住 240 分，楼面至少 680 ㎡，锁南侧，只允许北退。',
  T2: '保护北侧教学楼 N1 南向窗和西侧宿舍 N2 东向窗，直射至少 120 分。综合楼可东西错位或北退，面积优先。',
  D: '开发商说楼面至少得留760㎡，北楼住户坚持首层三扇窗都要晒够4小时。南边锁死，只允许北退，现场还得留消防车道、避开古树。',
};

export function example(key, scene) {
  const first = windows(scene).filter(w => w.buildingId === 'N1' && w.floor === 1 && !w.excluded);
  const all = key === 'C' || key === 'T2';
  const addition = key === 'T1';
  const unmappedPhrases = key === 'D' ? ['留消防车道', '避开古树'] : [];
  return { text: examples[key], unmappedPhrases, constraints: {
    basePlan: scene.a && !addition ? 'a' : 'b', protectedWindowIds: all ? [] : first.map(w => w.id),
    minDirectMinutes: all ? 120 : 240, minArea: all ? 0 : key === 'A' || addition ? 680 : 760,
    maxLossMinutes: null, lockedEdges: all ? [] : ['S'], maxFloorCut: key === 'B' || key === 'D' || addition ? 0 : 2,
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
