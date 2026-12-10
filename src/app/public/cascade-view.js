import { esc } from "/common.js";
import { fanPorts, lightChain, router, separate, wireSvg } from "/wires.js";

const COLORS = {
  deferral: ["var(--sv-warn-bg)", "var(--warn)"],
  writeup: ["var(--sv-warn-bg)", "var(--warn)"],
  system: ["var(--sv-bad-bg)", "var(--sv-bad)"],
  function: ["var(--sv-bad-bg)", "var(--sv-bad)"],
  melitem: ["var(--panel-2)", "var(--muted)"],
  capability: ["var(--sv-bad-bg)", "var(--sv-bad)"],
  other: ["var(--panel)", "var(--muted)"],
  ok: ["var(--sv-ok-bg)", "var(--sv-ok)"],
};

function wrap(text, max) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = "";
  for (const w of words) {
    if ((line + " " + w).trim().length > max && line) {
      lines.push(line);
      line = w;
    } else line = (line + " " + w).trim();
  }
  if (line) lines.push(line);
  return lines.slice(0, 2).map((l, i, all) => (i === 1 && lines.length > 2 ? `${l.slice(0, max - 1)}…` : l));
}

export function drawCascade(el, cascade) {
  const { nodes, edges } = cascade;
  if (nodes.length <= 1) {
    el.innerHTML = '<p class="sv-muted">No blocking cascade for this verdict.</p>';
    return;
  }
  // Layer = longest path from a source; the verdict always sits in the last column.
  // Bounded relaxation: even if the edges ever contained a loop, no layer can exceed the node count.
  const layer = new Map(nodes.map((n) => [n.id, 0]));
  const cap = nodes.length;
  for (let i = 0; i < nodes.length; i++) {
    for (const e of edges) if (e.to !== "VERDICT") layer.set(e.to, Math.min(cap, Math.max(layer.get(e.to) ?? 0, (layer.get(e.from) ?? 0) + 1)));
  }
  const maxLayer = Math.max(0, ...[...layer.entries()].filter(([id]) => id !== "VERDICT").map(([, l]) => l));
  layer.set("VERDICT", maxLayer + 1);
  // Dense columns: skip empty layers so the diagram never has gaps.
  const used = [...new Set(nodes.map((n) => layer.get(n.id)))].sort((x, y) => x - y);
  const columns = used.map((l) => nodes.filter((n) => layer.get(n.id) === l));
  const colOf = new Map(used.map((l, i) => [l, i]));
  for (const n of nodes) layer.set(n.id, colOf.get(layer.get(n.id)));
  const W = 188, H = 58, GX = 64, GY = 18, PAD = 16;
  const pos = new Map();
  const rows = Math.max(...columns.map((c) => c.length));
  const height = PAD * 2 + rows * H + (rows - 1) * GY;
  columns.forEach((col, ci) => {
    const colH = col.length * H + (col.length - 1) * GY;
    col.forEach((n, ri) => pos.set(n.id, { x: PAD + ci * (W + GX), y: (height - colH) / 2 + ri * (H + GY) }));
  });
  const width = PAD * 2 + columns.length * W + (columns.length - 1) * GX;
  const colorOf = (n) =>
    (n.kind === "verdict" ? (n.state === "ok" ? COLORS.ok : n.state === "hold" ? COLORS.deferral : COLORS.system) : COLORS[n.kind] ?? COLORS.other);
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Connectors: ports fan out along each box side; a line that skips a column routes around the boxes in it.
  const boxes = new Map([...pos].map(([id, p]) => [id, { lane: layer.get(id), l: p.x, r: p.x + W, t: p.y, b: p.y + H, cy: p.y + H / 2 }]));
  const lanes = columns.map((_, ci) => ({ l: PAD + ci * (W + GX), r: PAD + ci * (W + GX) + W }));
  const drawn = edges.filter((e) => boxes.has(e.from) && boxes.has(e.to));
  const ports = fanPorts(drawn, boxes, 10);
  const route = router(boxes, lanes, { lift: 14 });
  let top = 0;
  let bottom = height;
  const labels = [];
  const edgeSvg = drawn
    .map((e, i) => {
      const s = boxes.get(e.from), t = boxes.get(e.to);
      const { y1, y2 } = ports.get(e);
      const r = route(s, t, s.r, y1, t.l, y2);
      if (r.y !== null) {
        top = Math.min(top, r.y - 12);
        bottom = Math.max(bottom, r.y + 12);
      }
      const lx = r.label?.x ?? (s.r + t.l) / 2;
      const ly = (r.label?.y ?? (y1 + y2) / 2) - 6;
      if (e.label) labels.push({ x: lx, y: ly, text: e.label, e });
      return wireSvg({ id: `cw-${i}`, d: r.d, x1: s.r, y1, x2: t.l, y2, from: e.from, to: e.to, c1: colorOf(byId.get(e.from))[1], c2: colorOf(byId.get(e.to))[1] });
    })
    .join("");
  const labelSvg = separate(labels, 64, 13)
    .map(({ x, y, text, e }) => `<text class="elabel" data-from="${esc(e.from)}" data-to="${esc(e.to)}" x="${x}" y="${y}" text-anchor="middle" fill="var(--sv-muted)" font-size="10">${esc(text)}</text>`)
    .join("");
  const nodeSvg = nodes
    .map((n) => {
      const p = pos.get(n.id);
      const [fill, stroke] = colorOf(n);
      const lines = wrap(n.label, 26);
      const detail = wrap(n.detail, 30)[0] ?? "";
      const delay = (layer.get(n.id) ?? 0) * 0.35;
      return `<g class="cnode" tabindex="0" role="img" data-id="${esc(n.id)}"><g class="node" style="animation-delay:${delay}s"><title>${esc(n.id)}: ${esc(n.detail)}</title>
        <rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${n.kind === "verdict" ? 1.75 : 1}"/>
        ${lines.map((l, i) => `<text x="${p.x + 12}" y="${p.y + 19 + i * 15}" fill="var(--sv-ink)" font-size="12" font-weight="${n.kind === "verdict" ? 600 : 500}">${esc(l)}</text>`).join("")}
        <text x="${p.x + 12}" y="${p.y + H - 9}" fill="var(--sv-muted)" font-size="10">${esc(detail)}</text></g></g>`;
    })
    .join("");
  // Boxes first, wires on top: ports show as whole dots on the box edges, and no wire crosses a box.
  el.innerHTML = `<svg class="chain" width="${width}" height="${bottom - top}" viewBox="0 ${top} ${width} ${bottom - top}" role="group" aria-label="2D dispatch cascade">
    ${nodeSvg}${edgeSvg}${labelSvg}</svg>`;
  const svg = el.querySelector("svg");
  for (const g of svg.querySelectorAll(".cnode")) {
    g.addEventListener("pointerenter", () => lightChain(svg, drawn, g.dataset.id, ".cnode", (x) => x.dataset.id));
    g.addEventListener("pointerleave", () => lightChain(svg, drawn, null));
    g.addEventListener("focus", () => lightChain(svg, drawn, g.dataset.id, ".cnode", (node) => node.dataset.id));
    g.addEventListener("blur", () => lightChain(svg, drawn, null));
  }
}
