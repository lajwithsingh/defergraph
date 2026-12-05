// Simple view: the dispatch answer for someone who has never seen an aircraft rulebook.
// The answer first, then the graph that produced it, then the evidence behind each box.
import { CITY, PLANE, photoPage, photoUrl } from "/photos.js";
import { fanPorts, lightChain, measureBeads, midpoint, router, separate, wireSvg } from "/wires.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const cap = (s) => String(s ?? "").replace(/^./, (c) => c.toUpperCase());

/** Lane names, kept to a word or two. */
const LANE_SHORT = { broken: "Broken", effect: "Knock-on", rule: "Rulebook", need: "Flight needs", answer: "Answer" };
const KIND_LABEL = { image: "Photo", audio: "Voice note", video: "Video", document: "Document", page: "Rulebook page" };

// What the page is showing right now. Survives re-renders from the live feed.
const st = { flightId: null, base: null, repairs: new Set(), whatIf: null, selected: null, busy: false, swap: null, ways: new Map(), shownFlight: null, shownGraph: null };

function whenWord(date, today) {
  const d = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);
  return d === 0 ? "Today" : d === 1 ? "Tomorrow" : d === -1 ? "Yesterday" : date;
}

function flightPicker(fleet, current, today) {
  const flights = fleet.flatMap((a) => a.flights.map((f) => ({ ...f, model: a.model })));
  return `<div class="sv-picker" role="tablist" aria-label="Flights">${flights
    .map((f) => {
      const city = CITY[f.to];
      return `<button class="sv-flight ${f.id === current ? "on" : ""} ${city ? "has-thumb" : ""}" role="tab" aria-selected="${f.id === current}" data-flight="${esc(f.id)}">
        ${city ? `<img class="sv-fthumb" src="${photoUrl(city, "sm")}" alt="" loading="lazy" decoding="async">` : ""}
        <span class="sv-fnum">${esc(f.number)} <span class="sv-dot ${verdictClass(f.verdict)}" title="${verdictTitle(f.verdict)}"></span></span>
        <span class="sv-froute">${esc(f.fromCity ?? f.from)} → ${esc(f.toCity ?? f.to)}</span>
        <span class="sv-fwhen">${esc(whenWord(f.date, today))}</span>
      </button>`;
    })
    .join("")}</div>`;
}

/** The trip over a photo of where it lands, with the aircraft inset. Plain text when there is no photo. */
function tripHtml(view, f) {
  const city = CITY[view.flight.to];
  const plane = PLANE[view.report.typeId];
  const text = `<div class="sv-kicker">${esc(f.number)} · ${esc(cap(f.when))}</div>
        <h2><span class="sv-mask"><span class="sv-line">${esc(f.from)} <span class="sv-arrow">→</span> ${esc(f.to)}</span></span></h2>
        <p>${esc(cap(f.kind))}.</p>`;
  const aircraft = `<div class="sv-plane">${plane ? `<img src="${photoUrl(plane, "sm")}" alt="${esc(plane.alt)}" decoding="async">` : ""}
        <span><b>${esc(view.report.model)}</b>${esc(f.aircraftId)}</span></div>`;
  if (!city) return `<div class="sv-trip">${text}${aircraft}</div>`;
  return `<figure class="sv-trip sv-photo">
      <img class="sv-photo-img" src="${photoUrl(city, "lg")}" alt="${esc(city.alt)}" decoding="async" fetchpriority="high">
      ${aircraft}
      <figcaption>${text}</figcaption>
      <a class="sv-credit" href="${photoPage(city)}" target="_blank" rel="noopener" title="${esc(city.alt)}">Photo · Unsplash</a>
    </figure>`;
}

/** GO green, HOLD amber, NO-GO red. */
const verdictClass = (v) => (v === "GO" ? "go" : v === "HOLD" ? "hold" : "nogo");
const verdictTitle = (v) => (v === "GO" ? "Can go" : v === "HOLD" ? "HOLD: check before release" : "Can't go");

function verdictPanel(story, f) {
  const go = story.verdict === "GO";
  const hold = story.verdict === "HOLD";
  const wi = st.repairs.size > 0 || !!st.swap;
  const reasons = story.reasons ?? [];
  return `<div class="sv-verdict ${verdictClass(story.verdict)} ${wi ? "whatif" : ""}">
    ${wi ? `<div class="sv-wi-tag">${st.swap ? `What-if · on ${esc(st.swap)}` : "What-if · rolled back"}</div>` : ""}
    <div class="sv-vhead"><span class="sv-vicon" aria-hidden="true">${go ? "✓" : hold ? "?" : "✕"}</span>
      <div><div class="sv-vword">${go ? "Can go" : hold ? "Hold" : "Can't go"}</div>
      ${hold ? `<div class="sv-vsub">Check before release</div>` : ""}</div></div>
    ${!go ? `<ol class="sv-vreasons">${reasons.map((r) => `<li>${esc(r.headline)}</li>`).join("")}</ol>` : ""}
    ${(story.watch ?? []).map((w) => `<div class="sv-watch">${esc(w)}</div>`).join("")}
    ${!go && !wi ? `<div class="sv-ways" id="sv-ways">${waysHtml(st.ways.get(st.flightId))}</div>` : ""}
    ${wi ? `<button class="sv-reset" id="sv-reset">Back to the real aircraft</button>` : ""}
  </div>`;
}

/** The smallest changes that make the flight go, each proved by a rolled-back rehearsal on the server. */
function waysHtml(res) {
  const head = `<div class="sv-ways-head">Ways to go</div>`;
  if (!res) return `${head}<div class="sv-muted">Searching…</div>`;
  if (res.error) return `${head}<div class="sv-muted">${esc(res.error)}</div>`;
  if (!res.ways.length) return `${head}<div class="sv-muted">None within two repairs or a swap.</div>`;
  return `${head}<ul>${res.ways
    .map(
      (w, i) => `<li title="${esc(w.plain)}"><span class="sv-way-dot ${verdictClass(w.verdictAfter)}" title="${esc(verdictTitle(w.verdictAfter))}"></span>
        <span>${esc(wayLabel(w))}</span><button class="sv-showme" data-way="${i}">Show</button></li>`,
    )
    .join("")}</ul><div class="sv-ways-foot">${res.tried} tried${res.storeUnchanged ? ", nothing changed" : ""}</div>`;
}

/** "Fix the APU (DEF-0001) and the IDG write-up (TL-0003), and DG101 can go." → "Fix the APU and the IDG write-up". */
function wayLabel(w) {
  if (w.kind === "tail_swap") return `Fly it on ${w.aircraftId}`;
  return w.plain
    .replace(/\s*\((?:DEF|TL)-[\w-]+\)/g, "")
    .replace(/,?\s+and\s+\S+\s+can go.*$/, "");
}

/** Order boxes in each lane so arrows cross as little as possible. */
function layoutLanes(graph) {
  // Keep the columns and the order of broken parts from the real aircraft, so a what-if never reshuffles the picture.
  const base = st.base?.story.graph ?? graph;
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

function nodeHtml(n, laneIndex, i) {
  const ev = n.evidence.length;
  const on = st.repairs.has(n.repair);
  return `<div class="sv-node tone-${n.tone} lane-${n.lane} ${st.selected === n.id ? "sel" : ""}" data-node="${esc(n.id)}" tabindex="0" role="button"
      aria-label="${esc(n.title)}: ${esc(n.sub)}" title="${esc(n.explain)}" style="animation-delay:${0.2 + laneIndex * 0.14 + i * 0.07}s">
    <div class="sv-ntitle">${esc(n.title)}</div>
    ${n.sub ? `<div class="sv-nsub">${esc(n.sub)}</div>` : ""}
    <div class="sv-nfoot">${ev ? `<span class="sv-nev">${ev} file${ev === 1 ? "" : "s"}</span>` : ""}${
      n.repair && !st.swap ? `<button class="sv-repair ${on ? "on" : ""}" data-repair="${esc(n.repair)}">${on ? "Undo" : "Repair"}</button>` : ""
    }</div>
  </div>`;
}

function graphHtml(graph) {
  const lanes = layoutLanes(graph);
  const n = lanes.length;
  // The answer column holds one short word, so it gets less room than the others.
  const answer = lanes.at(-1)?.id === "answer";
  const cols = answer ? `repeat(${n - 1}, minmax(134px, 1fr)) minmax(108px, .62fr)` : `repeat(${n}, minmax(134px, 1fr))`;
  const minWidth = (answer ? (n - 1) * 134 + 108 : n * 134) + (n - 1) * 48;
  return `<div class="sv-graph" style="grid-template-columns:${cols};min-width:${minWidth}px">
    <svg class="sv-edges" aria-hidden="true"></svg>
    ${lanes
      .map(
        (l, li) => `<div class="sv-lane">
          <div class="sv-lhead" title="${esc(l.hint)}">${esc(LANE_SHORT[l.id] ?? l.title)}</div>
          <div class="sv-lbody">${l.nodes.map((n, i) => nodeHtml(n, li, i)).join("") || '<div class="sv-empty">None</div>'}</div>
        </div>`,
      )
      .join("")}
  </div>`;
}

const TONE_COLOR = { bad: "var(--sv-bad)", warn: "var(--sv-warn)", ok: "var(--sv-line)" };

/** Draw the connectors once CSS has laid out the boxes. `reveal` plays the entrance: only for a new flight or what-if. */
function drawEdges(root, graph, reveal = false) {
  const box = root.querySelector(".sv-graph");
  const svg = root.querySelector(".sv-edges");
  if (!box || !svg) return;
  const b = box.getBoundingClientRect();
  if (!b.width) return;
  svg.setAttribute("viewBox", `0 0 ${b.width} ${b.height}`);
  svg.setAttribute("width", b.width);
  svg.setAttribute("height", b.height);
  box.classList.toggle("reveal", reveal);

  const laneEls = [...box.querySelectorAll(".sv-lane")];
  const lanes = laneEls.map((l) => {
    const r = l.getBoundingClientRect();
    return { l: r.left - b.left, r: r.right - b.left };
  });
  const boxes = new Map();
  laneEls.forEach((laneEl, lane) => {
    for (const el of laneEl.querySelectorAll(".sv-node")) {
      const r = el.getBoundingClientRect();
      const t = r.top - b.top;
      boxes.set(el.dataset.node, { lane, l: r.left - b.left, r: r.right - b.left, t, b: t + r.height, cy: t + r.height / 2 });
    }
  });
  const edges = graph.edges.filter((e) => boxes.has(e.from) && boxes.has(e.to));
  const ports = fanPorts(edges, boxes);
  const route = router(boxes, lanes);
  const routed = edges.map((e) => {
    const s = boxes.get(e.from);
    const t = boxes.get(e.to);
    const { y1, y2 } = ports.get(e);
    return { e, s, x1: s.r, y1, x2: t.l, y2, ...route(s, t, s.r, y1, t.l, y2) };
  });
  svg.innerHTML = routed
    .map(({ e, s, d, x1, y1, x2, y2 }, i) =>
      wireSvg({
        id: `svw-${i}`,
        d, x1, y1, x2, y2,
        from: e.from,
        to: e.to,
        cls: e.tone,
        c1: TONE_COLOR[e.tone] ?? TONE_COLOR.ok,
        c2: TONE_COLOR[e.tone] ?? TONE_COLOR.ok,
        // A bead travels each blocking line, a column at a time, so the trouble visibly flows into the answer.
        bead: e.tone === "bad",
        delay: (2 + s.lane * 0.55).toFixed(2),
      }),
    )
    .join("");
  measureBeads(svg);

  const lines = svg.querySelectorAll(".wire-line");
  const labels = separate(
    routed
      .map((r, i) => ({ r, ...(r.label ?? midpoint(lines[i])) }))
      .filter(({ r }) => r.e.label)
      .map(({ r, x, y }) => ({ x, y, text: r.e.label, e: r.e })),
  );
  box.querySelectorAll(".sv-elabel").forEach((x) => x.remove());
  box.insertAdjacentHTML(
    "beforeend",
    labels
      .map(
        ({ x, y, e }) =>
          `<span class="sv-elabel ${e.tone}" data-from="${esc(e.from)}" data-to="${esc(e.to)}" style="left:${x}px;top:${y}px;--x:${(x / b.width).toFixed(3)}">${esc(e.label)}</span>`,
      )
      .join(""),
  );
}

function detailHtml(n) {
  if (!n) return `<p class="sv-muted">Select a box in the chain.</p>`;
  const media = n.evidence
    .map((e) => {
      const src = `/api/asset/${encodeURIComponent(e.assetId)}`;
      const body =
        e.kind === "image" || e.kind === "page"
          ? `<img src="${src}" alt="${esc(e.title)}" data-zoom="${esc(e.title)}" loading="lazy">`
          : e.kind === "audio"
            ? `<div class="sv-audio"><audio controls preload="none" src="${src}"></audio></div>`
            : e.kind === "video"
              ? `<video controls preload="metadata" src="${src}"></video>`
              : `<a class="sv-doc" href="${src}" target="_blank" rel="noopener">Open document</a>`;
      return `<figure class="sv-ev kind-${e.kind}">${body}<figcaption><b>${esc(KIND_LABEL[e.kind] ?? e.kind)}</b>${esc(e.title)}</figcaption></figure>`;
    })
    .join("");
  return `<h4 title="${esc(n.explain)}">${esc(n.title)}</h4>
    ${media ? `<div class="sv-evgrid">${media}</div>` : `<p class="sv-muted">No files.</p>`}
    ${n.tech ? `<div class="sv-tech"><code>${esc(n.tech)}</code></div>` : ""}`;
}

/** The same chains as sentences, folded away until asked for. */
function reasonsHtml(story) {
  const reasons = story.reasons ?? [];
  if (!reasons.length) return "";
  return `<details class="sv-words"><summary>Explain in words</summary><ol class="sv-plain">${reasons
    .map((r) => `<li><b>${esc(r.headline)}.</b> ${r.steps.map((s) => esc(s.text)).join(" ")}</li>`)
    .join("")}</ol></details>`;
}

function decisionsHtml(decisions) {
  if (!decisions.length) return `<p class="sv-muted">None yet.</p>`;
  return decisions
    .map(
      (d) => `<div class="sv-decision"><div class="sv-dtop"><span class="sv-dverdict v-${esc(d.verdict)}">${esc(cap(d.verdict.replace(/_/g, " ").toLowerCase()))}</span>
        <span class="sv-muted">by ${esc(d.by)}${d.at ? ` · ${esc(String(d.at).slice(0, 16).replace("T", " "))}` : ""}</span></div>
        <div>${esc(d.summary)}</div></div>`,
    )
    .join("");
}

export function renderStory(root, view, fleet, ui) {
  if (st.flightId !== view.flight.id) {
    st.flightId = view.flight.id;
    st.repairs = new Set();
    st.whatIf = null;
    st.swap = null;
    st.selected = null;
  }
  st.base = view;
  const story = st.whatIf ?? view.story;
  const graph = story.graph;
  const f = view.story.flight;
  if (!st.selected || !graph.nodes.some((n) => n.id === st.selected)) {
    st.selected = (graph.nodes.find((n) => n.lane === "broken" && n.tone === "bad") ?? graph.nodes.find((n) => n.evidence.length))?.id ?? null;
  }
  const selected = graph.nodes.find((n) => n.id === st.selected);

  const hasWarn = graph.edges.some((e) => e.tone === "warn");
  // Entrance motion only when something really changed: a new flight, or a new what-if. Not on a box click or a live refresh.
  const graphKey = `${view.flight.id}|${[...st.repairs].sort().join(",")}|${st.swap ?? ""}`;
  root.classList.toggle("fresh-flight", st.shownFlight !== view.flight.id);
  root.classList.toggle("fresh-graph", st.shownGraph !== graphKey);
  st.shownFlight = view.flight.id;
  st.shownGraph = graphKey;
  root.innerHTML = `
    ${flightPicker(fleet, view.flight.id, ui.today())}

    <section class="sv-hero">
      ${tripHtml(view, f)}
      ${verdictPanel(story, f)}
    </section>

    <section class="sv-card">
      <div class="sv-cardhead">
        <h3>Why</h3>
        <div class="sv-legend"><span class="bad"><i></i>Blocks</span>${hasWarn ? '<span class="warn"><i></i>Expiring</span>' : ""}<span class="ok"><i></i>Fine</span></div>
      </div>
      <div class="sv-graphwrap ${st.busy ? "busy" : ""}">${graphHtml(graph)}</div>
      ${reasonsHtml(story)}
    </section>

    <section class="sv-two">
      <div class="sv-card">
        <div class="sv-cardhead"><h3>Evidence</h3></div>
        <div class="sv-detail">${detailHtml(selected)}</div>
      </div>
      <div class="sv-card">
        <div class="sv-cardhead"><h3>Agent decision</h3></div>
        ${decisionsHtml(view.decisions ?? [])}
      </div>
    </section>`;

  // Keep the chosen flight's tab in view when the tabs overflow (phones): a re-render resets their scroll.
  const picker = root.querySelector(".sv-picker");
  const on = picker?.querySelector(".on");
  if (picker && on && picker.scrollWidth > picker.clientWidth) {
    picker.scrollLeft = on.getBoundingClientRect().left - picker.getBoundingClientRect().left - (picker.clientWidth - on.offsetWidth) / 2;
  }

  const reveal = root.classList.contains("fresh-graph");
  requestAnimationFrame(() => drawEdges(root, graph, reveal));
  enableMotion(root);

  for (const b of root.querySelectorAll(".sv-flight")) b.addEventListener("click", () => ui.selectFlight(b.dataset.flight));
  const graphEl = root.querySelector(".sv-graph");
  const light = (id) => graphEl && lightChain(graphEl, graph.edges, id, ".sv-node", (n) => n.dataset.node);
  for (const el of root.querySelectorAll(".sv-node")) {
    // Pointing at a box lights its whole chain, from the faults behind it to the answer.
    el.addEventListener("pointerenter", () => light(el.dataset.node));
    el.addEventListener("pointerleave", () => light(null));
    el.addEventListener("focus", () => light(el.dataset.node));
    el.addEventListener("blur", () => light(null));
    const pick = () => {
      st.selected = el.dataset.node;
      renderStory(root, st.base, fleet, ui);
    };
    el.addEventListener("click", (e) => {
      if (!e.target.closest(".sv-repair")) pick();
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        pick();
      }
    });
  }
  for (const b of root.querySelectorAll(".sv-repair")) {
    b.addEventListener("click", async (e) => {
      e.stopPropagation();
      const key = b.dataset.repair;
      if (st.repairs.has(key)) st.repairs.delete(key);
      else st.repairs.add(key);
      await rehearse(root, fleet, ui);
    });
  }
  root.querySelector("#sv-reset")?.addEventListener("click", async () => {
    st.repairs.clear();
    st.swap = null;
    await rehearse(root, fleet, ui);
  });
  bindWays(root, fleet, ui);
  for (const img of root.querySelectorAll("img[data-zoom]")) img.addEventListener("click", () => ui.openLightbox(img.src, img.dataset.zoom));
}

/** Load the ways after the page has rendered, so they never slow the first paint. */
function bindWays(root, fleet, ui) {
  const box = root.querySelector("#sv-ways");
  if (!box) return;
  const flightId = st.flightId;
  const res = st.ways.get(flightId);
  if (!res) {
    st.ways.set(flightId, null);
    fetch(`/api/ways/${encodeURIComponent(flightId)}`)
      .then(async (r) => ((r.ok ? r.json() : { error: (await r.json()).error ?? `HTTP ${r.status}` })))
      .catch((err) => ({ error: String(err.message ?? err) }))
      .then((out) => {
        st.ways.set(flightId, out);
        const live = root.querySelector("#sv-ways");
        if (live && st.flightId === flightId) {
          live.innerHTML = waysHtml(out);
          bindWays(root, fleet, ui);
        }
      });
    return;
  }
  for (const b of box.querySelectorAll(".sv-showme")) {
    b.addEventListener("click", async () => {
      const way = res.ways[Number(b.dataset.way)];
      if (!way) return;
      if (way.kind === "tail_swap") {
        const r = await fetch(`/api/flight/${encodeURIComponent(flightId)}?on=${encodeURIComponent(way.aircraftId)}`);
        if (!r.ok) return;
        st.repairs.clear();
        st.swap = way.aircraftId;
        st.whatIf = (await r.json()).story;
        renderStory(root, st.base, fleet, ui);
        return;
      }
      st.swap = null;
      st.repairs = new Set([...way.close.map((id) => `repair:${id}`), ...way.rectify.map((id) => `rectify:${id}`)]);
      await rehearse(root, fleet, ui);
    });
  }
}

async function rehearse(root, fleet, ui) {
  st.swap = null;
  if (!st.repairs.size) {
    st.whatIf = null;
    renderStory(root, st.base, fleet, ui);
    return;
  }
  st.busy = true;
  root.querySelector(".sv-graphwrap")?.classList.add("busy");
  try {
    const keys = [...st.repairs];
    const res = await ui.rehearse({
      repair: keys.filter((k) => k.startsWith("repair:")).map((k) => k.slice(7)),
      rectify: keys.filter((k) => k.startsWith("rectify:")).map((k) => k.slice(8)),
    });
    st.whatIf = res.story;
  } finally {
    st.busy = false;
  }
  renderStory(root, st.base, fleet, ui);
}

/**
 * Entrance animations start hidden, so only keep them if the animation clock
 * is really running. Some embedded or background views freeze it, and the
 * page must never stay blank because of that.
 */
let motionOk = null;
function enableMotion(root) {
  if (motionOk === false) return;
  root.classList.add("motion");
  if (motionOk) return;
  const t0 = document.timeline.currentTime ?? 0;
  setTimeout(() => {
    motionOk = (document.timeline.currentTime ?? 0) > t0;
    if (!motionOk) root.classList.remove("motion");
  }, 450);
}

let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const root = document.querySelector("#story");
    const graph = (st.whatIf ?? st.base?.story)?.graph;
    if (root && graph && !root.hidden) drawEdges(root, graph);
  }, 120);
});

/** A short pop-up when a decision lands, so the live moment is impossible to miss. */
export function toast(text) {
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = text;
  document.body.append(el);
  setTimeout(() => el.classList.add("out"), 5000);
  setTimeout(() => el.remove(), 6000);
}

/** Redraw arrows after the view becomes visible (they need real sizes). */
export function redrawStory() {
  const root = document.querySelector("#story");
  const graph = (st.whatIf ?? st.base?.story)?.graph;
  if (root && graph) requestAnimationFrame(() => drawEdges(root, graph));
}
