const LEAF_SIZE = 8;

function intersects(a, b) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function createSceneSpatialIndex(entries) {
  function build(items) {
    const bounds = { ...items[0].bounds };
    for (const { bounds: box } of items) {
      bounds.minX = Math.min(bounds.minX, box.minX);
      bounds.maxX = Math.max(bounds.maxX, box.maxX);
      bounds.minY = Math.min(bounds.minY, box.minY);
      bounds.maxY = Math.max(bounds.maxY, box.maxY);
    }
    if (items.length <= LEAF_SIZE) return { bounds, items };
    const sortX = bounds.maxX - bounds.minX >= bounds.maxY - bounds.minY;
    const center = ({ bounds }) => sortX ? bounds.minX + bounds.maxX : bounds.minY + bounds.maxY;
    items.sort((a, b) => center(a) - center(b));
    const split = Math.floor(items.length / 2);
    return { bounds, left: build(items.slice(0, split)), right: build(items.slice(split)) };
  }

  const root = entries.length ? build([...entries]) : null;
  return {
    query(bounds) {
      const results = [];
      function visit(node) {
        if (!node || !intersects(node.bounds, bounds)) return;
        if (node.items) {
          for (const item of node.items) {
            if (intersects(item.bounds, bounds)) results.push(item);
          }
        } else {
          visit(node.left);
          visit(node.right);
        }
      }
      visit(root);
      // Match the full scene's paint order, regardless of traversal order.
      return results.sort((a, b) => a.index - b.index);
    }
  };
}

// Pack by height into disjoint rows so the overview can expand without a
// collision solver or spacing every project around the largest one.
export function packScene(bounds, aspect) {
  const gap = 16;
  const boxes = bounds.map((box, index) => ({
    ...box, index, width: box.maxX - box.minX + gap, height: box.maxY - box.minY + gap
  }));
  const area = boxes.reduce((total, box) => total + box.width * box.height, 0);
  const rowWidth = Math.sqrt(area * aspect) * 1.1;
  const rows = [];
  for (const box of boxes.sort((a, b) => b.height - a.height || a.index - b.index)) {
    let row = rows.at(-1);
    if (!row || row.width + box.width > rowWidth) {
      row = { boxes: [], width: 0, height: box.height };
      rows.push(row);
    }
    row.boxes.push(box);
    row.width += box.width;
  }

  const positions = new Array(bounds.length);
  let top = -rows.reduce((total, row) => total + row.height, 0) / 2;
  for (const row of rows) {
    let left = -row.width / 2;
    for (const box of row.boxes) {
      positions[box.index] = { x: left - box.minX + gap / 2, y: top - box.minY + gap / 2 };
      left += box.width;
    }
    top += row.height;
  }
  return positions;
}
