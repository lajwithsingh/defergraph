/** Six axis-aligned panels with their outward direction. */
export function boxPanels(center, size) {
  const panels = [];
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const side of [-1, 1]) {
      const normal = [0, 0, 0];
      normal[axis] = side;
      const points = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
        const point = [...center];
        point[axis] += side * size[axis] / 2;
        point[u] += a * size[u] / 2;
        point[v] += b * size[v] / 2;
        return point;
      });
      panels.push({ points, normal });
    }
  }
  return panels;
}
