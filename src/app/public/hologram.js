// Orthographic hologram, shared by Summary and Rehearse.
import { aircraftMesh } from "./aircraft-mesh.js";

const TAU = Math.PI * 2;
const START_ANGLE = Math.PI / 3;
const ELEVATION = Math.atan(1 / Math.sqrt(2));
const TURN_RATE = TAU / 24_000;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const detailInk = { glass: "#45494d", window: "#666a6e", seam: "#76767666", stripe: "#76767655" };
const wireStyles = [
  [.6, "rgb(69 73 77 / .13)"],   // Far-side construction lines
  [.75, "rgb(69 73 77 / .32)"],  // Near-side construction lines
  [.95, "rgb(69 73 77 / .55)"],  // Panel breaks and airfoil edges
  [1.2, "rgb(30 33 36 / .78)"],  // Silhouette
];

function meshEdges(faces) {
  const byVertices = new Map();
  const vertexKey = (point) => point.map((n) => Math.round(n * 100_000)).join(",");
  for (const [index, face] of faces.entries()) {
    face.points.forEach((from, i) => {
      const to = face.points[(i + 1) % face.points.length];
      const a = vertexKey(from);
      const b = vertexKey(to);
      if (a === b) return;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const edge = byVertices.get(key);
      if (edge) edge.panels.push(index);
      else byVertices.set(key, { from, to, panels: [index] });
    });
  }
  return Array.from(byVertices.values(), ({ from, to, panels }) => {
    const first = faces[panels[0]];
    const seam = panels.length === 1 || panels.some((i) => {
      const other = faces[i];
      return other.material !== first.material || dot(first.normal, other.normal) < .86;
    });
    // The dense cabin mesh supports individual windows. Show every fourth cabin ring
    // and every third stringer, keeping silhouettes and material boundaries at full detail.
    let construction = true;
    if (first.material === "body" && Math.abs(from[0]) < 14 && Math.abs(to[0]) < 14) {
      const ring = Math.abs(from[0] - to[0]) < .001;
      const station = Math.round((from[0] + 11.4) / 1.08);
      const stringer = Math.round(Math.atan2(from[2] / 1.84, from[1] / 1.94) * 24 / TAU);
      construction = ring ? station % 4 === 0 : stringer % 3 === 0;
    }
    if (first.material === "fairing") construction = false;
    return { from, to, panels, seam, construction };
  });
}

const edgesByMesh = new WeakMap();
export const limitElevation = (angle) => Math.max(-Math.PI / 2, Math.min(Math.PI / 2, angle));

// ---------- where systems live ----------

const P = {
  tail: [-18.6, 0.2, 0],
  cockpit: [16.4, 0.9, 0],
  nose: [18.6, 0, 0],
  avionics: [14, -1.2, 0],
  cabinFwd: [8, 1.2, 0],
  cabinAft: [-8, 1.2, 0],
  aft: [-12, 0.2, 0],
  wingRoot: [-0.8, -1.3, 0],
  engine: (s) => [2.2, -2.3, 5.6 * s],
  engineAft: (s) => [-0.5, -2.3, 5.6 * s],
  engineInlet: (s) => [4.6, -2.3, 5.6 * s],
  pylon: (s) => [1.6, -1.5, 5.6 * s],
  ctrTank: (s) => [-0.8, -1.4, 1.2 * s],
  wingTank: (s) => [-4, -0.7, 9 * s],
  wingLE: (s) => [-1.5, -0.6, 10 * s],
  wingTip: (s) => [-7.3, 0.4, 17 * s],
  pack: (s) => [0.6, -1.8, 0.9 * s],
  mainGear: (s) => [-2.2, -2.1, 2.6 * s],
  wheelWell: (s) => [-2.2, -1.6, 1.3 * s],
};
const calloutClearance = [P.nose, P.cockpit, [-17.6, 7.25, 0], ...[-1, 1].flatMap((s) => [P.engineInlet(s), P.wingTip(s)])];

/** -1 left, +1 right, 0 centre, from a code like "IDG-1", "PACK-R", "FUEL-CTR-L", "28-21-01#2", "HYD-B". */
export function sideOf(code) {
  const c = String(code).toUpperCase();
  if (/(^|[-_])(L|LEFT)\d?$|-L-|LEFT/.test(c) || /(ENG|GEN|IDG|TR|REV|PACK|DUCT|XPDR|ADIRU|AP|BLEED)-?1\b|#1$|HYD-(A|G)\b|AP-A\b/.test(c)) return -1;
  if (/(^|[-_])(R|RIGHT)\d?$|-R-|RIGHT/.test(c) || /(ENG|GEN|IDG|TR|REV|PACK|DUCT|XPDR|ADIRU|AP|BLEED)-?2\b|#2$|HYD-(B|Y)\b|AP-B\b/.test(c)) return 1;
  return 0;
}

/** The point on the airframe for a system, from its code and ATA chapter. */
export function zoneFor(code = "", ata = "") {
  const c = code.toUpperCase();
  const ch = String(ata).slice(0, 2);
  const s = sideOf(c) || 1;
  if (ch === "49" || /APU/.test(c)) return P.tail;
  if (ch === "24") return /GEN|IDG/.test(c) ? P.engine(s) : P.avionics;
  if (ch === "28") return /CTR|CENTER|CENTRE/.test(c) ? P.ctrTank(sideOf(c) || 1) : P.wingTank(s);
  if (ch === "36") return /ENG/.test(c) ? P.pylon(s) : P.wingRoot;
  if (ch === "21") return /PACK/.test(c) ? P.pack(s) : P.aft;
  if (ch === "29") return P.wheelWell(s);
  if (ch === "78" || (Number(ch) >= 71 && Number(ch) <= 80)) return /REV|TR/.test(c) ? P.engineAft(s) : P.engine(s);
  if (ch === "30") return /WING/.test(c) ? P.wingLE(s) : /ENG/.test(c) ? P.engineInlet(s) : P.cockpit;
  if (ch === "32") return P.mainGear(s);
  if (ch === "33") return P.wingTip(s);
  if (ch === "34" && /RADAR|WX/.test(c)) return P.nose;
  if (["22", "23", "31", "34", "45", "46"].includes(ch)) return P.cockpit;
  if (["25", "35", "38", "44"].includes(ch)) return P.cabinAft;
  if (ch === "26") return P.engine(s);
  if (ch === "27") return P.wingTip(s);
  if (ch === "52") return P.cabinFwd;
  return P.cabinFwd;
}

// ---------- drawing ----------

function path(ctx, points) {
  const first = points[0];
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
}

function drawFlightDeck(ctx, width, height, scale, showGrid) {
  const center = { x: width / 2, y: height * (showGrid ? .94 : .88) };
  ctx.save();
  if (showGrid) {
    const horizon = height * .67;
    const vanishingY = height * .23;
    const spacing = scale * 5;
    const nearToFar = (horizon - vanishingY) / (height - vanishingY);
    ctx.fillStyle = "rgb(118 118 118 / .035)";
    ctx.fillRect(0, horizon, width, height - horizon);
    ctx.beginPath();
    for (let x = 0; x <= width / 2 / nearToFar + spacing; x += spacing) {
      for (const side of [-1, 1]) {
        ctx.moveTo(center.x + side * x * nearToFar, horizon);
        ctx.lineTo(center.x + side * x, height);
      }
    }
    for (let i = 0; i < 6; i++) {
      const y = horizon + (height - horizon) * (i / 5) ** 1.65;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.strokeStyle = "rgb(118 118 118 / .16)";
    ctx.lineWidth = .75;
    ctx.stroke();
  }
  ctx.translate(center.x, center.y);
  ctx.scale(1, .13);
  const radius = 21 * scale;
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
  glow.addColorStop(0, "rgb(69 73 77 / .22)");
  glow.addColorStop(.72, "rgb(69 73 77 / .10)");
  glow.addColorStop(1, "rgb(69 73 77 / 0)");
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, TAU);
  ctx.fillStyle = glow;
  ctx.fill();
  ctx.restore();
  if (!showGrid) return;
  ctx.beginPath();
  ctx.ellipse(center.x, center.y, radius * .69, radius * .085, 0, 0, TAU);
  ctx.strokeStyle = "rgb(69 73 77 / .26)";
  ctx.lineWidth = .8;
  ctx.stroke();
}

// The same aircraft-local projection is used for wire edges, system pins and hit testing.
export function flightProjection(cx, cy, scale, heading, elevation, pitch, bank = 0) {
  const ch = Math.cos(heading), sh = Math.sin(heading);
  const ce = Math.cos(elevation), se = Math.sin(elevation);
  const cp = Math.cos(pitch), sp = Math.sin(pitch), cb = Math.cos(bank), sb = Math.sin(bank);
  const depthAlong = sh * ce * cp + se * sp;
  const depthUp = -sh * ce * sp + se * cp;
  const camera = [depthAlong, depthUp * cb + ch * ce * sb, ch * ce * cb - depthUp * sb];
  const cache = new Map();
  function project(point) {
    const cached = cache.get(point);
    if (cached) return cached;
    const [x, y, z] = point;
    const up = y * cb - z * sb;
    const across = y * sb + z * cb;
    const along = x * cp - up * sp;
    const forward = along * sh + across * ch;
    const view = {
      x: cx + (along * ch - across * sh) * scale,
      y: cy + (forward * se - (x * sp + up * cp) * ce) * scale,
      depth: dot(point, camera),
    };
    cache.set(point, view);
    return view;
  }
  return { project, camera };
}

export function drawAircraftWireframe(ctx, { project, camera }, mesh, lineScale = 1) {
  if (!edgesByMesh.has(mesh)) edgesByMesh.set(mesh, meshEdges(mesh));
  const facing = mesh.map((face) => dot(face.normal, camera) > 0);
  // A silver skin gives the silhouette volume while the fine lines show its construction.
  ctx.beginPath();
  for (const [i, face] of mesh.entries()) {
    if (facing[i]) path(ctx, face.points.map(project));
  }
  ctx.fillStyle = "rgb(134 139 144 / .18)";
  ctx.fill();
  for (const material of ["intake", "fan"]) {
    ctx.beginPath();
    for (const [i, face] of mesh.entries()) {
      if (facing[i] && face.material === material) path(ctx, face.points.map(project));
    }
    ctx.fillStyle = material === "intake" ? "rgb(69 73 77 / .6)" : "rgb(225 225 225 / .75)";
    ctx.fill();
  }
  const bands = wireStyles.map(() => []);
  for (const edge of edgesByMesh.get(mesh)) {
    const front = edge.panels.reduce((count, i) => count + Number(facing[i]), 0);
    const silhouette = front > 0 && front < edge.panels.length;
    if (!silhouette && !edge.seam && !edge.construction) continue;
    bands[silhouette ? 3 : front && edge.seam ? 2 : front ? 1 : 0].push(edge);
  }
  ctx.lineCap = "round";
  for (const [i, band] of bands.entries()) {
    ctx.beginPath();
    for (const edge of band) {
      const a = project(edge.from);
      const b = project(edge.to);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.lineWidth = wireStyles[i][0] * lineScale;
    ctx.strokeStyle = wireStyles[i][1];
    ctx.stroke();
  }
  for (const [i, face] of mesh.entries()) {
    if (!facing[i] || !face.details.length) continue;
    for (const detail of face.details) {
      ctx.beginPath();
      path(ctx, detail.points.map(project));
      ctx.fillStyle = detailInk[detail.material];
      ctx.fill();
    }
  }
  return facing;
}

// Interpolate the visible surface depth at an anchor to distinguish hidden systems from exposed ones.
function depthAt(point, points) {
  const a = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const b = points[i];
    const c = points[i + 1];
    const area = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if (Math.abs(area) < .001) continue;
    const u = ((b.y - c.y) * (point.x - c.x) + (c.x - b.x) * (point.y - c.y)) / area;
    const v = ((c.y - a.y) * (point.x - c.x) + (a.x - c.x) * (point.y - c.y)) / area;
    const w = 1 - u - v;
    if (u >= 0 && v >= 0 && w >= 0) return u * a.depth + v * b.depth + w * c.depth;
  }
  return -Infinity;
}

function drawMark(ctx, { x, y, behind }, state, color, active) {
  const radius = active ? 7 : 5.5;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = behind && !active ? .65 : 1;
  ctx.beginPath();
  if (state === "deferred") {
    ctx.moveTo(0, -radius - 1);
    ctx.lineTo(radius + 1, 0);
    ctx.lineTo(0, radius + 1);
    ctx.lineTo(-radius - 1, 0);
    ctx.closePath();
  } else ctx.arc(0, 0, radius, 0, TAU);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  if (state === "fixed") {
    ctx.beginPath();
    ctx.moveTo(-2.5, .1);
    ctx.lineTo(-.7, 1.9);
    ctx.lineTo(2.8, -1.8);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.2;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Mount the rotating hologram. Rehearse also supports direct rotation and reports the projected
 * defect anchors to its HTML callouts.
 */
export function mountHologram(el, defects, { onPick, interactive = true, onFrame, model, showGrid = true } = {}) {
  const canvas = document.createElement("canvas");
  canvas.className = "holo-canvas";
  canvas.setAttribute("role", "img");
  const tip = document.createElement("div");
  tip.className = "holo-tip";
  tip.hidden = true;
  el.replaceChildren(canvas, tip);
  const ctx = canvas.getContext("2d");
  const mesh = aircraftMesh(model);
  const anchor = (p) => /737|B738/i.test(model) && Math.abs(p[2]) === 5.6
    ? [p[0], p[1] + .3, Math.sign(p[2]) * 4.83] : p;
  const clearance = calloutClearance.map(anchor);
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let marks = [];
  let angle = START_ANGLE;
  let elevation = ELEVATION;
  let flightPhase = 0;
  let width = 0;
  let height = 0;
  let colors;
  let hover = null;
  let drag = null;
  let visible = false;
  let request = 0;
  let lastTurn = 0;

  function setDefects(list) {
    const seen = new Map();
    marks = (list ?? []).map((d) => {
      const p = anchor(zoneFor(d.system, d.ata));
      const key = p.join(",");
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      return { d, p: [p[0] - n * 1.2, p[1] + n * .6, p[2]], screen: null };
    });
    hover = null;
    tip.hidden = true;
    const labels = marks.map(({ d }) => {
      const status = d.state === "fixed" ? "fixed" : d.state === "deferred" ? "deferred" : "fault";
      return `${d.systemName || d.system} (${status})`;
    });
    const description = labels.length ? `Aircraft systems: ${labels.join(", ")}.` : "Aircraft view. No faults.";
    canvas.setAttribute("aria-label", interactive ? `${model ?? "Aircraft"}. ${description} Drag or use the arrow keys to orbit horizontally and vertically. Home restores the initial view.` : description);
  }

  function draw() {
    if (!ctx || !width || !height) return;
    const verticalSpan = Math.max(34, 43 * Math.abs(Math.sin(elevation)) + 9 * Math.cos(elevation));
    const scale = Math.min(width / 43, height / verticalSpan);
    const lift = Math.sin(flightPhase) * scale * .48;
    const bank = Math.sin(flightPhase) * .045;
    const centerY = height * .51 + 2 * scale * Math.cos(elevation);
    const view = flightProjection(width / 2, centerY - lift, scale, angle, elevation, .065, bank);
    const { project } = view;
    ctx.clearRect(0, 0, width, height);
    drawFlightDeck(ctx, width, height, scale, showGrid);
    const facing = drawAircraftWireframe(ctx, view, mesh);
    const panels = marks.length ? mesh.flatMap((face, i) => facing[i] ? [face.points.map(project)] : []) : [];

    for (const mark of marks) {
      const point = project(mark.p);
      const behind = panels.some((points) => depthAt(point, points) > point.depth + 2.6);
      mark.screen = { ...point, behind };
      drawMark(ctx, mark.screen, mark.d.state, colors[mark.d.state] ?? colors.open, mark === hover);
    }
    if (onFrame) onFrame(marks.map(({ d, screen }) => ({ id: d.id, ...screen })), clearance.map(project));
  }

  function resize() {
    const size = el.getBoundingClientRect();
    if (size.width <= 0) return;
    width = size.width;
    height = el.dataset.fill ? size.height : Math.max(180, Math.round(width * .65));
    if (height <= 0 || !ctx) return;
    const style = getComputedStyle(el);
    colors = {
      open: style.getPropertyValue("--sv-bad").trim() || "#d0302a",
      fixed: style.getPropertyValue("--sv-ok").trim() || "#2b5945",
      deferred: style.getPropertyValue("--sv-warn").trim() || "#94640f",
    };
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.style.height = `${height}px`;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function schedule() {
    if (motion.matches || !visible || document.hidden || hover || drag || canvas.matches(":focus-visible")) {
      cancelAnimationFrame(request);
      request = 0;
      lastTurn = 0;
    } else if (!request) request = requestAnimationFrame(turn);
  }

  function turn(time) {
    request = 0;
    if (time - lastTurn >= 32) {
      if (lastTurn) {
        const turn = Math.min(time - lastTurn, 64) * TURN_RATE;
        angle = (angle + turn) % TAU;
        flightPhase = (flightPhase + 3 * turn) % TAU;
      }
      lastTurn = time;
      draw();
    }
    schedule();
  }

  function pickAt(event) {
    const bounds = canvas.getBoundingClientRect();
    let best = null;
    let distance = 14;
    for (const mark of marks) {
      if (!mark.screen) continue;
      const d = Math.hypot(mark.screen.x - (event.clientX - bounds.left), mark.screen.y - (event.clientY - bounds.top));
      if (d >= distance) continue;
      best = mark;
      distance = d;
    }
    return best;
  }

  if (interactive) {
    canvas.tabIndex = 0;
    canvas.style.touchAction = "none";
    canvas.style.cursor = "grab";
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, angle, elevation };
      canvas.setPointerCapture(event.pointerId);
      canvas.style.cursor = "grabbing";
      hover = null;
      tip.hidden = true;
      draw();
      schedule();
    });
    canvas.addEventListener("lostpointercapture", (event) => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      canvas.style.cursor = "grab";
      schedule();
    });
    canvas.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Home") {
        angle = START_ANGLE;
        elevation = ELEVATION;
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        elevation = limitElevation(elevation + (event.key === "ArrowUp" ? .15 : -.15));
      } else angle += event.key === "ArrowLeft" ? -.15 : .15;
      hover = null;
      tip.hidden = true;
      draw();
      schedule();
    });
    canvas.addEventListener("focus", schedule);
    canvas.addEventListener("blur", schedule);
  }

  canvas.addEventListener("pointermove", (event) => {
    if (drag?.id === event.pointerId) {
      angle = drag.angle + (event.clientX - drag.x) * .01;
      elevation = limitElevation(drag.elevation + (event.clientY - drag.y) * .01);
      draw();
      return;
    }
    if (drag || event.pointerType === "touch") return;
    const hit = pickAt(event);
    if (hit === hover) return;
    hover = hit;
    if (hit?.d.plain) {
      tip.hidden = false;
      tip.textContent = hit.d.plain;
      tip.style.left = `${Math.max(0, Math.min(hit.screen.x + 14, width - tip.offsetWidth))}px`;
      tip.style.top = `${Math.max(0, hit.screen.y - tip.offsetHeight - 10)}px`;
    } else tip.hidden = true;
    if (onPick) canvas.style.cursor = hit ? "pointer" : interactive ? "grab" : "default";
    draw();
    schedule();
  });
  canvas.addEventListener("pointerleave", () => {
    if (!hover) return;
    hover = null;
    tip.hidden = true;
    draw();
    schedule();
  });
  if (onPick) canvas.addEventListener("click", (event) => {
    const mark = pickAt(event);
    if (mark) onPick(mark.d);
  });

  const ro = new ResizeObserver(resize);
  const io = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    schedule();
  });
  setDefects(defects);
  resize();
  ro.observe(el);
  io.observe(el);
  schedule();
  motion.addEventListener("change", schedule);
  document.addEventListener("visibilitychange", schedule);

  return {
    update(list) {
      setDefects(list);
      draw();
      schedule();
    },
    destroy() {
      cancelAnimationFrame(request);
      ro.disconnect();
      io.disconnect();
      motion.removeEventListener("change", schedule);
      document.removeEventListener("visibilitychange", schedule);
    },
  };
}
