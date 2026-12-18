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
    accept(before, scene, { coarse, travel } = {}) {
      const next = JSON.stringify(scene);
      const changed = JSON.stringify(before.scene) !== next;
      if (changed) version++;
      if (travel) {
        if (!changed) return false;
        const [source, destination] = travel === 'undo' ? [past, future] : [future, past];
        source.pop();
        destination.push(before);
        return true;
      }
      if (coarse) {
        if (changed) pending ??= before;
        return changed;
      }
      const start = pending ?? before;
      pending = null;
      if (start === before ? changed : JSON.stringify(start.scene) !== next) {
        past.push(start);
        if (past.length > 20) past.shift();
        future.length = 0;
      }
      return changed;
    },
  };
}
