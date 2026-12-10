import { assetUrl, dayLabel, esc, hhmm, sortHeading, tailShort, VERDICT_ORDER, verdictChip, vword } from "/common.js";
import { layoutWhyLanes, mountWhyGraph, whyCamera, whyGraphHtml, whyZoomHtml } from "/why-graph.js";
import { rotationTraceHtml } from "/rotation-trace.js";
import { activateTab, bindTabs } from "/tabs.js";

const OBJECTIVES = [["flight", "Get this flight out"], ["schedule", "Recover the schedule"]];
const RECOVERY_TABS = [["plans", "Plans"], ["flights", "Flight outcomes"], ["trace", "Swap trace"]];
const PAGE_SIZE = 5;
const TRACE_LOADING = "Tracing the simulated assignments…";
const collator = new Intl.Collator("en", { numeric: true });
const repairIds = (plan) => [...plan.close, ...plan.rectify];
const planName = (plan) => {
  if (plan.kind === "tail_swap") return `Swap to ${tailShort(plan.aircraftId)}`;
  return plan.steps ? `Fix ${repairIds(plan).join(" + ")}` : "Keep scheduled aircraft";
};

function tabsHtml(selected, hasSwap) {
  const tabs = RECOVERY_TABS.filter(([id]) => id !== "trace" || hasSwap);
  return `<div class="recovery-tab-bar"><div class="seg" role="tablist" aria-label="Recovery views">${tabs.map(([id, label]) => {
    const active = selected === id;
    return `<button type="button" role="tab" id="recovery-tab-${id}" aria-controls="recovery-${id}" aria-selected="${active}"
      tabindex="${active ? 0 : -1}" data-recovery-tab="${id}">${label}</button>`;
  }).join("")}</div></div>`;
}

const paneAttrs = (id, selected) => `role="tabpanel" id="recovery-${id}" data-recovery-pane="${id}"
  aria-labelledby="recovery-tab-${id}" tabindex="0"${id === selected ? "" : " hidden"}`;

function planPicker(label, plans, selected) {
  return `<label class="recovery-picker"><span class="sv-kicker">${label}</span>
    <select class="dispatch-select" data-plan="${label}">${plans.map((plan) =>
      `<option value="${esc(plan.id)}" ${plan.id === selected?.id ? "selected" : ""}>${esc(planName(plan))}</option>`).join("")}</select></label>`;
}

function planSummary(plan, total, flightId) {
  const newlyBlocked = plan.flights.filter((leg) => plan.newlyBlocked.includes(leg.id));
  const handoff = `/api/recovery/${encodeURIComponent(flightId)}?${new URLSearchParams({ plan: plan.id, format: "handoff" })}`;
  return `<section class="recovery-plan">
    <div class="recovery-plan-verdict">${verdictChip(plan.verdictAfter)} <p class="stg-ok"><b>${plan.counts.GO} of ${total}</b> flights can go</p></div>
    ${newlyBlocked.length ? `<p class="stg-broken"><b>${newlyBlocked.length} newly blocked</b> · ${esc(newlyBlocked.map((leg) => leg.number).join(", "))}</p>` : ""}
    ${plan.counts.HOLD ? `<p class="stg-muted">${plan.counts.HOLD} on hold</p>` : ""}
    <div class="recovery-actions">
      ${plan.kind === "tail_swap" ? '<button class="sv-try" type="button" data-open-trace aria-controls="recovery-trace">Trace swap impact</button>' : ""}
      <a class="sv-try recovery-handoff" href="${esc(handoff)}" download>Download ${plan.kind === "tail_swap" ? "swap" : "repair"} handoff</a>
    </div>
  </section>`;
}

function outcomeCell(leg, plan, baseline, label) {
  const newlyBlocked = leg.verdict === "NO_GO" && baseline.verdict !== "NO_GO";
  return `<td class="t-st t-ac">
    <button type="button" class="recovery-result" data-inspect="${esc(leg.id)}" data-option="${esc(plan)}"
      aria-controls="recovery-inspect" ${newlyBlocked ? "data-regression" : ""}
      aria-label="${esc(`Inspect ${leg.number}, ${label}, ${newlyBlocked ? "newly blocked" : vword(leg.verdict)}, ${leg.aircraftId}`)}">
      ${verdictChip(leg.verdict)} <b>${esc(tailShort(leg.aircraftId))}</b>
    </button></td>`;
}

export function mountRecovery(host, flightId, ui, { detailHtml, reasonsHtml, onWhy }) {
  let result, repair, swap, preview, scene, activeRequest = 0, editRequest = 0;
  let view = "plans";
  let tracePlanId, traceData = null, traceQuery = "", traceStatus = "", traceRequest = 0;
  const traceExample = flightId === "DG101-20261130";
  let objective = "flight";
  let sort = "departs", direction = 1, page = 0;
  let alive = true;

  function renderTable() {
    const { baseline } = result;
    const selected = [preview ?? repair, swap].filter(Boolean);
    const departure = (i) => baseline[i].departs;
    const columns = [
      ["flight", "Flight", (i) => baseline[i].number],
      ["route", "Route", (i) => `${baseline[i].from} ${baseline[i].to}`],
      ["departs", "Departs UTC", departure],
      ["scheduled", "Scheduled", (i) => VERDICT_ORDER[baseline[i].verdict]],
      ...selected.map((plan) => [plan.kind, plan.kind === "repair" ? "With repairs" : "With swap",
        (i) => VERDICT_ORDER[plan.flights[i].verdict]]),
    ];
    const sortColumn = columns.find(([key]) => key === sort);
    if (!sortColumn) {
      sort = "departs";
      direction = 1;
      page = 0;
    }
    const sortValue = sortColumn?.[2] ?? departure;
    // Sort indices so each baseline row stays paired with the same flight in both plans.
    const ordered = [...baseline.keys()].sort((a, b) =>
      direction * collator.compare(sortValue(a), sortValue(b)) || a - b);
    const start = page * PAGE_SIZE;
    const visible = ordered.slice(start, start + PAGE_SIZE);
    host.querySelector(".recovery-table .tbl").innerHTML = `
      <thead><tr>${columns.map(([key, label]) => sortHeading(key, label, sort, direction)).join("")}</tr></thead>
      <tbody>${visible.map((i) => {
        const leg = baseline[i];
        return `<tr${leg.id === flightId ? ' class="recovery-target"' : ""}>
          <td class="t-flight">${esc(leg.number)}</td>
          <td class="t-route">${esc(leg.from)} <i>→</i> ${esc(leg.to)}</td>
          <td class="t-when"><span>${esc(dayLabel(leg.departs))}</span> ${esc(hhmm(leg.departs))}</td>
          ${outcomeCell(leg, "baseline", leg, "scheduled")}
          ${selected.map((plan) => outcomeCell(plan.flights[i], plan.id,
            plan === preview && repair ? repair.flights[i] : leg, planName(plan))).join("")}
        </tr>`;
      }).join("")}</tbody>`;
    host.querySelector("[data-recovery-range]").textContent = `${start + 1}–${start + visible.length} of ${baseline.length} flights`;
    host.querySelector('[data-recovery-page="-1"]').disabled = page === 0;
    host.querySelector('[data-recovery-page="1"]').disabled = start + visible.length >= baseline.length;
  }

  function render() {
    scene?.destroy();
    scene = null;
    activeRequest++;
    const { baseline, plans } = result;
    const flight = baseline.find((leg) => leg.id === flightId);
    const byId = new Map(plans.map((plan) => [plan.id, plan]));
    const ordered = result.planOrder[objective].map((id) => byId.get(id));
    const repairs = ordered.filter((plan) => plan.kind === "repair");
    const swaps = ordered.filter((plan) => plan.kind === "tail_swap");
    const recommendedId = result.recommendations[objective];
    const recommended = byId.get(recommendedId);
    repair ??= recommended?.kind === "repair" ? recommended : repairs[0];
    swap ??= recommended?.kind === "tail_swap" ? recommended : swaps[0];
    if (tracePlanId !== swap?.id) {
      tracePlanId = swap?.id;
      traceRequest++;
      traceData = null;
      traceStatus = "";
      traceQuery = "";
    }
    const rehearsedRepair = preview ?? repair;
    const activeFixes = rehearsedRepair ? new Set(repairIds(rehearsedRepair)) : new Set();
    const dropped = preview && repair ? preview.flights.filter((leg, i) =>
      leg.verdict === "NO_GO" && repair.flights[i].verdict !== "NO_GO"
    ) : [];
    host.innerHTML = `<header class="sv-sheet-head stg-top recovery-top">
      <h3 class="stg-tag">Compare recovery plans</h3>
      <span class="stg-flight"><b>${esc(flight.number)}</b> ${esc(flight.from)} <i>→</i> ${esc(flight.to)}</span>
      <span class="stg-safe">Changes are simulated</span></header>
      ${tabsHtml(view, Boolean(swap))}
      <section class="recovery-pane" ${paneAttrs("plans", view)}>
      <div class="sv-sheet-head recovery-objective">
        <div class="seg" role="group" aria-label="Recovery objective">${OBJECTIVES.map(([id, label]) =>
          `<button type="button" data-objective="${id}" class="${id === objective ? "on" : ""}" aria-pressed="${id === objective}">${label}</button>`).join("")}</div>
        <p class="stg-ok" role="status">${recommended ? `<b>Recommended</b> · ${esc(planName(recommended))} · <b>${recommended.counts.GO} of ${baseline.length} flights can go</b>`
          : recommendedId ? "The scheduled plan best meets this objective." : "No plan clears this flight within the search limits."}</p>
      </div>
      ${rehearsedRepair || swap || result.repairs.length ? `<div class="recovery-plans">
        <div class="stg-rail recovery-option">
          ${repair ? planPicker("Repair", repairs, repair) : ""}
          ${rehearsedRepair ? planSummary(rehearsedRepair, baseline.length, flightId) : '<p class="stg-muted">No usable repair plan found.</p>'}
        </div>
        <div class="stg-rail recovery-option">${swap ? planPicker("Tail swap", swaps, swap) + planSummary(swap, baseline.length, flightId) : '<p class="stg-muted">No usable tail swap found.</p>'}</div>
        ${result.repairs.length ? `<div class="recovery-repairs">
          <fieldset class="recovery-fixes"><legend class="sv-kicker">Try repairs</legend>
            <div class="stg-list">${result.repairs.map((fix) => `<label class="stg-opt"><input type="checkbox" value="${esc(fix.id)}" data-recovery-fix
              ${activeFixes.has(fix.id) ? "checked" : ""}><span class="stg-check" aria-hidden="true"></span>
              <span class="stg-txt"><b>${esc(fix.name)}</b><small>${esc(fix.id)}</small></span></label>`).join("")}</div></fieldset>
            <p class="stg-broken recovery-edit-status" role="status">${dropped.length ? `<b>Newly blocked with these edits</b> · ${esc(dropped.map((leg) => leg.number).join(", "))}` : ""}</p>
            ${preview && repair ? '<button type="button" class="sv-try" data-reset-repairs>Restore selected repairs</button>' : ""}
        </div>` : ""}</div>`
        : `<p class="recovery-status">${flight.verdict === "GO" ? "This flight can already go." : "No recovery plan found."}</p>`}
      ${result.search.limited ? `<p class="recovery-status sv-muted">Search tested ${result.search.tried} repair sets with up to ${result.search.maxRepairs} fixes.</p>` : ""}
      </section>
      <section class="recovery-pane" ${paneAttrs("flights", view)}>
      <div class="recovery-table">
        <table class="tbl" aria-label="Recovery plan comparison"></table></div>
      <div class="sv-sheet-head recovery-pagination">
        <span class="sv-kicker" role="status" data-recovery-range></span>
        <div class="seg" role="group" aria-label="Flight outcome pages">
          <button type="button" data-recovery-page="-1">Previous</button>
          <button type="button" data-recovery-page="1">Next</button>
        </div>
      </div>
      <section id="recovery-inspect" class="recovery-inspect" aria-label="Verdict explanation" hidden></section>
      </section>
      ${swap ? `<section class="recovery-pane recovery-trace" ${paneAttrs("trace", view)}>
        <header class="trace-head"><h3>Trace swap impact</h3>
          <form data-trace-search>
            <label for="trace-query">Search connected evidence</label>
            <div><input id="trace-query" class="dispatch-select" name="q" maxlength="120" value="${esc(traceQuery)}"
              placeholder="${traceExample ? "generator running too hot" : "Describe the fault"}">
              <button class="sv-try" type="submit">Search</button></div>
          </form>
        </header>
        <p class="trace-message" data-trace-status role="status" aria-atomic="true"></p>
        <div data-trace-body></div>
      </section>` : ""}`;
    bindTabs(host.querySelector(".recovery-tab-bar [role=tablist]"), (tab) => showView(tab.dataset.recoveryTab));
    renderTable();
    renderTrace();
  }

  function renderTrace() {
    const panel = host.querySelector("#recovery-trace");
    if (!panel) return;
    let message = traceStatus;
    if (!message && traceData) {
      message = !traceData.search.query ? "Swap trace loaded." : traceData.search.hasMatches
        ? "Search found evidence for this swap."
        : "No connected write-up or file matched. Showing evidence linked by the graph.";
    }
    panel.querySelector("[data-trace-status]").textContent = message;
    const body = panel.querySelector("[data-trace-body]");
    body.setAttribute("aria-busy", String(traceStatus === TRACE_LOADING));
    body.innerHTML = !traceStatus && traceData ? rotationTraceHtml(traceData, traceExample) : "";
  }

  function showView(id) {
    const tablist = host.querySelector(".recovery-tab-bar [role=tablist]");
    if (!activateTab(tablist, `recovery-tab-${id}`, { focus: true })) return;
    view = id;
    if (id === "trace" && !traceData && !traceStatus) {
      const query = traceExample ? "generator running too hot" : "";
      host.querySelector("#trace-query").value = query;
      void loadTrace(query);
    }
  }

  async function loadTrace(query) {
    const request = ++traceRequest;
    traceQuery = query.trim();
    traceStatus = TRACE_LOADING;
    renderTrace();
    try {
      const data = await ui.recovery(flightId, { plan: swap.id, format: "trace", q: traceQuery });
      if (!alive || request !== traceRequest) return;
      traceData = data;
      traceStatus = "";
    } catch (error) {
      if (!alive || request !== traceRequest) return;
      traceStatus = error.message;
    }
    renderTrace();
  }

  async function updateRepairs(changed) {
    const inputs = [...host.querySelectorAll("[data-recovery-fix]")];
    const ids = inputs.filter((input) => input.checked).map((input) => input.value).sort();
    const status = host.querySelector(".recovery-edit-status");
    if (ids.length > result.search.maxRepairs) {
      changed.checked = false;
      status.textContent = `Choose up to ${result.search.maxRepairs} fixes.`;
      return;
    }
    const request = ++editRequest;
    const key = `repair:${ids.join(",")}`;
    const editingWithFocus = document.activeElement === changed;
    for (const input of inputs) input.disabled = true;
    status.textContent = "Rechecking the schedule…";
    try {
      const updated = result.plans.find((plan) => plan.id === key) ?? await ui.recovery(flightId, { plan: key });
      if (!alive || request !== editRequest) return;
      preview = updated.id === repair?.id ? null : updated;
      const focused = document.activeElement;
      const focusWasInside = host.contains(focused) || (focused === document.body && editingWithFocus);
      render();
      if (focusWasInside) {
        const target = view === "plans"
          ? [...host.querySelectorAll("[data-recovery-fix]")].find((input) => input.value === changed.value)
          : host.querySelector(`[data-recovery-tab="${view}"]`);
        target?.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!alive || request !== editRequest) return;
      changed.checked = !changed.checked;
      for (const input of inputs) input.disabled = false;
      status.textContent = error.message;
    }
  }

  async function inspect(legId, option) {
    scene?.destroy();
    scene = null;
    const request = ++activeRequest;
    const panel = host.querySelector(".recovery-inspect");
    panel.hidden = false;
    panel.innerHTML = '<p class="recovery-status" role="status">Loading verdict explanation…</p>';
    panel.scrollIntoView({ block: "nearest" });
    try {
      const { story, report, evidence } = await ui.recovery(flightId, { leg: legId, plan: option });
      if (!alive || request !== activeRequest) return;
      const lanes = layoutWhyLanes(story.graph).filter((lane) => lane.nodes.length);
      const initial = story.graph.nodes.find((node) => node.lane === "broken" && node.tone === "bad")
        ?? story.graph.nodes.find((node) => node.lane === "answer") ?? story.graph.nodes[0];
      const plan = preview?.id === option ? preview : result.plans.find((plan) => plan.id === option);
      panel.innerHTML = `<header class="sv-sheet-head why-head recovery-top">
        <span class="stg-tag">${esc(plan ? planName(plan) : "Scheduled")}</span>
        <h3 class="stg-flight" tabindex="-1"><b>Why ${esc(story.flight.number)}</b> ${esc(tailShort(report.aircraftId))}</h3>
        ${verdictChip(story.verdict)} ${whyZoomHtml}</header>
        <div class="why-body"><div class="sv-graphwrap">
          ${whyGraphHtml(lanes, initial?.id, story.verdict, { helpId: "recovery-camera-help", detailId: "recovery-node" })}
          <p id="recovery-camera-help" class="sv-kicker why-hint">Drag grid to orbit · Scroll to zoom</p>
        </div><aside class="why-rail" id="recovery-node" aria-label="Graph details"></aside></div>
        <div class="recovery-reasons">${reasonsHtml(story)}
          ${evidence.length ? `<details class="sv-words"><summary>Flight evidence</summary><div class="sv-evgrid">${evidence.map((file) =>
            `<figure class="sv-ev"><a class="sv-doc" target="_blank" rel="noopener" href="${assetUrl(file.assetId)}"
              aria-label="Open ${esc(file.title)}">Open file</a><figcaption>${esc(file.title)}</figcaption></figure>`).join("")}</div></details>` : ""}
          ${option === "baseline" && legId === flightId ? '<button type="button" class="sv-try" data-open-why>Open flight in Why</button>' : ""}</div>`;
      const detail = panel.querySelector("#recovery-node");
      function select(id) {
        const node = story.graph.nodes.find((item) => item.id === id);
        if (!node) return;
        scene?.select(id);
        detail.innerHTML = `<p class="sv-vsub">${esc(node.explain || node.sub)}</p>${detailHtml(node)}`;
      }
      scene = mountWhyGraph(panel, lanes, story.graph.edges, story.verdict, whyCamera(), initial?.id, select, report.model);
      select(initial?.id);
      if (story.verdict !== "GO") panel.querySelector(".sv-words")?.setAttribute("open", "");
      if (!host.hidden && view === "flights") panel.querySelector("h3").focus();
    } catch (error) {
      if (alive && request === activeRequest) panel.innerHTML = `<p class="recovery-status" role="alert">${esc(error.message)}</p>`;
    }
  }

  async function load() {
    host.innerHTML = '<p class="recovery-status" role="status">Rehearsing repairs and swaps…</p>';
    try {
      result = await ui.recovery(flightId);
      if (alive) render();
    } catch (error) {
      if (alive) host.innerHTML = `<div class="recovery-status"><p role="alert">${esc(error.message)}</p><button type="button" class="sv-try" data-retry-recovery>Retry</button></div>`;
    }
  }

  host.addEventListener("change", (event) => {
    if (event.target.matches("[data-recovery-fix]")) {
      void updateRepairs(event.target);
      return;
    }
    const kind = event.target.dataset.plan;
    if (!kind) return;
    const plan = result.plans.find((option) => option.id === event.target.value);
    editRequest++;
    if (kind === "Repair") {
      repair = plan;
      preview = null;
    } else swap = plan;
    render();
    host.querySelector(`[data-plan="${kind}"]`).focus({ preventScroll: true });
  });
  host.addEventListener("submit", (event) => {
    if (!event.target.matches("[data-trace-search]")) return;
    event.preventDefault();
    void loadTrace(event.target.elements.q.value);
  });
  host.addEventListener("click", (event) => {
    if (event.target.closest("[data-open-trace]")) {
      showView("trace");
      return;
    }
    const example = event.target.closest("[data-trace-example]");
    if (example) {
      const input = host.querySelector("#trace-query");
      input.value = example.dataset.traceExample;
      input.focus();
      void loadTrace(input.value);
      return;
    }
    const photo = event.target.closest("[data-trace-photo]");
    if (photo) {
      ui.openLightbox(photo.dataset.tracePhoto, photo.dataset.caption);
      return;
    }
    const heading = event.target.closest("[data-sort]");
    if (heading) {
      const key = heading.dataset.sort;
      direction = sort === key ? -direction : 1;
      sort = key;
      page = 0;
      renderTable();
      host.querySelector(`[data-sort="${key}"]`).focus({ preventScroll: true });
      return;
    }
    const pageButton = event.target.closest("[data-recovery-page]");
    if (pageButton && !pageButton.disabled) {
      const step = Number(pageButton.dataset.recoveryPage);
      const hadFocus = document.activeElement === pageButton;
      page += step;
      renderTable();
      if (hadFocus && pageButton.disabled) host.querySelector(`[data-recovery-page="${-step}"]`).focus();
      return;
    }
    const mode = event.target.closest("[data-objective]");
    if (mode && mode.dataset.objective !== objective) {
      objective = mode.dataset.objective;
      editRequest++;
      repair = swap = preview = null;
      render();
      host.querySelector(`[data-objective="${objective}"]`).focus({ preventScroll: true });
    }
    if (event.target.closest("[data-reset-repairs]")) {
      editRequest++;
      preview = null;
      render();
      host.querySelector("[data-recovery-fix]")?.focus({ preventScroll: true });
    }
    const cell = event.target.closest("[data-inspect]");
    if (cell) {
      if (view !== "flights") showView("flights");
      void inspect(cell.dataset.inspect, cell.dataset.option);
    }
    if (event.target.closest("[data-open-why]")) onWhy();
    if (event.target.closest("[data-retry-recovery]")) void load();
    const img = event.target.closest("img[data-zoom]");
    if (img) ui.openLightbox(img.src, img.dataset.zoom);
  });
  void load();
  return { destroy() { alive = false; scene?.destroy(); } };
}
