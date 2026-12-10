// Connectors for both graph views.
// - Ports: lines leaving or entering one side of a box fan out along that side, ordered so they don't cross.
// - Routing: neighbouring columns get one smooth S-curve; a line that skips columns runs through a free
//   gap between the boxes in between (or over the top), never through a box.
// - Drawing: each line fades in from its source and lands on a filled dot, so direction reads without arrowheads.
//   Lines on the way to a NO-GO can carry a bead that travels toward the answer.

import { esc } from "/common.js";

/**
 * Boxes are `{ lane, l, r, t, b, cy }` keyed by node id; edges are `{ from, to }`.
 * Returns edge → `{ y1, y2 }`: where it leaves its source and enters its target.
 */
export function fanPorts(edges, boxes, spacing = 12) {
  const ports = new Map(edges.map((e) => [e, { y1: boxes.get(e.from).cy, y2: boxes.get(e.to).cy }]));
  const side = (key, other, set) => {
    const groups = new Map();
    for (const e of edges) groups.set(e[key], [...(groups.get(e[key]) ?? []), e]);
    for (const [id, list] of groups) {
      const box = boxes.get(id);
      list.sort((a, b) => boxes.get(a[other]).cy - boxes.get(b[other]).cy);
      const n = list.length;
      const step = n > 1 ? Math.max(4, Math.min(spacing, (box.b - box.t - 16) / (n - 1))) : 0;
      list.forEach((e, i) => set(ports.get(e), box.cy + (i - (n - 1) / 2) * step));
    }
  };
  side("from", "to", (p, y) => (p.y1 = y));
  side("to", "from", (p, y) => (p.y2 = y));
  return ports;
}

/**
 * A router over fixed boxes and columns (`lanes[i] = { l, r }`).
 * Call it per edge with the two boxes and the port points; it returns the path and, for a routed line,
 * a good spot for its label (the middle of the straight run).
 */
export function router(boxes, lanes, { margin = 8, lift = 18, orthogonal = false } = {}) {
  const all = [...boxes.values()];
  const minTop = Math.min(...all.map((n) => n.t));
  const maxBottom = Math.max(...all.map((n) => n.b));
  let above = 0;
  let below = 0;
  const runs = [];
  const inLane = (li) => all.filter((n) => n.lane === li);
  const free = (y, li) => inLane(li).every((n) => y < n.t - margin || y > n.b + margin);
  const s = (x1, y1, x2, y2) => {
    const k = Math.max(16, (x2 - x1) / 2);
    return `C${x1 + k},${y1} ${x2 - k},${y2} ${x2},${y2}`;
  };
  const elbow = (x1, y1, x2, y2) => y1 === y2 ? [[x2,y2]] : [[(x1+x2)/2,y1],[(x1+x2)/2,y2],[x2,y2]];
  const rightAngles = (points, label = null, y = null) => ({ points, d: "M" + points.map((p) => p.join(",")).join("L"), label, y });
  return (from, to, x1, y1, x2, y2) => {
    if (orthogonal && to.lane - from.lane <= 1) return rightAngles([[x1,y1], ...elbow(x1,y1,x2,y2)]);
    if (to.lane - from.lane <= 1) return { d: `M${x1},${y1} ${s(x1, y1, x2, y2)}`, label: null, y: null };
    const between = [];
    for (let li = from.lane + 1; li < to.lane; li++) between.push(li);
    // Candidate runs: between two boxes of a column, or just above or below a column's boxes.
    const gaps = between.flatMap((li) => {
      const col = inLane(li).sort((p, q) => p.t - q.t);
      if (!col.length) return [];
      return [col[0].t - margin - 10, col.at(-1).b + margin + 10, ...col.slice(1).map((n, i) => (col[i].b + n.t) / 2)];
    });
    const cost = (y) => Math.abs(y - y1) + Math.abs(y - y2);
    let yc = [y1, y2, (y1 + y2) / 2, ...gaps].filter((y) => between.every((li) => free(y, li))).sort((p, q) => cost(p) - cost(q))[0];
    if (yc === undefined) {
      // Nothing free between the boxes: run above them, or below if that is clearly nearer.
      const up = minTop - lift - 10 * above;
      const down = maxBottom + lift + 10 * below;
      if (cost(up) <= cost(down) + 40) {
        yc = up;
        above++;
      } else {
        yc = down;
        below++;
      }
    }
    // Two lines through the same gap run side by side, not on top of each other.
    const span = (u) => u.a < to.lane && from.lane < u.b;
    const dir = yc < (y1 + y2) / 2 ? -1 : 1;
    while (runs.some((u) => span(u) && Math.abs(u.y - yc) < 6)) yc += 7 * dir;
    runs.push({ a: from.lane, b: to.lane, y: yc });
    const xa = lanes[from.lane + 1].l;
    const xb = lanes[to.lane - 1].r;
    if (orthogonal) return rightAngles([[x1,y1], ...elbow(x1,y1,xa,yc), [xb,yc], ...elbow(xb,yc,x2,y2)], { x: (xa + xb) / 2, y: yc }, yc);
    return { d: `M${x1},${y1} ${s(x1, y1, xa, yc)} L${xb},${yc} ${s(xb, yc, x2, y2)}`, label: { x: (xa + xb) / 2, y: yc }, y: yc };
  };
}

/** Everything upstream and downstream of a node, and which edges lie on those chains. */
export function chainOf(edges, id) {
  const up = new Set([id]);
  const down = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of edges) {
      if (up.has(e.to) && !up.has(e.from)) {
        up.add(e.from);
        grew = true;
      }
      if (down.has(e.from) && !down.has(e.to)) {
        down.add(e.to);
        grew = true;
      }
    }
  }
  return { nodes: new Set([...up, ...down]), lit: (e) => (up.has(e.from) && up.has(e.to)) || (down.has(e.from) && down.has(e.to)) };
}

/**
 * One connector as SVG: a gradient that fades in from the source (`c1`) to the target colour (`c2`),
 * a halo for when its chain is lit, an optional travelling bead, and the two ports.
 */
export function wireSvg({ id, d, x1, y1, x2, y2, from, to, cls = "", c1, c2, bead = false, delay = 0 }) {
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">
      <stop offset="0" style="stop-color:${c1};stop-opacity:.28"/><stop offset=".6" style="stop-color:${c2};stop-opacity:1"/>
    </linearGradient>
    <g class="wire ${cls}" data-from="${esc(from)}" data-to="${esc(to)}" style="--c:${c2};--c1:${c1};--delay:${delay}s">
      <path class="wire-halo" d="${d}"/>
      <path class="wire-line" d="${d}" stroke="url(#${id})"/>
      ${bead ? `<path class="wire-glow" d="${d}"/><path class="wire-bead" d="${d}"/>` : ""}
      <circle class="port-out" cx="${x1}" cy="${y1}" r="3"/>
      <circle class="port-ring" cx="${x2}" cy="${y2}" r="6.5"/>
      <circle class="port-in" cx="${x2}" cy="${y2}" r="3.25"/>
    </g>`;
}

/** Beads travel the whole line at any length: give each its line's length once it is in the page. */
export function measureBeads(svg) {
  for (const p of svg.querySelectorAll(".wire-bead, .wire-glow")) p.style.setProperty("--len", `${p.getTotalLength().toFixed(1)}px`);
}

/** The middle of a drawn line, for its label. */
export function midpoint(path) {
  const p = path.getPointAtLength(path.getTotalLength() / 2);
  return { x: p.x, y: p.y };
}

/** Labels (`{ x, y, text }`) that would overlap: the same words side by side show once, others are nudged apart. */
export function separate(labels, w = 72, h = 20) {
  const placed = [];
  for (const l of [...labels].sort((a, b) => a.y - b.y)) {
    if (placed.some((p) => p.text === l.text && Math.abs(p.x - l.x) < w / 2 && Math.abs(p.y - l.y) < h)) continue;
    for (const p of placed) if (Math.abs(p.x - l.x) < w && Math.abs(p.y - l.y) < h) l.y = p.y + h;
    placed.push(l);
  }
  return placed;
}

/** Light up the chain through a node (hover or keyboard focus); `null` clears it. */
export function lightChain(container, edges, id, nodeSelector, idOf) {
  if (!id) {
    container.classList.remove("focus");
    return;
  }
  const { nodes, lit } = chainOf(edges, id);
  container.classList.add("focus");
  for (const n of container.querySelectorAll(nodeSelector)) n.classList.toggle("lit", nodes.has(idOf(n)));
  for (const w of container.querySelectorAll("[data-from]")) w.classList.toggle("lit", lit({ from: w.dataset.from, to: w.dataset.to }));
}
