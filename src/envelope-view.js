import * as T from 'three';

function outline(group, vertices, color, opacity, order, depthTest = true) {
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  const edges = new T.LineSegments(geometry, new T.LineBasicMaterial({
    color, opacity, transparent: true, depthWrite: false, depthTest, toneMapped: false,
  }));
  edges.renderOrder = order;
  group.add(edges);
}

function rim(vertices, { minX: x, maxX: X, minZ: z, maxZ: Z }, y) {
  vertices.push(x,y,z, X,y,z, X,y,z, X,y,Z, X,y,Z, x,y,Z, x,y,Z, x,y,z);
}

export function buildEnvelope(group, { cells, cols, summary }) {
  const bounded = cells.filter(c => !c.unconstrained);
  if (!bounded.length) return;
  const low = Math.min(...bounded.map(c => c.capH)), high = Math.max(...bounded.map(c => c.capH));
  const green = new T.Color(0x2d7a64), amber = new T.Color(0xd69b3a), tint = new T.Color();
  const glass = new T.MeshBasicMaterial({ transparent: true, opacity: 0.28, side: T.DoubleSide,
    depthWrite: false, toneMapped: false, forceSinglePass: true });
  // One instanced skin, without interior box faces that would turn opaque
  // after many layers. Unconstrained cells have no artificial ceiling.
  const shell = new T.InstancedMesh(new T.PlaneGeometry(), glass, bounded.length * 5);
  const face = new T.Object3D(), edges = [];
  let count = 0;
  function panel(x, y, z, w, h, rx, ry) {
    face.position.set(x, y, z);
    face.rotation.set(rx, ry, 0);
    face.scale.set(w, h, 1);
    face.updateMatrix();
    shell.setMatrixAt(count, face.matrix);
    shell.setColorAt(count++, tint);
  }
  const height = c => !c || c.unconstrained ? 0 : c.capH;
  for (const cell of bounded) {
    const { minX, minZ, maxX, maxZ, capH: h, i, j } = cell;
    const x = (minX + maxX) / 2, z = (minZ + maxZ) / 2, k = j * cols + i;
    const w = maxX - minX, d = maxZ - minZ;
    tint.copy(green).lerp(amber, (h - low) / (high - low || 1));
    panel(x, h, z, w, d, -Math.PI / 2, 0);
    rim(edges, cell, h);
    for (const side of [-1, 1]) {
      const across = i + side < 0 || i + side >= cols ? 0 : height(cells[k + side]);
      const along = height(cells[k + side * cols]);
      if (across < h) panel(x + side * w / 2, (h + across) / 2, z, d, h - across, 0, Math.PI / 2);
      if (along < h) panel(x, (h + along) / 2, z + side * d / 2, w, h - along, 0, 0);
    }
  }
  shell.count = count;
  shell.renderOrder = 1;
  group.add(shell);
  outline(group, edges, 0x215847, 0.38, 2);

  const boxes = summary.breachBoxes;
  if (!boxes.length) return;
  const cutGroup = new T.Group();
  group.add(cutGroup);
  const cuts = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial({
    color: 0xcc4523, transparent: true, opacity: 0.24, depthTest: false, depthWrite: false, toneMapped: false,
  }), boxes.length);
  const transform = new T.Matrix4(), wire = [];
  for (const [index, b] of boxes.entries()) {
    const { minX, maxX, minY, maxY, minZ, maxZ } = b;
    cuts.setMatrixAt(index, transform.makeScale(maxX - minX, maxY - minY, maxZ - minZ)
      .setPosition((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2));
    rim(wire, b, minY);
    rim(wire, b, maxY);
    for (const x of [minX, maxX]) for (const z of [minZ, maxZ]) wire.push(x, minY, z, x, maxY, z);
  }
  cuts.renderOrder = 4;
  cutGroup.add(cuts);
  outline(cutGroup, wire, 0xb63619, 0.62, 5, false);
  return cutGroup;
}
