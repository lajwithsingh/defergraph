// Dispatch page, one flight at a time, in tabs: Summary (the trip and the answer), Why (the graph that
// produced it), Evidence, Decisions, Details (codes and rule paths) and Rehearse (the 3D sandbox).
// Why and Rehearse can preview repairs using the rolled-back dispatch simulation.
import { mountHologram } from "/hologram.js";
import { drawCascade } from "/cascade-view.js";
import { CITY, PLANE, photoPage, photoUrl } from "/photos.js";
import { mountStage } from "/stage.js";
import { mountRecovery } from "/recovery.js";
import { layoutWhyLanes, mountWhyGraph, whyCamera, whyGraphHtml, whyZoomHtml } from "/why-graph.js";
import { activateTab, bindTabs } from "/tabs.js";
import { assetUrl, esc, seg, vcls, vword, wayLabel, webUrl } from "/common.js";
import { melItemButton } from "/mel-reference.js";

const cap = (s) => String(s ?? "").replace(/^./, (c) => c.toUpperCase());

/** Lane names, kept to a word or two. */
const LANE_SHORT = { broken: "Broken", effect: "Knock-on", rule: "Rulebook", need: "Flight needs", answer: "Answer" };
const KIND_LABEL = { image: "Photo", audio: "Voice note", video: "Video", document: "Document", page: "Rulebook page" };

// What the page is showing right now. Survives re-renders from the live feed.
const st = { flightId: null, base: null, selected: null, tab: "summary", stage: null, stageFor: null, ui: null, ways: new Map(), swaps: new Map(), waysP: new Map(), defects: new Map(), holo: null, shownFlight: null, shownGraph: null };
let graphView = localStorage.getItem("dg-mode") === "engineer" ? "engineer" : "story";

const presetOfWay = (w) => (w.kind === "tail_swap" ? { swap: w.aircraftId } : { repair: w.close ?? [], rectify: w.rectify ?? [] });

function whenWord(date, today) {
  const d = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);
  return d === 0 ? "Today" : d === 1 ? "Tomorrow" : d === -1 ? "Yesterday" : date;
}

/** The trip as text. */
function tripHtml(view, f) {
  const sched = view.flight.departs ? ` · ${view.flight.departs.slice(11, 16)}–${view.flight.arrives.slice(11, 16)} UTC` : "";
  return `<div class="sv-trip"><div class="sv-kicker">${esc(f.number)} · ${esc(cap(f.when))}${esc(sched)}</div>
        <h2><span class="sv-mask"><span class="sv-line">${esc(f.from)} <span class="sv-arrow">→</span> ${esc(f.to)}</span></span></h2>
        <p>${esc(cap(f.kind))}.</p>${routeLine(view.route)}</div>`;
}

/** The aircraft viewer with its faults marked. */
function airHtml(view) {
  return `<div class="sv-air sv-holo-wrap">
        <div class="sv-holo" id="sv-holo" aria-hidden="false"></div>
        <div class="sv-holo-cap"><span><b>${esc(view.report.model)}</b> ${esc(view.report.aircraftId)}</span>
          <ul class="sv-holo-list" id="sv-holo-list"><li class="sv-muted">Checking what is broken…</li></ul></div>
      </div>`;
}

function flightPhotos(view) {
  const airports = [...new Set([view.flight.from, view.flight.to])];
  const images = airports.map((airport) => ({ photo: CITY[airport], label: airport, size: "lg" }));
  images.push({ photo: PLANE[view.report.typeId], label: view.report.model, size: "sm" });
  const available = images.filter(({ photo }) => photo);
  if (!available.length) return "";
  return `<details class="sv-words flight-photos"><summary>Airport and aircraft photos</summary>
    <div class="flight-photo-grid">${available.map(({ photo, label, size }) => `<figure>
      <img src="${photoUrl(photo, size)}" alt="${esc(photo.alt)}" loading="lazy" decoding="async">
      <figcaption><b>${esc(label)}</b><a href="${esc(photoPage(photo))}" target="_blank" rel="noopener">Photo credit</a></figcaption>
    </figure>`).join("")}</div></details>`;
}

/** The list under the aircraft viewer: the same marks, in words. */
function defectListHtml(defects) {
  if (!defects) return `<li class="sv-muted">Checking what is broken…</li>`;
  if (defects.error) return `<li class="sv-muted">${esc(defects.error)}</li>`;
  if (!defects.length) return `<li class="sv-ok-t">Nothing broken on this aircraft.</li>`;
  return defects
    .map((d) => `<li><i class="sv-holo-dot ${d.kind === "write-up" ? "new" : ""}"></i><span><b>${esc(d.systemName || d.system)}</b> ${esc(d.kind === "write-up" ? "reported, not yet dealt with" : d.dueOn ? `deferred until ${d.dueOn}` : "deferred")}</span></li>`)
    .join("");
}

/** GO green, HOLD amber, NO-GO red. */
const verdictTitle = (v) => (v === "GO" ? "Can go" : v === "HOLD" ? "HOLD: check before release" : "Can't go");

function verdictPanel(story) {
  const go = story.verdict === "GO";
  const hold = story.verdict === "HOLD";
  const reasons = story.reasons ?? [];
  return `<div class="sv-verdict ${vcls(story.verdict)}">
    <div class="sv-vhead"><div class="sv-vcap">${go ? "GO" : hold ? "HOLD" : "NO-GO"}</div>
      <div class="sv-vword">${vword(story.verdict)}</div>
      ${hold ? `<div class="sv-vsub">Check before release</div>` : ""}</div>
    ${!go ? `<ol class="sv-vreasons">${reasons.map((r) => `<li>${esc(r.headline)}</li>`).join("")}</ol>` : ""}
    ${(story.watch ?? []).map((w) => `<div class="sv-watch">${esc(w)}</div>`).join("")}
    ${!go ? `<div class="sv-ways" id="sv-ways">${waysHtml(st.ways.get(st.flightId))}</div>` : ""}
    <div class="sv-verdict-actions">
      <button class="sv-rehearse" id="sv-rehearse" title="Try repairs, deferrals and swaps. Nothing is saved.">Rehearse<span>3D</span></button>
      ${!go ? '<button type="button" class="btn secondary" id="sv-compare">Compare recovery plans</button>' : ""}
      <button type="button" class="btn secondary" id="sv-ask" aria-controls="ask-panel">Ask about this flight</button>
    </div>
  </div>`;
}

/** The smallest changes that make the flight go, each proved by a rolled-back rehearsal on the server. */
function waysHtml(res) {
  const head = `<div class="sv-ways-head">Ways to go</div>`;
  if (!res) return `${head}<div class="sv-muted">Searching…</div>`;
  if (res.error) return `${head}<div class="sv-muted">${esc(res.error)}</div>`;
  if (!res.ways.length) return `${head}<div class="sv-muted">None within two repairs or a swap.</div>`;
  const swaps = st.swaps.get(st.flightId);
  return `${head}<ul>${res.ways
    .map((w, i) => {
      const swap = w.kind === "tail_swap" ? swaps?.options?.find((o) => o.aircraftId === w.aircraftId) : null;
      return `<li title="${esc(w.plain)}"><span class="sv-way-dot ${vcls(w.verdictAfter)}" title="${esc(verdictTitle(w.verdictAfter))}"></span>
        <span>${esc(wayLabel(w, swap))}${swap ? `<small class="sv-swap-out ${swap.outcome}">${esc(swap.summary)}</small>` : ""}</span>
        <span class="sv-way-btns"><button class="sv-try" data-way="${i}" title="Try it in Rehearse">Try</button></span></li>`;
    })
    .join("")}</ul><div class="sv-ways-foot">${res.tried} options checked · nothing saved</div>`;
}

function whyDetail(graph, node, fixes) {
  if (!node) return '<p class="sv-muted">No graph details for this flight.</p>';
  const connections = graph.edges.filter((edge) => edge.from === node.id || edge.to === node.id).map((edge) => {
    const outgoing = edge.from === node.id;
    const other = graph.nodes.find((n) => n.id === (outgoing ? edge.to : edge.from));
    if (!other) return "";
    return `<li><span class="sv-kicker">${esc(edge.label)}</span><b>${outgoing ? "To" : "From"} ${esc(other.title)}</b></li>`;
  }).join("");
  const category = graph.lanes.find((lane) => lane.id === node.lane)?.title;
  const paragraphs = node.lane === "rule" || node.lane === "broken" ? [node.sub, node.explain] : [node.explain || node.sub];
  return `<div class="why-card sv-detail tone-${esc(node.tone)}">
    <header><div class="sv-kicker">${esc(category)}</div><h4>${esc(node.title)}</h4></header>
    <div class="why-card-body">
      ${[...new Set(paragraphs.filter(Boolean))].map((p) => `<p class="sv-vsub">${esc(p)}</p>`).join("")}
      ${node.tech ? `<div class="sv-tech"><code>${esc(node.tech)}</code></div>` : ""}
      ${node.repair || node.evidence.length ? `<div class="actions">
        ${node.evidence.length ? `<button type="button" class="sv-try" data-why-files>View evidence (${node.evidence.length})</button>` : ""}
        ${node.repair ? `<button type="button" class="sv-try" data-try="${esc(node.repair)}">${fixes.has(node.repair) ? "Undo fix" : "Rehearse fix"}</button>` : ""}
      </div>` : ""}
      ${connections ? `<h5 class="sv-kicker">Connections</h5><ul class="why-connections">${connections}</ul>` : ""}
    </div></div>`;
}

function whyPaneHtml(story, whyLanes, selected, fixes) {
  const graph = story.graph;
  const edgeTones = new Set(graph.edges.map((e) => e.tone));
  const engineer = graphView === "engineer";
  const graphHtml = engineer
    ? '<div class="engineer-scroll" data-engineer-graph tabindex="0" role="region" aria-label="Scrollable dispatch cascade"></div>'
    : `${whyGraphHtml(whyLanes, selected, story.verdict)}<p class="sv-kicker why-hint" id="why-camera-help">Drag aircraft to turn · Drag labels to move · Drag grid to orbit · <span>Shift-drag to pan · Scroll to zoom</span><span>Two fingers to pan or pinch to zoom</span></p>`;
  return `<header class="sv-sheet-head why-head">
        ${seg("graph-view", "Graph view", graphView, [["story", "Simple"], ["engineer", "Engineer"]])}
        <label class="sv-kicker" for="why-point">Graph item</label>
        <select class="dispatch-select" id="why-point">${whyLanes.map((lane) => `<optgroup label="${esc(lane.title)}">${lane.nodes.map((n) => `<option value="${esc(n.id)}" ${n.id === selected ? "selected" : ""}>${esc(n.title)}</option>`).join("")}</optgroup>`).join("")}</select>
        <div class="sv-legend">${[["bad", "Blocks"], ["warn", "Check"], ["ok", "Clear"]].filter(([tone]) => edgeTones.has(tone)).map(([tone, label]) => `<span class="${tone}"><i></i>${label}</span>`).join("")}</div>
        ${engineer ? "" : whyZoomHtml}</header>
        ${fixes.size ? `<div class="why-simulation"><span class="sv-kicker">Simulated verdict</span>
          <b class="chip ${vcls(story.verdict)}">${esc(story.verdict.replaceAll("_", "-"))}</b>
          <details><summary>${fixes.size} ${fixes.size === 1 ? "fix" : "fixes"} applied</summary>
            <div class="actions">${[...fixes].map(([key, name]) => `<button type="button" class="sv-try" data-try="${esc(key)}">Undo ${esc(name)} · ${esc(key.split(":")[1])}</button>`).join("")}</div>
          </details><button type="button" class="sv-try" data-clear-fixes>Clear fixes</button></div>` : ""}
        <div class="why-body"><div class="sv-graphwrap">${graphHtml}</div>
        <aside class="why-rail" aria-label="Graph details"><div id="sv-why-detail">${whyDetail(graph, graph.nodes.find((n) => n.id === selected), fixes)}</div><p class="sv-vsub" role="status" data-fix-status></p></aside></div>${reasonsHtml(story)}`;
}

function detailHtml(n) {
  if (!n) return `<p class="sv-muted">Select a box in the chain.</p>`;
  const media = n.evidence
    .map((e) => {
      const src = assetUrl(e.assetId);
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

/** The tabs. The chosen tab stays chosen from flight to flight. */
export const TABS = [
  ["summary", "Summary"],
  ["why", "Why"],
  ["evidence", "Evidence"],
  ["decisions", "Decisions"],
  ["details", "Details"],
  ["rehearse", "Rehearse"],
  ["recovery", "Recovery"],
];

function tabsHtml(counts) {
  return `<div class="sv-tabs" role="tablist" aria-label="Flight">${TABS.map(
    ([id, label]) =>
      `<button type="button" role="tab" id="tab-${id}" aria-controls="pane-${id}" aria-selected="${st.tab === id}" tabindex="${st.tab === id ? 0 : -1}" data-tab="${id}">${label}${counts[id] ? `<em>${counts[id]}</em>` : ""}${id === "rehearse" ? '<span class="sv-3d">3D</span>' : ""}</button>`,
  ).join("")}</div>`;
}

const pane = (id, body) => `<div class="sv-pane pane-${id}" role="tabpanel" id="pane-${id}" aria-labelledby="tab-${id}" data-pane="${id}" ${st.tab === id ? "" : "hidden"}>${body}</div>`;

/** Every box that has files, in graph order, beside the files of the chosen one. */
function evidenceHtml(graph) {
  const order = new Map(graph.lanes.map((l, i) => [l.id, i]));
  const withFiles = graph.nodes.filter((n) => n.evidence.length).sort((a, b) => (order.get(a.lane) ?? 9) - (order.get(b.lane) ?? 9));
  if (!withFiles.length) return `<p class="sv-muted">No files for this flight.</p>`;
  const sel = withFiles.find((n) => n.id === st.selected) ?? withFiles[0];
  return `<div class="sv-evwrap">
    <ul class="sv-evlist" aria-label="Boxes with files">${withFiles
      .map((n) => `<li><button type="button" class="${n.id === sel.id ? "on" : ""}" aria-pressed="${n.id === sel.id}" data-ev="${esc(n.id)}"><small>${esc(LANE_SHORT[n.lane] ?? n.lane)}</small><b>${esc(n.title)}</b><span>${n.evidence.length}</span></button></li>`)
      .join("")}</ul>
    <div class="sv-detail">${detailHtml(sel)}</div>
  </div>`;
}

/** The same chains as sentences, folded away until asked for. */
function reasonsHtml(story) {
  const reasons = story.reasons ?? [];
  if (!reasons.length) return "";
  return `<details class="sv-words"><summary>Explain in words</summary><ol class="sv-plain">${reasons
    .map((r) => `<li><b>${esc(r.headline)}.</b> ${r.steps.map((s) => esc(s.text)).join(" ")}</li>`)
    .join("")}</ol></details>`;
}

function decisionCitation(citation, graph) {
  const { id, label, title, aircraftType, item } = citation;
  const text = title || id;
  if ((label === "MelItem" || label === "Relief") && aircraftType && item) {
    return melItemButton(aircraftType, item, `MMEL ${item} · ${text}`, label === "Relief" ? id : "");
  }
  if (label === "Asset") {
    return `<a class="sv-try mel-item-link" href="${assetUrl(id)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  }
  const node = graph.nodes.find((entry) => entry.members?.includes(id));
  return node
    ? `<button class="sv-try mel-item-link" type="button" data-citation-node="${esc(node.id)}" title="${esc(id)}">${esc(text)}</button>`
    : `<code>${esc(id)}</code>`;
}

function decisionsHtml(decisions, graph) {
  if (!decisions.length) return `<p class="sv-muted">None yet.</p>`;
  return decisions
    .map(
      (d) => `<div class="sv-decision"><div class="sv-dtop"><span class="sv-dverdict v-${esc(d.verdict)}">${esc(cap(d.verdict.replace(/_/g, " ").toLowerCase()))}</span>
        <span class="sv-muted">by ${esc(d.by)}${d.at ? ` · ${esc(String(d.at).slice(0, 16).replace("T", " "))}` : ""}</span></div>
        <div>${esc(d.summary)}</div>
        ${d.citations?.length ? `<details class="decision-citations"><summary>Cited records (${d.citations.length})</summary>
          <ul class="mel-links">${d.citations.map((citation) => `<li>${decisionCitation(citation, graph)}</li>`).join("")}</ul>
        </details>` : ""}</div>`,
    )
    .join("");
}

/**
 * Render the flight in `view`. ui = { openLightbox, defects, swaps, rehearse, flightOn, onTab(tab) }.
 * opts.tab picks the tab to show (from the address); opts.preset opens Rehearse with those changes.
 */
export function renderStory(root, view, ui, opts = {}) {
  if (st.flightId !== view.flight.id) {
    st.flightId = view.flight.id;
    st.selected = null;
    st.whyCamera = whyCamera();
  }
  if (opts.tab && TABS.some(([id]) => id === opts.tab)) st.tab = opts.tab;
  st.base = view;
  st.ui = ui;
  const story = view.story;
  const graph = story.graph;
  const f = view.story.flight;
  if (!st.selected || !graph.nodes.some((n) => n.id === st.selected)) {
    const blocker = story.verdict !== "GO" && graph.nodes.find((n) => n.lane === "broken" && n.tone === "bad");
    const initial = blocker || graph.nodes.find((n) => n.lane === "answer") || graph.nodes[0];
    st.selected = initial?.id ?? null;
  }
  const baseline = JSON.stringify([view.flight.id, view.report.aircraftId, story.verdict, graph]);
  if (st.whyTrial?.baseline !== baseline) {
    st.whyTrial = { baseline, fixes: new Map(), result: null, selected: null, pending: false, error: "" };
  }
  const trial = st.whyTrial;
  const graphKey = `${view.flight.id}|${story.verdict}`;
  root.classList.toggle("fresh-flight", st.shownFlight !== view.flight.id);
  root.classList.toggle("fresh-graph", st.shownGraph !== graphKey);
  st.shownFlight = view.flight.id;
  st.shownGraph = graphKey;

  // A live refresh of the same flight keeps the sandbox as it is; a new flight starts a new one.
  const keep = st.stageFor === view.flight.id ? st.stage : null;
  if (keep) keep.el.remove();
  else {
    st.stage?.destroy();
    st.stage = null;
    st.stageFor = null;
  }

  st.whyScene?.destroy();
  st.whyScene = null;
  st.recovery?.destroy();
  st.recovery = null;
  root.innerHTML = `
    <section class="sv-tabbed">
      ${tabsHtml({ evidence: new Set(graph.nodes.flatMap((n) => n.evidence.map((e) => e.assetId))).size, decisions: (view.decisions ?? []).length })}
      ${pane("summary", `<div class="sv-hero">${tripHtml(view, f)}${verdictPanel(story)}${airHtml(view)}</div>${flightPhotos(view)}`)}
      ${pane("why", "")}
      ${pane("evidence", evidenceHtml(graph))}
      ${pane("decisions", `<div class="sv-declist">${decisionsHtml(view.decisions ?? [], graph)}</div><div id="sv-decide-body"></div>`)}
      ${pane("details", `<div class="sv-details-body" id="sv-details-body"></div>`)}
      ${pane("rehearse", "")}
      ${pane("recovery", "")}
    </section>`;
  const rehearsePane = root.querySelector("#pane-rehearse");
  if (keep) rehearsePane.append(keep.el);

  /** The sandbox is built the first time Rehearse opens; a preset (from a Try button) replaces its changes. */
  const rehearse = (preset) => {
    if (!st.stage) {
      st.stage = mountStage(rehearsePane, view, {
        preset,
        data: view.report.verdict === "GO" ? Promise.resolve(null) : waysFor(view.flight.id, ui),
        rehearse: ui.rehearse,
        defects: ui.defects,
        flightOn: ui.flightOn,
      });
      st.stageFor = view.flight.id;
    } else if (preset) st.stage.apply(preset);
  };
  const tablist = root.querySelector(".sv-tabs");
  const showTab = (id, { focus = false, preset } = {}) => {
    if (!activateTab(tablist, `tab-${id}`, { focus })) return;
    st.tab = id;
    if (id === "why") openGraph();
    revealTab(root);
    if (id === "rehearse") rehearse(preset);
    if (id === "recovery") openRecovery();
    ui.onTab?.(id);
  };
  function openRecovery() {
    st.recovery ??= mountRecovery(root.querySelector("#pane-recovery"), view.flight.id, ui, {
      detailHtml, reasonsHtml, onWhy: () => showTab("why", { focus: true }),
    });
  }
  st.showTab = showTab;
  st.selectNode = selectNode;
  bindTabs(tablist, (tab, options) => showTab(tab.dataset.tab, options));
  if (st.tab === "rehearse") rehearse(opts.preset);
  if (st.tab === "recovery") openRecovery();
  requestAnimationFrame(() => revealTab(root));
  const evPane = root.querySelector("#pane-evidence");
  const whyPane = root.querySelector("#pane-why");
  function updateFixStatus() {
    const status = whyPane.querySelector("[data-fix-status]");
    if (status) status.textContent = trial.pending ? "Recalculating dispatch…" : trial.error;
    for (const button of whyPane.querySelectorAll("[data-try], [data-clear-fixes]")) button.disabled = trial.pending;
  }
  function selectNode(id) {
    const current = trial.result ?? story;
    const node = current.graph.nodes.find((n) => n.id === id);
    if (!node) return;
    trial.selected = id;
    whyPane.querySelector("#why-point").value = id;
    st.whyScene?.select(id);
    whyPane.querySelector("#sv-why-detail").innerHTML = whyDetail(current.graph, node, trial.fixes);
    updateFixStatus();
    if (graph.nodes.some((n) => n.id === id)) {
      st.selected = id;
      evPane.innerHTML = evidenceHtml(graph);
    }
  }
  function openGraph() {
    const current = trial.result ?? story;
    const lanes = layoutWhyLanes(current.graph, st.base?.story.graph).filter((lane) => lane.nodes.length);
    const selected = current.graph.nodes.find((n) => n.id === (trial.selected ?? st.selected))
      ?? current.graph.nodes.find((n) => n.lane === "answer") ?? current.graph.nodes[0];
    trial.selected = selected?.id;
    st.whyScene?.destroy();
    st.whyScene = null;
    whyPane.innerHTML = whyPaneHtml(current, lanes, trial.selected, trial.fixes);
    if (graphView === "engineer") drawCascade(whyPane.querySelector("[data-engineer-graph]"), trial.cascade ?? view.report.cascade);
    else st.whyScene = mountWhyGraph(whyPane, lanes, current.graph.edges, current.verdict, st.whyCamera, trial.selected, selectNode, view.report.model);
    updateFixStatus();
  }
  // A live refresh may replace the pane while a simulation is running.
  trial.refresh = () => {
    if (whyPane.isConnected && st.tab === "why") openGraph();
  };
  async function rehearseFix(key) {
    if (trial.pending) return;
    const next = new Map(trial.fixes);
    if (!key) next.clear();
    else if (next.has(key)) next.delete(key);
    else {
      const component = (trial.result ?? story).graph.nodes.find((node) => node.repair === key);
      if (!component) return;
      next.set(key, component.title);
    }
    trial.error = "";
    trial.pending = true;
    updateFixStatus();
    try {
      let result = null, cascade = null;
      if (next.size) {
        const changes = { repair: [], rectify: [] };
        for (const fix of next.keys()) {
          const [kind, id] = fix.split(":");
          changes[kind].push(id);
        }
        const response = await ui.rehearse({ flightId: view.flight.id, ...changes });
        result = response.story;
        cascade = response.after.cascade;
      }
      trial.fixes = next;
      trial.result = result;
      trial.cascade = cascade;
    } catch (error) {
      trial.error = `Could not rehearse the fix. ${error.message}`;
    } finally {
      trial.pending = false;
      if (st.whyTrial === trial) trial.refresh();
    }
  }
  if (st.tab === "why") openGraph();
  root.querySelector("#pane-decisions").addEventListener("click", (event) => {
    const citation = event.target.closest("[data-citation-node]");
    if (!citation) return;
    showTab("why");
    selectNode(citation.dataset.citationNode);
    whyPane.querySelector("#why-point").focus();
  });
  whyPane.addEventListener("change", (e) => {
    if (e.target.id === "why-point") selectNode(e.target.value);
  });
  whyPane.addEventListener("click", (e) => {
    const mode = e.target.closest('[data-f="graph-view"]');
    if (mode && graphView !== mode.dataset.v) {
      graphView = mode.dataset.v;
      localStorage.setItem("dg-mode", graphView);
      openGraph();
      whyPane.querySelector('[data-f="graph-view"][aria-pressed="true"]').focus({ preventScroll: true });
    }
    if (e.target.closest("[data-why-files]")) showTab("evidence", { focus: true });
    const repair = e.target.closest("[data-try]");
    if (repair) void rehearseFix(repair.dataset.try);
    if (e.target.closest("[data-clear-fixes]")) void rehearseFix(null);
  });
  evPane.addEventListener("click", (e) => {
    const item = e.target.closest("[data-ev]");
    if (item) {
      st.selected = item.dataset.ev;
      trial.selected = st.selected;
      evPane.innerHTML = evidenceHtml(graph);
      evPane.querySelector(".on")?.focus({ preventScroll: true });
    }
    const img = e.target.closest("img[data-zoom]");
    if (img) ui.openLightbox(img.src, img.dataset.zoom);
  });
  enableMotion(root);
  mountAircraft(root, view, ui);
  root.querySelector("#sv-rehearse")?.addEventListener("click", () => showTab("rehearse"));
  root.querySelector("#sv-compare")?.addEventListener("click", () => showTab("recovery", { focus: true }));
  root.querySelector("#sv-ask")?.addEventListener("click", (event) => ui.openAssistant(event.currentTarget));
  bindWays(root, ui);
}

/** Mount the aircraft viewer with the current defects. */
function mountAircraft(root, view, ui) {
  const el = root.querySelector("#sv-holo");
  if (!el) return;
  st.holo?.destroy();
  const tail = view.report.aircraftId;
  const show = (defects) => {
    const list = root.querySelector("#sv-holo-list");
    if (list) list.innerHTML = defectListHtml(defects);
    st.holo?.update(Array.isArray(defects) ? defects : []);
  };
  st.holo = mountHologram(el, Array.isArray(st.defects.get(tail)) ? st.defects.get(tail) : [], { model: view.report.model });
  if (st.defects.has(tail)) return show(st.defects.get(tail));
  st.defects.set(tail, null);
  ui.defects(tail)
    .then((r) => r.defects)
    .catch((err) => ({ error: err.message }))
    .then((d) => {
      st.defects.set(tail, d);
      if (st.base?.report.aircraftId === tail) show(d);
    });
}

/**
 * The ways to go and the swap options for a flight, loaded once and shared with the rehearsal stage.
 * Resolves to { ways, swaps }.
 */
export function waysFor(flightId, ui) {
  if (!st.waysP.has(flightId)) {
    const swaps = ui.swaps(flightId).catch(() => null);
    const ways = fetch(`/api/ways/${encodeURIComponent(flightId)}`)
      .then(async (r) => (r.ok ? r.json() : { error: (await r.json()).error ?? `HTTP ${r.status}` }))
      .catch((err) => ({ error: String(err.message ?? err) }));
    st.waysP.set(
      flightId,
      Promise.all([ways, swaps]).then(([w, s]) => {
        st.ways.set(flightId, w);
        st.swaps.set(flightId, s);
        return { ways: w, swaps: s };
      }),
    );
  }
  return st.waysP.get(flightId);
}

/** On a narrow screen the tab row scrolls; keep the chosen tab in sight. */
function revealTab(root) {
  const strip = root.querySelector(".sv-tabs");
  const on = strip?.querySelector('[aria-selected="true"]');
  if (!on || strip.scrollWidth <= strip.clientWidth) return;
  const a = on.getBoundingClientRect();
  const b = strip.getBoundingClientRect();
  if (a.left < b.left || a.right > b.right) strip.scrollLeft += a.left - b.left - (strip.clientWidth - a.width) / 2;
}

/** Show a tab of the flight already on the page (Back and Forward between tabs). */
export function selectTab(id, nodeId) {
  st.showTab?.(id);
  if (id === "why" && nodeId) st.selectNode?.(nodeId);
}

/** Load the ways after the page has rendered, so they never slow the first paint. */
function bindWays(root, ui) {
  const box = root.querySelector("#sv-ways");
  if (!box) return;
  const flightId = st.flightId;
  const res = st.ways.get(flightId);
  if (!res) {
    waysFor(flightId, ui).then(({ ways }) => {
      const live = root.querySelector("#sv-ways");
      if (live && st.flightId === flightId) {
        live.innerHTML = waysHtml(ways);
        bindWays(root, ui);
      }
    });
    return;
  }
  for (const b of box.querySelectorAll(".sv-try")) {
    b.addEventListener("click", () => {
      const way = res.ways?.[Number(b.dataset.way)];
      if (way) st.showTab?.("rehearse", { preset: presetOfWay(way) });
    });
  }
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


/** A short pop-up when a decision lands, so the live moment is impossible to miss. */
export function toast(text) {
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = text;
  document.body.append(el);
  setTimeout(() => el.classList.add("out"), 5000);
  setTimeout(() => el.remove(), 6000);
}

const ROUTE_CAPABILITY = {
  ETOPS: "ETOPS",
  ETOPS_BEYOND_120: "ETOPS beyond 120 min",
  RVSM: "RVSM",
  CAT_IIIA: "CAT IIIA",
  KNOWN_ICING: "Flight into known icing",
};
const routeCapabilities = (values) => values.map((value) => ROUTE_CAPABILITY[value] ?? value).join(", ") || "None";
const routeNumber = (value) => value.toLocaleString("en-US");

/** Route calculations, coverage and their data source, read back from the graph. */
function routeLine(route) {
  if (!route) return "";
  const need = route.routeCapabilities.includes("ETOPS_BEYOND_120") ? "ETOPS beyond 120 min"
    : route.routeCapabilities.includes("ETOPS") ? "ETOPS" : "no ETOPS needed";
  const source = webUrl(route.source?.url);
  const point = route.farthest;
  return `<details class="sv-route-detail">
    <summary class="sv-route-mini">Route coverage · ${point.minutes} min on one engine · ${need}</summary>
    <p>${esc(route.plain)}</p>
    <dl class="route-facts">
      <dt>Route distance</dt><dd>${routeNumber(route.distanceNm)} nm</dd>
      <dt>Farthest point from an adequate airport</dt><dd>${point.lat.toFixed(2)}°, ${point.lon.toFixed(2)}° · ${routeNumber(point.alongNm)} nm from departure</dd>
      <dt>Flight plan</dt><dd>${esc(routeCapabilities(route.declaredCapabilities))}</dd>
      <dt>Required by the route</dt><dd>${esc(routeCapabilities(route.routeCapabilities))}</dd>
      ${route.addedByRoute.length ? `<dt>Added from route coverage</dt><dd>${esc(routeCapabilities(route.addedByRoute))}</dd>` : ""}
    </dl>
    ${route.alternates.length ? `<h3>En-route alternates (${route.alternates.length})</h3>
      <ul class="route-alternates">${route.alternates.map((alternate) => `<li>
        <b>${esc(alternate.icao)} · ${esc(alternate.name)}</b>
        <span>${routeNumber(alternate.closestNm)} nm from route · ${alternate.closestMinutes} min${alternate.critical ? " · Critical alternate" : ""}</span>
      </li>`).join("")}</ul>` : ""}
    ${source ? `<a class="sv-try mel-item-link" href="${esc(source)}" target="_blank" rel="noopener">Airport source · ${esc(route.source.title)}</a>` : ""}
  </details>`;
}
