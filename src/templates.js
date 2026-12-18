import { preset, validate } from './engine/scene.js';

// Templates are ordinary editable scenes. The three original presets stay
// owned by the engine, without extra metadata in the serialized scene.
export function templateScene(id) {
  if (id === 'T1') {
    const scene = preset(1);
    scene.a.segments.pop();
    return validate(scene);
  }
  if (id === 'T2') {
    const scene = preset(1);
    scene.neighbors[0].width = 24;
    scene.neighbors.push({
      ...scene.neighbors[0], id: 'N2', x: -23, z: -6, width: 8, depth: 18,
      floors: 4, toFloor: 4, face: 'E', excluded: [],
    });
    scene.b.segments[1].floors = 2;
    scene.a = structuredClone(scene.b);
    return validate(scene);
  }
  return validate(preset(Number(id)));
}
