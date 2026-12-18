// Studio edits replace scenes rather than mutating them. Store those snapshots,
// never the transient solver preview, rendered results or old request versions.
export function createEditHistory() {
  const past = [], future = [];
  let pending = null, version = 0;
  return {
    get version() { return version; },
    get undo() { return !pending && past.at(-1); },
    get redo() { return !pending && future.at(-1); },
    reset() {
      past.length = future.length = 0;
      pending = null;
      version++;
    },
    // Called after successful analysis. A final, unchanged pointer-up can
    // still close a gesture. Returning to its start leaves no undo entry.
    accept(before, scene, { coarse, travel, scopeIds, presetId } = {}) {
      const next = JSON.stringify(scene);
      const differs = entry => JSON.stringify(entry.scene) !== next ||
        (scopeIds !== undefined && JSON.stringify(entry.scopeIds) !== JSON.stringify(scopeIds)) ||
        (presetId !== undefined && entry.presetId !== presetId);
      const changed = differs(before);
      if (travel) {
        const [source, destination] = travel === 'undo' ? [past, future] : [future, past];
        if (!source.length) return false;
        version++;
        source.pop();
        destination.push(before);
        return true;
      }
      if (changed) version++;
      if (coarse) {
        if (changed) pending ??= before;
        return changed;
      }
      const start = pending ?? before;
      pending = null;
      if (start === before ? changed : differs(start)) {
        past.push(start);
        if (past.length > 20) past.shift();
        future.length = 0;
      }
      return changed;
    },
  };
}
