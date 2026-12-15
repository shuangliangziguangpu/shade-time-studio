import { partBoxes } from './scene.js';

// Between two adjacent storey boundaries each building has at most one
// rectangular cross-section. Cut the intersection out without counting the
// corner rectangles twice. An unchanged mass split into more parts vanishes.
function subtract(out, rect, other, minY, maxY) {
  if (!rect) return;
  const { minX, maxX, minZ, maxZ } = rect;
  function add(x0, x1, z0, z1) {
    if (x1 - x0 < 1e-9 || z1 - z0 < 1e-9) return;
    const below = out.find(
      (r) => r.maxY === minY && r.minX === x0 && r.maxX === x1 && r.minZ === z0 && r.maxZ === z1
    );
    if (below) below.maxY = maxY;
    else out.push({ minX: x0, maxX: x1, minY, maxY, minZ: z0, maxZ: z1 });
  }
  if (!other) return add(minX, maxX, minZ, maxZ);
  const left = Math.max(minX, other.minX),
    right = Math.min(maxX, other.maxX);
  const north = Math.max(minZ, other.minZ),
    south = Math.min(maxZ, other.maxZ);
  if (left >= right || north >= south) return add(minX, maxX, minZ, maxZ);
  add(minX, left, minZ, maxZ);
  add(right, maxX, minZ, maxZ);
  add(left, right, minZ, north);
  add(left, right, south, maxZ);
}

export function diffBoxes(a, b) {
  const first = partBoxes(a),
    second = partBoxes(b);
  const levels = [...new Set([0, ...first.concat(second).map((p) => p.maxY)])].sort((x, y) => x - y);
  const removed = [],
    added = [];
  for (let i = 1; i < levels.length; i++) {
    const start = levels[i - 1],
      end = levels[i];
    const aBox = first.find((p) => p.maxY > start);
    const bBox = second.find((p) => p.maxY > start);
    subtract(removed, aBox, bBox, start, end);
    subtract(added, bBox, aBox, start, end);
  }
  return { removed, added };
}
