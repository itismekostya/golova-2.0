const CELL_SIZE = 256;
const MAX_CELLS_PER_BOX = 64;
const INDEX_MIN_SIZE = 128;

// Visit potential collisions in the same order as the original nested loops.
// When a collision moves a box to another cell, its later neighbours are queried again.
export function forEachNearbyPair(length, boundsAt, visit) {
  if (length < INDEX_MIN_SIZE) {
    for (let i = 0; i < length; i += 1) {
      for (let j = i + 1; j < length; j += 1) visit(i, j);
    }
    return;
  }

  const buckets = new Map();
  const large = new Set();
  const regions = [];
  const all = Array.from({ length }, (_, index) => index);

  function update(index) {
    const bounds = boundsAt(index);
    const left = Math.floor(bounds.minX / CELL_SIZE);
    const right = Math.floor(bounds.maxX / CELL_SIZE);
    const top = Math.floor(bounds.minY / CELL_SIZE);
    const bottom = Math.floor(bounds.maxY / CELL_SIZE);
    const oversized = ![left, right, top, bottom].every(Number.isFinite) ||
      (right - left + 1) * (bottom - top + 1) > MAX_CELLS_PER_BOX;
    const key = oversized ? "*" : `${left}:${right}:${top}:${bottom}`;
    const previous = regions[index];
    if (previous?.key === key) return false;
    large.delete(index);
    for (const cell of previous?.cells || []) {
      const bucket = buckets.get(cell);
      bucket.delete(index);
      if (!bucket.size) buckets.delete(cell);
    }
    const cells = [];
    if (oversized) large.add(index);
    else {
      for (let y = top; y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) {
          const cell = `${x}:${y}`;
          if (!buckets.has(cell)) buckets.set(cell, new Set());
          buckets.get(cell).add(index);
          cells.push(cell);
        }
      }
    }
    regions[index] = { key, cells };
    return true;
  }

  function laterNeighbours(index, after) {
    const { key, cells } = regions[index];
    if (key === "*") return all.slice(after + 1);
    const nearby = new Set(large);
    for (const cell of cells) {
      for (const neighbour of buckets.get(cell)) {
        if (neighbour > after) nearby.add(neighbour);
      }
    }
    return [...nearby].filter((neighbour) => neighbour > after).sort((a, b) => a - b);
  }

  all.forEach(update);
  for (let i = 0; i < length; i += 1) {
    let after = i;
    let changed;
    do {
      changed = false;
      for (const j of laterNeighbours(i, after)) {
        if (!visit(i, j)) continue;
        update(j);
        if (update(i)) {
          after = j;
          changed = true;
          break;
        }
      }
    } while (changed);
  }
}
