// Metres along a wall, measured from its centre. An odd subdivision puts a
// real bay exactly on each column centre used by engine/scene.windows().
export function bayGrid(len, columns, target = 3.6) {
  const columnPitch = len / columns;
  const half = Math.max(0, Math.min(
    Math.round((columnPitch / target - 1) / 2),
    Math.floor((60 / columns - 1) / 2)
  ));
  const m = 2 * half + 1, pitch = columnPitch / m;
  const bays = [];
  for (let col = 0; col < columns; col++) {
    const centre = len * ((col + 0.5 - columns / 2) / columns);
    for (let j = -half; j <= half; j++)
      bays.push({ mid: centre + j * pitch, measured: j === 0 });
  }
  return { m, columnPitch, pitch, bays };
}

export function plainGrid(len, target = 3.6) {
  const count = Math.max(1, Math.min(56, Math.round(len / target)));
  const pitch = len / count;
  const bays = Array.from({ length: count }, (_, i) => ({ mid: (i - (count - 1) / 2) * pitch }));
  return { pitch, bays };
}

export function windowSize({ pitch, columnPitch }) {
  const width = Math.min(2.8, pitch * 0.76);
  return { width, pickWidth: Math.min(width + 0.22, columnPitch * 0.9) };
}
