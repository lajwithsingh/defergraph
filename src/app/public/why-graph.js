import { esc } from "/common.js";
import { chainOf, fanPorts, router } from "/wires.js";
import { whyAircraftModel, whyModel } from "/why-models.js";
import { flightProjection, limitElevation } from "/hologram.js";

const START_YAW = Math.PI / 5;
const START_TILT = Math.atan(1 / Math.sqrt(2));
const JET_SCALE = 4.75;
const LIGHT = [-.37, .86, .34];
const jetHeight = (verdict) => verdict === "GO" ? 62 : 4.6 * JET_SCALE;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
export const whyCamera = () => ({
  yaw: START_YAW, tilt: START_TILT, panX: 0, panY: 0, zoom: 1, positions: new Map(),
  aircraftYaw: 0, aircraftTilt: 0,
});

export const whyZoomHtml = `<div class="seg why-zoom" role="group" aria-label="Graph zoom">
  <button type="button" data-zoom-out aria-label="Zoom out" title="Zoom out">−</button>
  <output class="why-scale" aria-label="Zoom level">100%</output>
  <button type="button" data-zoom-in aria-label="Zoom in" title="Zoom in">+</button>
</div>`;

/** Order boxes in each lane so arrows cross as little as possible. */
export function layoutWhyLanes(graph, base = graph) {
  // Keep the columns and the order of broken parts from the real aircraft, so a what-if never reshuffles the picture.
  const baseOrder = new Map(base.nodes.map((n, i) => [n.id, i]));
  const lanes = graph.lanes.filter((l) => graph.nodes.some((n) => n.lane === l.id) || base.nodes.some((n) => n.lane === l.id));
  const cols = lanes.map((l) => graph.nodes.filter((n) => n.lane === l.id));
  cols[0]?.sort((a, b) => (baseOrder.get(a.id) ?? 99) - (baseOrder.get(b.id) ?? 99));
  const pos = new Map();
  cols.forEach((c) => c.forEach((n, i) => pos.set(n.id, i)));
  for (let pass = 0; pass < 3; pass++) {
    cols.forEach((c, ci) => {
      if (ci === 0) return;
      const score = (n) => {
        const ins = graph.edges.filter((e) => e.to === n.id && pos.has(e.from)).map((e) => pos.get(e.from));
        return ins.length ? ins.reduce((a, b) => a + b, 0) / ins.length : 99;
      };
      c.sort((a, b) => score(a) - score(b) || (a.tone === "ok") - (b.tone === "ok"));
      c.forEach((n, i) => pos.set(n.id, i));
    });
  }
  return lanes.map((l, i) => ({ ...l, nodes: cols[i] }));
}

function labelFor(node, verdict) {
  if (node.lane === "answer") return verdict === "GO" ? "Can go" : verdict === "HOLD" ? "Hold" : "Can’t go";
  if (node.lane === "rule") return node.title.replace(/^Rulebook item /, "MEL ");
  if (node.id === "KNOWN_ICING") return "Icing protection";
  if (node.lane === "need") return node.id.split("/").at(-1).replaceAll("_", " ");
  return node.title;
}

export function whyGraphHtml(lanes, selected, verdict, { helpId = "why-camera-help", detailId = "sv-why-detail" } = {}) {
  return `<div class="sv-graph" tabindex="0" role="group" aria-label="3D flight dependency graph" aria-describedby="${esc(helpId)}">
    <canvas aria-hidden="true"></canvas>
    <canvas class="why-jet" data-flying="${verdict === "GO"}" aria-hidden="true"></canvas>
    <canvas class="why-foreground" aria-hidden="true"></canvas>
    ${lanes.flatMap((l) => l.nodes).map((n) => `<button type="button" class="why-label tone-${esc(n.tone)}"
      data-node="${esc(n.id)}" data-lane="${esc(n.lane)}" aria-pressed="${n.id === selected}" aria-controls="${esc(detailId)}" aria-label="${esc(n.title)}">${esc(labelFor(n, verdict))}</button>`).join("")}
  </div>`;
}

function place(box, x, z) {
  Object.assign(box, {
    x, z, cy: z, l: x - box.halfW, r: x + box.halfW,
    t: z - box.halfD, b: z + box.halfD,
  });
}

function layout(lanes, verdict, positions) {
  const boxes = new Map(), rows = Math.max(1, ...lanes.map((l) => l.nodes.length));
  let left = -84;
  const zones = lanes.map(({ id, nodes, title }, lane) => {
    const halfWidth = id === "answer" ? 109 : 84;
    const x = left + halfWidth, first = (rows - nodes.length) * 72;
    left = x + halfWidth + 22;
    nodes.forEach((node, i) => {
      const z = first + i * 144;
      const plane = node.lane === "answer", halfW = plane ? 96 : 45, halfD = plane ? 87 : 32;
      const faces = plane ? [] : whyModel(node);
      const ys = faces.map((f) => Math.max(...f.points.map((p) => p[1])));
      const top = plane ? jetHeight(verdict) + JET_SCALE * 8 : Math.max(4, ...ys);
      const box = { node, originX: x, originZ: z, halfW, halfD, lane, faces, top };
      const offset = positions.get(node.id);
      place(box, x + (offset?.x ?? 0), z + (offset?.z ?? 0));
      boxes.set(node.id, box);
    });
    return { title, l:x-halfWidth, r:x+halfWidth, t:first-78, b:first+(nodes.length-1)*144+76 };
  });
  const grid = { l: -110, r: left + 4, t: -140, b: (rows - 1) * 144 + 140 };
  return { boxes, zones, grid };
}

function routeTracks(boxes, zones, grid, edges) {
  const links = edges.filter((e) => boxes.has(e.from) && boxes.has(e.to));
  const portSpacing = 18;
  const ports = fanPorts(links, boxes, portSpacing), route = router(boxes,zones,{orthogonal:true,margin:14});
  const counts = { from: new Map(), to: new Map() };
  for (const edge of links) {
    for (const end of ["from", "to"]) counts[end].set(edge[end], (counts[end].get(edge[end]) ?? 0) + 1);
  }
  function portWidth(box, count) {
    return count === 1 ? 14 : Math.max(2, Math.min(portSpacing, (box.b - box.t - 16) / (count - 1)) * .48);
  }
  return links.map((edge, i) => {
    const a = boxes.get(edge.from), b = boxes.get(edge.to);
    const {y1, y2} = ports.get(edge);
    let points;
    if (a.lane < b.lane) points = route(a,b,a.r,y1,b.l,y2).points;
    else if (a.lane === b.lane) {
      const side = Math.max(a.r,b.r) + 14 + i%3*6;
      points = [[a.r,y1],[side,y1],[side,y2],[b.r,y2]];
    } else {
      const back = grid.t+10+i%3*6;
      points = [[a.l,y1],[a.l-12,y1],[a.l-12,back],[b.r+12,back],[b.r+12,y2],[b.r,y2]];
    }
    const width = Math.min(portWidth(a, counts.from.get(edge.from)), portWidth(b, counts.to.get(edge.to)));
    return { edge, width, points: points.filter((p,j) => !j || p[0] !== points[j-1][0] || p[1] !== points[j-1][1]) };
  });
}

function drawPath(ctx, points, closed = false) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (let i=1; i<points.length; i++) ctx.lineTo(...points[i]);
  if (closed) ctx.closePath();
}

// Draw the shaft and head in floor coordinates so their width and direction follow the grid at every angle.
function drawRibbon(ctx, { edge, points, width }, colors, project, scale, mono) {
  if (points.length < 2) return;
  const tip = points.at(-1), previous = points.at(-2);
  const dx = tip[0] - previous[0], dz = tip[1] - previous[1];
  const length = Math.hypot(dx, dz);
  const ux = dx / length, uz = dz / length;
  const head = Math.min(length * .8, width * 2.1);
  const base = [tip[0] - head * ux, tip[1] - head * uz];
  const shaft = [...points.slice(0, -1), base];
  const color = colors[edge.tone];
  ctx.save();
  ctx.lineJoin = "bevel";
  ctx.lineCap = "butt";
  drawPath(ctx, shaft);
  ctx.strokeStyle = colors.sheet;
  ctx.lineWidth = width + 2;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  if (edge.tone === "warn") ctx.setLineDash([1.7 * width, .65 * width]);
  ctx.stroke();
  const wing = Math.min(width * 1.12, length * .72);
  drawPath(ctx, [tip, [base[0] - uz * wing, base[1] + ux * wing], [base[0] + uz * wing, base[1] - ux * wing]], true);
  ctx.fillStyle = color;
  ctx.fill();

  // Put the relationship on the longest straight run when it can be read at this zoom.
  if (edge.label && edge.tone !== "warn" && width * scale >= 11) {
    const fontSize = width * .76;
    ctx.font = `500 ${fontSize}px ${mono}`;
    let longest = ctx.measureText(edge.label).width + 2 * width;
    let segment;
    for (let i = 1; i < shaft.length; i++) {
      const a = shaft[i - 1], b = shaft[i];
      const run = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (run >= longest) {
        longest = run;
        segment = [a, b];
      }
    }
    if (segment) {
      let [a, b] = segment;
      if (project(...a)[0] > project(...b)[0]) [a, b] = [b, a];
      ctx.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      ctx.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
      ctx.fillStyle = colors.paper;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(edge.label, 0, 0);
    }
  }
  ctx.restore();
}

// These values describe reflectance under a fixed light. All surfaces use the sheet's paper and ink.
const reflectance = { paper:1, body:.98, shell:.91, wing:.91, edge:.72, control:.83, nacelle:.94,
  metal:.65, lip:.79, intake:.17, ink:.1, rubber:.13, fan:.58, glass:.24, window:.32, seam:.72,
  stripe:.59, print:.49, runway:.54 };
function materials(paper, ink) {
  const rgb = (hex) => [1,3,5].map((i) => parseInt(hex.slice(i,i+2),16));
  const light = rgb(paper), dark = rgb(ink), cache = new Map();
  return (material, illumination) => {
    const shade = Math.round(clamp((reflectance[material] ?? .9) * illumination, 0, 1) * 100);
    if (!cache.has(shade)) cache.set(shade, `rgb(${dark.map((v,i) => Math.round(v+(light[i]-v)*shade/100)).join(",")})`);
    return cache.get(shade);
  };
}

function drawModel(ctx, faces, project, eye, paint, scale, light = LIGHT) {
  const visible = faces.filter((f) => dot(f.normal,eye) > .001)
    .map((f) => ({ f, depth:dot(f.center,eye) })).sort((a,b) => a.depth-b.depth);
  for (const {f} of visible) {
    const illumination = .82 + .18 * dot(f.normal, light);
    ctx.fillStyle = paint(f.material,illumination);
    drawPath(ctx,f.points.map(project),true);
    ctx.fill();
    ctx.strokeStyle = f.outline ? paint("metal",.96) : ctx.fillStyle;
    ctx.lineWidth = f.outline ? clamp(scale*.65,.4,1) : .45;
    ctx.stroke();
    for (const detail of f.details) {
      ctx.fillStyle = paint(detail.material,illumination);
      drawPath(ctx,detail.points.map(project),true);
      ctx.fill();
    }
  }
}

/** Render in world coordinates and keep the HTML labels and the evidence selector keyboard-accessible. */
export function mountWhyGraph(host, lanes, edges, verdict, camera, selected, onSelect, model) {
  const graph = host.querySelector(".sv-graph");
  const ground = graph.querySelector("canvas").getContext("2d");
  const foreground = graph.querySelector(".why-foreground").getContext("2d");
  const jet = graph.querySelector(".why-jet");
  const aircraft = jet.getContext("2d");
  const mesh = whyAircraftModel(model, verdict !== "GO");
  const labels = new Map([...graph.querySelectorAll("[data-node]")].map((b) => [b.dataset.node,b]));
  for (const [id, button] of labels) button.setAttribute("aria-pressed", String(id === selected));
  const { boxes, zones, grid } = layout(lanes, verdict, camera.positions);
  let tracks = routeTracks(boxes, zones, grid, edges);
  const style = getComputedStyle(host);
  const token = (name) => style.getPropertyValue(name).trim();
  const colors = { paper:token("--bg"), sheet:token("--sv-card"), inset:token("--sv-fill"), grid:token("--line"), metal:token("--silver"),
    ink:token("--text"), muted:token("--muted"), ok:token("--go"), fixed:token("--go"), bad:token("--nogo"), warn:token("--warn") };
  const paint = materials(colors.paper,colors.ink);
  const tints = { ok: token("--sv-ok-bg"), fixed: token("--sv-ok-bg"), bad: token("--sv-bad-bg"), warn: token("--sv-warn-bg") };
  const mono = token("--font-mono");
  const zoomOut = host.querySelector("[data-zoom-out]"), zoomIn = host.querySelector("[data-zoom-in]");
  const readout = host.querySelector(".why-scale");
  const midX = (grid.l+grid.r)/2, midZ = (grid.t+grid.b)/2;
  const pointers = new Map();
  let frame = 0, moved = false, panDrag = false, width = 0, height = 0, hits = [], active = selected, chain = null;
  let draggedBox = null, turningAircraft = false, pixelsPerUnit = 1;
  function moveItem(box, dx, dy) {
    const zone = zones[box.lane];
    const across = dx / pixelsPerUnit;
    const along = dy / (pixelsPerUnit * Math.sin(camera.tilt));
    const co = Math.cos(camera.yaw), si = Math.sin(camera.yaw);
    const x = clamp(box.x + across * co + along * si, zone.l + box.halfW, zone.r - box.halfW);
    let near = grid.t + box.halfD + 30, far = grid.b - box.halfD - 24;
    for (const other of boxes.values()) {
      if (other === box || other.lane !== box.lane) continue;
      if (other.z < box.z) near = Math.max(near, other.b + box.halfD + 10);
      else far = Math.min(far, other.t - box.halfD - 10);
    }
    const z = clamp(box.z - across * si + along * co, near, far);
    place(box, x, z);
    camera.positions.set(box.node.id, { x: x - box.originX, z: z - box.originZ });
    tracks = routeTracks(boxes, zones, grid, edges);
    redraw();
  }
  function redraw() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function highlight(id) {
    chain = id ? chainOf(edges,id) : null;
    redraw();
  }
  function draw() {
    frame = 0;
    width = graph.clientWidth;
    height = graph.clientHeight;
    if (!width || !height || !ground || !foreground || !aircraft) return;
    const dpr = Math.min(2,devicePixelRatio || 1);
    const w = Math.round(width*dpr), h = Math.round(height*dpr);
    for (const layer of [ground, foreground]) {
      if (layer.canvas.width !== w || layer.canvas.height !== h) {
        layer.canvas.width = w;
        layer.canvas.height = h;
      }
      layer.setTransform(dpr, 0, 0, dpr, 0, 0);
      layer.clearRect(0, 0, width, height);
      layer.lineJoin = "round";
      layer.lineCap = "round";
    }
    let ctx = ground;
    const co = Math.cos(camera.yaw), si = Math.sin(camera.yaw);
    const ct = Math.cos(camera.tilt), st = Math.sin(camera.tilt);
    const eye = [si*ct,st,co*ct];
    const bw = grid.r-grid.l, bd = grid.b-grid.t;
    const fit = Math.min((width-24)/(bw*Math.cos(START_YAW)+bd*Math.sin(START_YAW)),
      (height-50)/((bw*Math.sin(START_YAW)+bd*Math.cos(START_YAW))*Math.sin(START_TILT)+40), 2);
    const scale = Math.max(.05,fit)*camera.zoom;
    pixelsPerUnit = scale;
    const project = (x,y,z) => [
      width*(.5+camera.panX) + ((x-midX)*co-(z-midZ)*si)*scale,
      height*(.51+camera.panY) + (((x-midX)*si+(z-midZ)*co)*st-y*ct)*scale,
    ];
    const floor = (l,r,t,b,y=0) => [project(l,y,t),project(r,y,t),project(r,y,b),project(l,y,b)];
    const line = (points,color,weight) => { drawPath(ctx,points); ctx.strokeStyle = color; ctx.lineWidth = weight; ctx.stroke(); };
    const area = (points,fill,border,weight=.85) => {
      drawPath(ctx,points,true); ctx.fillStyle = fill; ctx.fill();
      if (border) { ctx.strokeStyle = border; ctx.lineWidth = weight; ctx.stroke(); }
    };
    area(floor(grid.l,grid.r,grid.t,grid.b,-4),colors.grid,colors.metal);
    area(floor(grid.l,grid.r,grid.t,grid.b),colors.sheet,colors.metal);
    for (let x=grid.l+22; x<grid.r; x+=22) line([project(x,0,grid.t),project(x,0,grid.b)],colors.grid,.65);
    for (let z=grid.t+22; z<grid.b; z+=22) line([project(grid.l,0,z),project(grid.r,0,z)],colors.grid,.65);
    for (const [index, zone] of zones.entries()) {
      const items = [...boxes.values()].filter((box) => box.lane === index);
      const back = Math.min(zone.t, ...items.map((box) => box.t - 25));
      const front = Math.max(zone.b, ...items.map((box) => box.b + 15));
      ctx.globalAlpha = .82;
      area(floor(zone.l,zone.r,back,front,1),colors.inset,colors.metal);
      ctx.globalAlpha = 1;
      const [x,y] = project((zone.l+zone.r)/2,2,co>=0 ? back+7 : front-7);
      ctx.save();
      ctx.translate(x,y);
      let angle = Math.atan2(si * st, co);
      if (Math.abs(angle) > Math.PI / 2) angle -= Math.sign(angle) * Math.PI;
      ctx.rotate(angle);
      ctx.font = `500 ${clamp(12*scale,9,14)}px ${mono}`;
      ctx.textAlign = "center"; ctx.fillStyle = colors.ink;
      ctx.fillText(zone.title.toUpperCase(),0,0,(zone.r-zone.l-8)*scale);
      ctx.restore();
    }
    const onFloor = (x, z) => project(x, 2.5, z);
    const [originX, originY] = onFloor(0, 0);
    ctx.save();
    ctx.transform(co * scale, si * st * scale, -si * scale, co * st * scale, originX, originY);
    const orderedTracks = chain
      ? [...tracks].sort((a, b) => Number(chain.lit(a.edge)) - Number(chain.lit(b.edge)))
      : tracks;
    for (const track of orderedTracks) {
      ctx.globalAlpha = chain && !chain.lit(track.edge) ? .5 : 1;
      drawRibbon(ctx, track, colors, onFloor, scale, mono);
    }
    ctx.restore();
    const ordered = [...boxes.values()].sort((a,b) => (a.x-b.x)*eye[0]+(a.z-b.z)*eye[2]);
    const captions = [];
    hits = [];
    for (const [index,box] of ordered.entries()) {
      const {node} = box, isSelected = node.id === active;
      const pad = floor(box.l+2,box.r-2,box.t+2,box.b-2,2);
      area(pad,isSelected ? tints[node.tone] : colors.paper,
        isSelected ? colors[node.tone] : colors.grid,isSelected ? 1.5 : .85);
      if (node.lane === "answer") {
        const [x, y] = project(box.x, jetHeight(verdict) + 2, box.z);
        const units = JET_SCALE * scale;
        const size = Math.ceil(44 * units + 4);
        const pixels = Math.ceil(size * dpr);
        if (jet.width !== pixels || jet.height !== pixels) jet.width = jet.height = pixels;
        Object.assign(jet.style, { left: (x - size / 2) + "px", top: (y - size / 2) + "px", width: size + "px", height: size + "px" });
        aircraft.setTransform(pixels / size, 0, 0, pixels / size, 0, 0);
        aircraft.clearRect(0, 0, size, size);
        const pitch = verdict === "GO" ? .32 : 0;
        const heading = camera.aircraftYaw;
        const view = flightProjection(size / 2, size / 2, units, camera.yaw + heading,
          limitElevation(camera.tilt + camera.aircraftTilt), pitch);
        // Express the graph's light in aircraft coordinates so both kinds of model share the same sun.
        const along = LIGHT[0] * Math.cos(heading) + LIGHT[2] * Math.sin(heading);
        const light = [
          along * Math.cos(pitch) + LIGHT[1] * Math.sin(pitch),
          LIGHT[1] * Math.cos(pitch) - along * Math.sin(pitch),
          LIGHT[2] * Math.cos(heading) - LIGHT[0] * Math.sin(heading),
        ];
        drawModel(aircraft, mesh, (point) => {
          const { x, y } = view.project(point);
          return [x, y];
        }, view.camera, paint, scale, light);
        // Nearer objects still occlude the hovering aircraft when the user orbits.
        ctx = foreground;
      } else {
        const local = ([x, y, z]) => project(box.x + x, y + 3, box.z + z);
        drawModel(ctx, box.faces, local, eye, paint, scale);
      }
      const [cx] = project(box.x,2,box.z);
      const front = Math.max(...pad.map((p)=>p[1]));
      const button = labels.get(node.id);
      captions.push({ button, x: cx, y: front + 2, width: button.offsetWidth, height: button.offsetHeight, depth: index });
      const xs = pad.map((p)=>p[0]), ys = pad.map((p)=>p[1]);
      hits.push({ id:node.id, l:Math.min(...xs), r:Math.max(...xs), t:Math.min(...ys)-box.top*ct*scale, b:front,
        x:cx, y:front });
    }
    // Keep every caption upright. When two meet, leave a leader back to its original pad.
    const placed = [];
    for (const caption of captions.sort((a, b) => a.y - b.y)) {
      const { button, x, y, width: w, height: h, depth } = caption;
      const left = x - w / 2, right = x + w / 2;
      let top = y;
      for (const other of placed) {
        if (left < other.right + 3 && right > other.left - 3 && top < other.bottom + 2 && top + h > other.top) {
          top = other.bottom + 2;
        }
      }
      placed.push({ left, right, top, bottom: top + h });
      if (top > y + 2) line([[x, y], [x, top]], colors.metal, .8);
      button.style.left = x + "px";
      button.style.top = top + "px";
      button.style.zIndex = depth + 1;
    }
    zoomOut.disabled = camera.zoom <= .65;
    zoomIn.disabled = camera.zoom >= 5;
    const percent = Math.round(camera.zoom * 100) + "%";
    if (readout.value !== percent) readout.value = percent;
  }

  function zoomBy(factor, at, destination=at) {
    if (!width || !height) return;
    const old = camera.zoom;
    camera.zoom = clamp(old*factor,.65,5);
    const ratio = camera.zoom/old;
    camera.panX = clamp((at.x/width-.5)*(1-ratio)+camera.panX*ratio+(destination.x-at.x)/width,-1.5,1.5);
    camera.panY = clamp((at.y/height-.51)*(1-ratio)+camera.panY*ratio+(destination.y-at.y)/height,-1.5,1.5);
    redraw();
  }
  function orbit(dx,dy) {
    camera.yaw = (camera.yaw+dx*.008)%(Math.PI*2);
    camera.tilt = clamp(camera.tilt+dy*.006,.30,1.26);
    redraw();
  }
  function turnAircraft(dx, dy) {
    camera.aircraftYaw = (camera.aircraftYaw + dx * .01) % (Math.PI * 2);
    camera.aircraftTilt = limitElevation(camera.tilt + camera.aircraftTilt + dy * .01) - camera.tilt;
    redraw();
  }
  function onAircraft(event) {
    const rect = jet.getBoundingClientRect();
    const x = Math.floor((event.clientX - rect.left) * jet.width / rect.width);
    const y = Math.floor((event.clientY - rect.top) * jet.height / rect.height);
    if (!(x >= 0 && x < jet.width && y >= 0 && y < jet.height)) return false;
    return aircraft.getImageData(x, y, 1, 1).data[3] > 0;
  }
  const center = () => ({x:width/2,y:height/2});
  const position = (event) => {
    const r = graph.getBoundingClientRect();
    return {x:event.clientX-r.left,y:event.clientY-r.top};
  };
  const hit = (point) => hits.findLast((b) => point.x>=b.l && point.x<=b.r && point.y>=b.t && point.y<=b.b)?.id;
  function gesture() {
    const [a,b] = pointers.values();
    return b ? {at:{x:(a.x+b.x)/2,y:(a.y+b.y)/2},distance:Math.hypot(a.x-b.x,a.y-b.y)} : {at:a,distance:0};
  }
  graph.addEventListener("pointerdown",(e) => {
    if (e.button !== 0 || pointers.size >= 2) return;
    moved = pointers.size > 0;
    panDrag = e.shiftKey;
    const point = position(e);
    const item = e.target.closest("[data-node]")?.dataset.node ?? hit(point);
    draggedBox = moved || panDrag ? null : boxes.get(item);
    turningAircraft = !moved && !panDrag && !e.target.closest("[data-node]") &&
      (!draggedBox || draggedBox.node.lane === "answer") && onAircraft(e);
    pointers.set(e.pointerId,point);
    e.target.setPointerCapture(e.pointerId);
  });
  let hover;
  graph.addEventListener("pointermove",(e) => {
    const last = pointers.get(e.pointerId), next = position(e);
    if (!last) {
      if (e.pointerType !== "touch") {
        const id = e.target.closest("[data-node]")?.dataset.node ?? hit(next);
        if (hover !== id) { hover=id; highlight(id ?? active); }
        graph.classList.toggle("over-node",!!id);
      }
      return;
    }
    if (!moved && Math.hypot(next.x-last.x,next.y-last.y)<4) return;
    moved = true; graph.classList.add("dragging");
    const before = gesture(); pointers.set(e.pointerId,next); const after = gesture();
    if (pointers.size>1 || panDrag || e.shiftKey) zoomBy(before.distance>1 ? after.distance/before.distance : 1,before.at,after.at);
    else if (turningAircraft) turnAircraft(next.x - last.x, next.y - last.y);
    else if (draggedBox) moveItem(draggedBox, next.x - last.x, next.y - last.y);
    else orbit(next.x-last.x,next.y-last.y);
  });
  const release = (e) => {
    pointers.delete(e.pointerId);
    if (!pointers.size) {
      graph.classList.remove("dragging");
      draggedBox = null;
      turningAircraft = false;
    }
  };
  for (const name of ["pointerup","pointercancel","lostpointercapture"]) graph.addEventListener(name,release);
  graph.addEventListener("pointerleave",() => { hover=null; highlight(active); });
  graph.addEventListener("click",(e) => {
    if (moved && e.detail) return;
    const id = e.target.closest("[data-node]")?.dataset.node ?? hit(position(e));
    if (id) onSelect(id);
  });
  graph.addEventListener("wheel",(e) => {
    e.preventDefault();
    const delta = e.deltaY*(e.deltaMode===1 ? 16 : e.deltaMode===2 ? height : 1);
    zoomBy(Math.exp(-clamp(delta,-180,180)*.0025),position(e));
  },{passive:false});
  graph.addEventListener("keydown",(e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if (step) {
      e.preventDefault();
      if (e.shiftKey) zoomBy(1,center(),{x:width/2+34*step[0],y:height/2+34*step[1]});
      else if (e.target.dataset.lane === "answer") turnAircraft(15 * step[0], -15 * step[1]);
      else orbit(18*step[0],18*step[1]);
    } else if (["+","=","-"].includes(e.key)) {
      e.preventDefault(); zoomBy(e.key==="-" ? .8 : 1.25,center());
    }
  });
  zoomIn.addEventListener("click",()=>zoomBy(1.25,center()));
  zoomOut.addEventListener("click",()=>zoomBy(.8,center()));
  const reveal = (id) => {
    const b = hits.find((v)=>v.id===id);
    if (!b || !graph.clientWidth || (b.x>=30 && b.x<=width-30 && b.y>=30 && b.y<=height-30)) return;
    zoomBy(1,{x:b.x,y:b.y},center());
  };
  graph.addEventListener("focusin",(e) => {
    const id = e.target.dataset.node;
    if (id && e.target.matches(":focus-visible")) { reveal(id); highlight(id); }
  });
  const observer = new ResizeObserver(redraw);
  observer.observe(graph);
  highlight(selected);
  return {
    select(id) {
      active=id;
      for (const [key,button] of labels) button.setAttribute("aria-pressed",String(key===id));
      reveal(id); highlight(id);
    },
    destroy() { observer.disconnect(); cancelAnimationFrame(frame); },
  };
}
