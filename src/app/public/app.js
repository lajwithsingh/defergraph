// DeferGraph dispatch board. Plain ES module, no build step.
import { CITY, PLANE, photoUrl } from "/photos.js";
import { fanPorts, lightChain, router, separate, wireSvg } from "/wires.js";
import { redrawStory, renderStory, toast } from "/story.js";

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const api = async (path, body) => {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
};

const state = { flightId: null, view: null, whatIf: null, whatIfInput: null, knownDecisions: new Set(), firstLive: true, fleet: [], mode: localStorage.getItem("dg-mode") || "story" };

// ---------- plain English ----------

/** HOLD sits between GO and NO-GO: dispatch hangs on a condition a person must confirm. */
const verdictWord = (v) => (v === "NO_GO" ? "NO-GO" : v);
const verdictTip = (v) => (v === "HOLD" ? "Check before release" : v === "GO" ? "Every rule passes" : "Blocked");
/** 2026-11-29 → 29 Nov 2026 */
const longDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const count = (n, word) => (n ? `${n} ${word}${n === 1 ? "" : "s"}` : "");

const CAPS = {
  ETOPS: "long over-water flying (ETOPS)",
  ETOPS_BEYOND_120: "ETOPS beyond 120 minutes from an airport",
  RVSM: "reduced vertical separation (RVSM)",
  CAT_IIIA: "low-visibility autoland (CAT IIIA)",
  KNOWN_ICING: "flight into icing",
};

function plainFinding(f) {
  const last = (f.paths?.[0] ?? []).at(-1);
  switch (f.code) {
    case "OPEN_WRITE_UP": return "A defect the crew reported hasn't been fixed or deferred yet.";
    case "CAPABILITY_LOST": return `This flight needs ${CAPS[last] ?? last}, and the aircraft can't provide it right now.`;
    case "PREREQUISITE_INOPERATIVE": return "A permission to fly with something broken depends on equipment that is also broken.";
    case "WRITE_UP_NOT_ADDRESSED": return "A defect was deferred under a rule that doesn't cover it.";
    case "DEFERRAL_EXPIRED": return "A deferral has run out of time.";
    case "DEFERRAL_DUE_TODAY": return "A deferral runs out at the end of the departure day.";
    case "BELOW_MINIMUM_EQUIPMENT": return "Too few working units of something the rules require.";
    case "NO_MEL_RELIEF": return "Something essential is broken, and no rule allows flying without it.";
    case "CAPABILITY_NOT_CERTIFIED": return "This aircraft isn't certified for what the flight needs.";
    case "CONSIDERED_INOPERATIVE": return "Because of an existing deferral, other equipment must be treated as broken too.";
    case "CHECK_CONDITION": return "A rule's condition may depend on something broken; a person must confirm it before release.";
    default: return f.message;
  }
}

const RELATIONS = { REQUIRED_FOR: "needed for", GOVERNED_BY: "covered by", PROHIBITS: "rules out", REQUIRED_BY: "required by" };
function chainText(path, names) {
  return path.map((t) => (RELATIONS[t] ? `(${RELATIONS[t]})` : names.get(t) ?? t.replace(/^[A-Z0-9]+\//, ""))).join(" → ");
}

// ---------- fleet ----------

async function loadFleet() {
  const { today, fleet } = await api("/api/fleet");
  state.fleet = fleet;
  state.today = today;
  $("#today").textContent = longDate(today);
  $("#fleet").innerHTML = fleet
    .map(
      (a) => `
      <div class="aircraft">
        <div class="row">${PLANE[a.type] ? `<img class="ac-thumb" src="${photoUrl(PLANE[a.type], "sm")}" alt="" loading="lazy">` : ""}<span class="reg">${esc(a.id)}</span><span class="model">${esc(a.model)}</span></div>
        <div class="issues">${[count(a.openDeferrals.length, "deferral"), count(a.openWriteUps.length, "write-up")].filter(Boolean).join(" · ") || "Clean"}</div>
        ${a.flights
          .map(
            (f) => `<button class="flight-btn ${f.id === state.flightId ? "selected" : ""}" data-flight="${esc(f.id)}">
              <span><b>${esc(f.number)}</b> <span class="route">${esc(f.from)}→${esc(f.to)} · ${esc(f.date.slice(5))}</span></span>
              <span class="pill ${f.verdict}" title="${verdictTip(f.verdict)}">${verdictWord(f.verdict)}</span></button>`,
          )
          .join("") || '<div class="issues">No flights</div>'}
      </div>`,
    )
    .join("") + `<div class="forecast" id="forecast">${forecastHtml(state.forecast)}</div>`;
  for (const b of document.querySelectorAll(".flight-btn")) b.addEventListener("click", () => selectFlight(b.dataset.flight));
  if (!state.forecast) void loadForecast();
}

// ---------- 7-day forecast ----------

/** Loaded after the board, so it never slows the first paint. */
async function loadForecast() {
  try {
    state.forecast = await api(`/api/forecast?from=${encodeURIComponent(state.today)}&days=7`);
  } catch (err) {
    state.forecast = { error: err.message };
  }
  const box = $("#forecast");
  if (box) box.innerHTML = forecastHtml(state.forecast);
}

function forecastHtml(fc) {
  const head = `<h2>Next 7 days</h2>`;
  if (!fc) return `${head}<div class="issues">Checking…</div>`;
  if (fc.error) return `${head}<div class="issues">${esc(fc.error)}</div>`;
  const days = fc.rows[0]?.cells.map((c) => c.date) ?? [];
  const dayName = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "narrow", timeZone: "UTC" });
  return `${head}<table class="fc" aria-label="Dispatch forecast, next 7 days">
    <thead><tr><th></th>${days.map((d) => `<th title="${esc(d)}">${esc(dayName(d))}<small>${esc(d.slice(8))}</small></th>`).join("")}</tr></thead>
    <tbody>${fc.rows
      .map(
        (r) => `<tr><th scope="row">${esc(r.aircraftId.replace(/^DG-/, ""))}</th>${r.cells
          .map((c) => {
            const tip = [`${r.aircraftId} ${c.date}: ${verdictWord(c.verdict)}`, c.flightIds.length ? `Flights: ${c.flightIds.join(", ")}` : "No flight planned", ...c.reasons, ...c.dueToday.map((d) => `${d} falls due`)].join("\n");
            return `<td class="fc-cell ${c.verdict}" title="${esc(tip)}">${c.flightIds.length ? "✈" : ""}${c.dueToday.length ? '<span class="fc-due" aria-label="deferral due"></span>' : ""}</td>`;
          })
          .join("")}</tr>`,
      )
      .join("")}</tbody></table>
    <div class="fc-key"><span class="fc-cell GO"></span>GO <span class="fc-cell HOLD"></span>HOLD <span class="fc-cell NO_GO"></span>NO-GO <span class="fc-due static"></span>due</div>`;
}

// ---------- flight view ----------

async function selectFlight(id) {
  state.flightId = id;
  history.replaceState(null, "", `#${encodeURIComponent(id)}`);
  state.whatIf = null;
  for (const b of document.querySelectorAll(".flight-btn")) b.classList.toggle("selected", b.dataset.flight === id);
  state.view = await api(`/api/flight/${encodeURIComponent(id)}`);
  renderFlight();
  renderEvidence(state.view.evidence);
  renderStoryView();
}

// ---------- story view ----------

const storyUi = {
  selectFlight: (id) => selectFlight(id),
  openLightbox: (src, caption) => openLightbox(src, caption),
  setMode: (m) => setMode(m),
  rehearse: (changes) => api("/api/rehearse", { flightId: state.flightId, defer: [], ...changes }),
  today: () => state.today,
};

function renderStoryView() {
  if (state.view) renderStory($("#story"), state.view, state.fleet, storyUi);
}

function setMode(mode) {
  state.mode = mode;
  localStorage.setItem("dg-mode", mode);
  $("#story").hidden = mode !== "story";
  $("#engineer").hidden = mode !== "engineer";
  document.body.dataset.mode = mode;
  for (const b of document.querySelectorAll(".mode")) b.classList.toggle("on", b.dataset.mode === mode);
  // The cascade measures its container, so draw it only once it is visible.
  if (mode === "engineer" && state.view) renderFlight();
  if (mode === "story") redrawStory();
  window.scrollTo({ top: 0 });
}
for (const b of document.querySelectorAll(".mode")) b.addEventListener("click", () => setMode(b.dataset.mode));
setMode(state.mode);

function renderFlight() {
  const v = state.view;
  const report = state.whatIf?.after ?? v.report;
  const names = new Map(report.cascade.nodes.map((n) => [n.id, n.label]));
  const f = v.flight;
  const blocking = report.findings.filter((x) => x.level === "NO_GO");
  const holds = report.findings.filter((x) => x.level === "HOLD");
  const actions = report.findings.filter((x) => x.level === "ACTION");
  const lines = (list) =>
    list
      .map(
        (x) => {
          // One path in view; the rest, with the raw finding, behind the toggle.
          const [first, ...more] = x.paths.filter((p) => p.length).map((p) => `<div class="chain">${esc(chainText(p, names))}</div>`);
          return `<li class="${x.level}"><div class="plain">${esc(plainFinding(x))}</div>${first ?? ""}
          <details class="tech"><summary>${more.length ? `${more.length} more path${more.length === 1 ? "" : "s"} · detail` : "Detail"}</summary>${more.join("")}<p>${esc(x.code)}: ${esc(x.message)}</p></details></li>`;
        },
      )
      .join("");

  $("#flight").innerHTML = `
    ${state.whatIf ? `<div class="whatif-banner"><span title="Rehearsed in a Relate transaction and rolled back">What-if · ${esc(describeChanges(state.whatIfInput))} · ${verdictWord(state.whatIf.verdictBefore)} → <b>${verdictWord(state.whatIf.verdictAfter)}</b></span><button id="back-actual">Back to actual</button></div>` : ""}
    <div class="verdict ${report.verdict}">
      ${CITY[f.to] ? `<img class="v-photo" src="${photoUrl(CITY[f.to], "lg")}" alt="" decoding="async">` : ""}
      <div class="big">${verdictWord(report.verdict)}</div>
      <div>
        <h2>${esc(f.number)} ${esc(f.from)} → ${esc(f.to)} · ${esc(f.date)}</h2>
        <div class="sub">${esc(f.aircraftId)} · ${esc(report.model)}${f.needs.length ? ` · ${esc(f.needs.join(", "))}` : ""}</div>
      </div>
    </div>
    ${blocking.length ? `<h2>Why it can't go</h2><ul class="reasons">${lines(blocking)}</ul>` : ""}
    ${holds.length ? `<h2>Check before release</h2><ul class="reasons">${lines(holds)}</ul>` : ""}
    <h2>Chain</h2>
    <div class="cascade-wrap" id="cascade"></div>
    ${actions.length ? `<h2>Things to do</h2><ul class="reasons">${lines(actions)}</ul>` : ""}
    ${renderWhatIfForm(v)}
    ${renderDecide(v, report)}`;
  if (state.mode === "engineer") drawCascade($("#cascade"), report.cascade);
  bindWhatIf(v);
  restoreWhatIfInput();
  bindDecide(v, report);
  $("#back-actual")?.addEventListener("click", () => {
    state.whatIf = null;
    renderFlight();
  });
}

// ---------- cascade diagram ----------

/** [fill, stroke], from the warm-dark tokens in style.css. */
const COLORS = {
  deferral: ["#241d12", "#d9a54a"],
  writeup: ["#241d12", "#d9a54a"],
  system: ["#251512", "#e5675a"],
  function: ["#251512", "#e5675a"],
  melitem: ["#1f1d17", "#b8a978"],
  capability: ["#251512", "#e5675a"],
  other: ["#1c1916", "#8a817a"],
  ok: ["#16201a", "#7db38a"],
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

function drawCascade(el, cascade) {
  const { nodes, edges } = cascade;
  if (nodes.length <= 1) {
    el.innerHTML = '<p class="hint" style="padding:10px">Nothing blocking.</p>';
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
    .map(({ x, y, text, e }) => `<text class="elabel" data-from="${esc(e.from)}" data-to="${esc(e.to)}" x="${x}" y="${y}" text-anchor="middle" fill="#8a817a" font-size="10">${esc(text)}</text>`)
    .join("");
  const nodeSvg = nodes
    .map((n) => {
      const p = pos.get(n.id);
      const [fill, stroke] = colorOf(n);
      const lines = wrap(n.label, 26);
      const detail = wrap(n.detail, 30)[0] ?? "";
      const delay = (layer.get(n.id) ?? 0) * 0.35;
      return `<g class="cnode" data-id="${esc(n.id)}"><g class="node" style="animation-delay:${delay}s"><title>${esc(n.id)}: ${esc(n.detail)}</title>
        <rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${n.kind === "verdict" ? 1.75 : 1}"/>
        ${lines.map((l, i) => `<text x="${p.x + 12}" y="${p.y + 19 + i * 15}" fill="#f7f5f1" font-size="12" font-weight="${n.kind === "verdict" ? 600 : 500}">${esc(l)}</text>`).join("")}
        <text x="${p.x + 12}" y="${p.y + H - 9}" fill="#8a817a" font-size="10">${esc(detail)}</text></g></g>`;
    })
    .join("");
  // Boxes first, wires on top: ports show as whole dots on the box edges, and no wire crosses a box.
  el.innerHTML = `<svg class="chain" width="${width}" height="${bottom - top}" viewBox="0 ${top} ${width} ${bottom - top}" role="img" aria-label="Chain of reasons from defects to the verdict">
    ${nodeSvg}${edgeSvg}${labelSvg}</svg>
    <div class="legend"><span><i style="background:#d9a54a"></i>Deferral · defect</span><span><i style="background:#e5675a"></i>Broken · lost</span><span><i style="background:#b8a978"></i>MMEL rule</span></div>`;
  const svg = el.querySelector("svg");
  for (const g of svg.querySelectorAll(".cnode")) {
    g.addEventListener("pointerenter", () => lightChain(svg, drawn, g.dataset.id, ".cnode", (x) => x.dataset.id));
    g.addEventListener("pointerleave", () => lightChain(svg, drawn, null));
  }
}

// ---------- what-if ----------

function describeChanges(input) {
  if (!input) return "";
  const parts = [
    ...input.repair.map((id) => `repair ${id}`),
    ...input.rectify.map((id) => `fix ${id}`),
    ...input.defer.map((d) => `defer ${d.techLogId} under MEL ${d.melItem}`),
  ];
  return parts.join(", ");
}

function restoreWhatIfInput() {
  const input = state.whatIfInput;
  if (!input || !state.whatIf) return;
  for (const c of document.querySelectorAll("[data-repair]")) c.checked = input.repair.includes(c.dataset.repair);
  for (const s of document.querySelectorAll("[data-writeup]")) {
    const id = s.dataset.writeup;
    const d = input.defer.find((x) => x.techLogId === id);
    s.value = input.rectify.includes(id) ? "rectify" : d ? `defer|${d.melItem}|${d.unit}` : "";
  }
}

function unitFromVia(c) {
  const m = /governs (.+?) named/.exec(c.via ?? "");
  return m ? m[1].split(",")[0].trim() : "1";
}

function renderWhatIfForm(v) {
  const deferrals = v.report.openDeferrals;
  const writeUps = v.openWriteUps;
  if (!deferrals.length && !writeUps.length) return "";
  return `<div class="whatif"><h3>What-if</h3>
    ${deferrals
      .map((d) => `<label class="opt"><input type="checkbox" data-repair="${esc(d.id)}"><span>Repair <b>${esc(d.id)}</b> ${esc(d.title)}<small>Due ${esc(d.dueOn)}</small></span></label>`)
      .join("")}
    ${writeUps
      .map(
        (w) => `<div class="opt"><span><b>${esc(w.id)}</b>: ${esc(w.text)}<small>
          <select data-writeup="${esc(w.id)}">
            <option value="">Leave it open</option>
            <option value="rectify">Fix it</option>
            ${w.candidates.map((c) => `<option value="defer|${esc(c.ata)}|${esc(unitFromVia(c))}">Defer under MEL ${esc(c.ata)} ${esc(c.title)}${c.match === "exact" ? " ✓" : ""}</option>`).join("")}
          </select></small></span></div>`,
      )
      .join("")}
    <div class="actions"><button class="btn" id="run-whatif" title="Runs in a transaction that is rolled back">Rehearse</button></div>
    <div id="whatif-result"></div></div>`;
}

function bindWhatIf(v) {
  const run = $("#run-whatif");
  if (!run) return;
  run.addEventListener("click", async () => {
    const repair = [...document.querySelectorAll("[data-repair]:checked")].map((c) => c.dataset.repair);
    const rectify = [];
    const defer = [];
    for (const s of document.querySelectorAll("[data-writeup]")) {
      if (s.value === "rectify") rectify.push(s.dataset.writeup);
      else if (s.value.startsWith("defer|")) {
        const [, melItem, unit] = s.value.split("|");
        defer.push({ melItem, unit, techLogId: s.dataset.writeup });
      }
    }
    if (!repair.length && !rectify.length && !defer.length) {
      $("#whatif-result").innerHTML = '<div class="result" style="color:var(--nogo)">Pick a fix or deferral first.</div>';
      return;
    }
    run.disabled = true;
    try {
      state.whatIfInput = { repair, rectify, defer };
      state.whatIf = await api("/api/rehearse", { flightId: v.flight.id, repair, rectify, defer });
      renderFlight();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      $("#whatif-result").innerHTML = `<div class="result" style="color:var(--nogo)">${esc(err.message)}</div>`;
    } finally {
      run.disabled = false;
    }
  });
}

// ---------- decision ----------

function renderDecide(v, report) {
  const reasons = report.findings.filter((x) => x.level === "NO_GO" || x.level === "HOLD").map(plainFinding);
  const suggested = report.verdict === "GO" ? "GO" : "HOLD_FOR_ENGINEERING";
  const summary = report.verdict === "GO" ? `${v.flight.number} cleared: every rule passes.` : `${v.flight.number} held: ${[...new Set(reasons)].join(" ")}`;
  const past = v.decisions.map((d) => `<li>${esc(d.id)} <b>${esc(d.verdict)}</b> · ${esc(d.summary)} <span class="who">(${esc(d.by)})</span></li>`).join("");
  return `<div class="whatif decide"><h3>Decision</h3>
    <div class="actions"><select id="decide-verdict">
      ${["NO_GO", "HOLD_FOR_ENGINEERING", "DEFER_AND_GO", "GO"].map((x) => `<option ${x === suggested ? "selected" : ""}>${x}</option>`).join("")}
    </select></div>
    <textarea id="decide-summary" aria-label="Decision summary">${esc(summary)}</textarea>
    <div class="error" id="decide-error"></div>
    <div class="actions"><button class="btn" id="decide-btn" ${state.whatIf ? "disabled title='Go back to the actual state to record a decision'" : ""}>Record decision</button></div>
    ${past ? `<ol class="decisions" style="margin-top:10px">${past}</ol>` : ""}</div>`;
}

function bindDecide(v, report) {
  const btn = $("#decide-btn");
  if (!btn) return;
  $("#decide-summary").addEventListener("input", () => ($("#decide-error").textContent = ""));
  btn.addEventListener("click", async () => {
    const summary = $("#decide-summary").value.trim();
    if (summary.length < 10) {
      $("#decide-error").textContent = "At least 10 characters.";
      return;
    }
    const citedIds = [v.flight.id, ...report.cascade.nodes.map((n) => n.id).filter((id) => id !== "VERDICT")];
    btn.disabled = true;
    try {
      await api("/api/decide", { subjectId: v.flight.id, verdict: $("#decide-verdict").value, summary, citedIds });
      state.view = await api(`/api/flight/${encodeURIComponent(v.flight.id)}`);
      renderFlight();
    } catch (err) {
      $("#decide-error").textContent = err.message;
      btn.disabled = false;
    }
  });
}

// ---------- evidence ----------

function renderEvidence(items) {
  const el = $("#evidence");
  const groups = { image: "Photos", audio: "Voice notes", video: "Video", document: "Documents", page: "MMEL pages" };
  const viaText = (via) => via.filter((t) => !/^[A-Z_]+$/.test(t) || t.includes("-")).slice(-3).join(" → ");
  const card = (e) => {
    const src = `/api/asset/${encodeURIComponent(e.assetId)}`;
    const media =
      e.kind === "image" || e.kind === "page"
        ? `<img src="${src}" alt="${esc(e.title)}" loading="lazy" data-zoom="${esc(e.title)}">`
        : e.kind === "audio"
          ? `<audio controls preload="none" src="${src}"></audio>`
          : e.kind === "video"
            ? `<video controls preload="metadata" src="${src}"></video>`
            : `<a href="${src}" target="_blank" rel="noopener">Open ${esc(e.path.split(".").pop().toUpperCase())}</a>`;
    return `<div class="ev"><div class="title">${esc(e.title)}</div>${media}<div class="via">${esc(viaText(e.via))}</div></div>`;
  };
  el.innerHTML = `<h2>Evidence · ${items.length}</h2>
    ${Object.entries(groups)
      .map(([kind, title]) => {
        const list = items.filter((e) => e.kind === kind);
        if (!list.length) return "";
        const inner = list.map(card).join("");
        return `<div class="ev-group"><h2>${title}</h2>${kind === "page" ? `<div class="thumbs">${inner}</div>` : inner}</div>`;
      })
      .join("")}`;
  for (const img of el.querySelectorAll("img[data-zoom]")) img.addEventListener("click", () => openLightbox(img.src, img.dataset.zoom));
}

function openLightbox(src, caption) {
  $("#lightbox-img").src = src;
  $("#lightbox-caption").textContent = caption;
  $("#lightbox").hidden = false;
}
$("#lightbox-close").addEventListener("click", () => ($("#lightbox").hidden = true));
$("#lightbox").addEventListener("click", (e) => {
  if (e.target.id === "lightbox") $("#lightbox").hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") $("#lightbox").hidden = true;
});

// ---------- search ----------

let searchTimer;
$("#search-form").addEventListener("submit", (e) => e.preventDefault());
$("#search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = $("#search").value.trim();
  const box = $("#search-results");
  if (q.length < 3) {
    box.hidden = true;
    return;
  }
  searchTimer = setTimeout(async () => {
    const r = await api(`/api/search?q=${encodeURIComponent(q)}`);
    const group = (title, list, render) => (list.length ? `<h3>${title}</h3>${list.map(render).join("")}` : "");
    const m = (h) => `<span class="matched">${esc(h.matched.join(" + "))}</span>`;
    box.innerHTML =
      group("Write-ups", r.writeUps, (h) => `<div class="hit"><span>${esc(h.id)}: ${esc(h.title.slice(0, 90))}</span>${m(h)}</div>`) +
      group("Evidence files", r.files, (h) => `<div class="hit" data-asset="${esc(h.id)}" style="cursor:pointer"><span>${esc(h.title)}</span>${m(h)}</div>`) +
      group("MMEL rules", r.mmelReliefs, (h) => `<div class="hit"><span>${esc(h.title)}</span>${m(h)}</div>`) +
      group("MMEL pages", r.mmelPages, (h) => `<div class="hit" data-page="${esc(h.id)}" style="cursor:pointer"><span>${esc(h.title)}</span>${m(h)}</div>`) || '<p class="hint">No matches.</p>';
    box.hidden = false;
    for (const h of box.querySelectorAll("[data-asset]")) h.addEventListener("click", () => window.open(`/api/asset/${encodeURIComponent(h.dataset.asset)}`, "_blank"));
    for (const h of box.querySelectorAll("[data-page]")) h.addEventListener("click", () => openLightbox(`/api/asset/${encodeURIComponent(h.dataset.page)}`, h.textContent));
  }, 350);
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".search")) $("#search-results").hidden = true;
});

// ---------- live feed ----------

function startLive() {
  const es = new EventSource("/api/live");
  es.onmessage = (msg) => {
    const live = JSON.parse(msg.data);
    const badge = $("#live-badge");
    badge.classList.add("on");
    $("#live-source").textContent = "Live";
    badge.title =
      live.source === "relate-follower"
        ? "New decisions arrive through a second Relate process following the database (relate serve --read-only=live)"
        : "New decisions arrive from the app's own connection";
    const list = $("#decisions");
    list.innerHTML = live.decisions
      .map((d) => {
        const isNew = !state.firstLive && !state.knownDecisions.has(d.id);
        return `<li class="${isNew ? "new" : ""}"><b>${esc(d.id)}</b> ${esc(d.verdict)} · ${esc(d.subject)}<div>${esc(d.summary)}</div><div class="who">${esc(d.by)} · ${esc(d.at)}</div></li>`;
      })
      .join("") || '<li class="hint">None yet.</li>';
    const fresh = live.decisions.some((d) => !state.knownDecisions.has(d.id));
    if (!state.firstLive)
      for (const d of live.decisions.filter((x) => !state.knownDecisions.has(x.id)))
        toast(`<b>New decision · ${esc(d.verdict.replace(/_/g, " "))}</b><small>${esc(d.subject)} · ${esc(d.by)}</small>`);
    for (const d of live.decisions) state.knownDecisions.add(d.id);
    if (fresh && !state.firstLive && state.flightId && !state.whatIf) selectFlight(state.flightId);
    state.firstLive = false;
  };
  es.onerror = () => {
    $("#live-badge").classList.remove("on");
    $("#live-source").textContent = "Reconnecting";
  };
}

await loadFleet();
startLive();
// Open the flight in the address (#DG101-20261130), else the demo flight, else the first NO-GO.
const wanted = decodeURIComponent(location.hash.slice(1));
const pick =
  document.querySelector(`.flight-btn[data-flight="${CSS.escape(wanted)}"]`) ??
  document.querySelector('.flight-btn[data-flight="DG101-20261130"]') ??
  document.querySelector(".flight-btn .pill.NO_GO")?.closest(".flight-btn");
if (pick) selectFlight(pick.dataset.flight);
