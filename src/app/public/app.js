// DeferGraph dispatch board. Plain ES module, no build step.
// The address holds the selected Flights, Fleet, Dispatch or Decisions page.
import { aircraftStatusChip, assetUrl, dispatchHref, esc, pickFlight, rowStatus, tailShort, vcls, vglyph, vword, hhmm, dayLabel } from "/common.js";
import { closeFleetBoard, renderFleet } from "/fleet.js";
import { filteredFlightIds, impactedCount, renderFlights } from "/flights.js";
import { TABS, renderStory, selectTab, toast } from "/story.js";
import { mountAssistant } from "/assistant.js";
import { melItemButton, mountMelReference, procedureList } from "/mel-reference.js";

const $ = (sel, root = document) => root.querySelector(sel);
const api = async (path, body, signal) => {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal } : { signal });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
};
const melReference = mountMelReference($("#mel-reference"), {
  readItem: ({ aircraftType, item }, signal) => api(`/api/mel?${new URLSearchParams({ type: aircraftType, item })}`, undefined, signal),
  openLightbox,
});

const state = {
  page: "flights",
  /** The list page the reader came from, for the way back from Dispatch. */
  from: "flights",
  aircraftId: null,
  flightId: null,
  tab: "summary",
  view: null,
  fleet: [],
  schedule: null,
  today: null,
  knownDecisions: new Set(),
  firstLive: true,
  liveDecisions: [],
  liveConnected: false,
};
let scheduleReady;
const assistant = mountAssistant($("#ask-panel"), $("#ask-open"), {
  requestAnswer: (body) => api("/api/assistant", body),
  scopeFor: ({ key, aircraftId, flightId }) => {
    if (key === "flight") return { kind: "flight", flightId };
    const from = state.schedule?.from ?? state.today;
    if (!from) return null;
    const scheduleWindow = { from, days: state.schedule?.days ?? 3 };
    return key === "flights" ? { kind: "flights", ...scheduleWindow, flightIds: filteredFlightIds(state.schedule) }
      : { kind: "fleet", ...scheduleWindow, aircraftId };
  },
});

function syncAssistant(aircraftId, flightId) {
  const preferred = flightId ? "flight" : aircraftId ? "aircraft" : state.page === "fleet" ? "fleet" : "flights";
  if (state.page !== "dispatch") {
    aircraftId = state.aircraftId;
    flightId = aircraftId ? state.flightId : null;
  }
  const contexts = [{ key: "flights", label: "Flights" }, { key: "fleet", label: "Fleet" }];
  if (aircraftId) contexts.push({ key: "aircraft", id: aircraftId, aircraftId, label: `Aircraft · ${tailShort(aircraftId)}` });
  if (flightId) contexts.push({ key: "flight", id: flightId, flightId, aircraftId, label: `Flight · ${flightId.split("-")[0]}` });
  assistant.setContext(contexts, preferred);
}

// ---------- plain English ----------

/** 2026-11-29 → 29 Nov 2026 */
const longDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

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
const chainText = (path, names) => path.map((t) => (RELATIONS[t] ? `(${RELATIONS[t]})` : names.get(t) ?? t.replace(/^[A-Z0-9]+\//, ""))).join(" → ");
const DECISION = { NO_GO: "No-go", HOLD_FOR_ENGINEERING: "Hold for engineering", DEFER_AND_GO: "Defer and go", GO: "Go" };

// ---------- data ----------

async function loadFleet() {
  const { today, fleet, assistantEnabled } = await api("/api/fleet");
  state.fleet = fleet;
  state.today = today;
  renderFleetDecisions();
  $("#today").textContent = longDate(today);
  assistant.setEnabled(assistantEnabled);
}

function loadSchedule() {
  return api(`/api/schedule?from=${encodeURIComponent(state.today)}&days=3`)
    .catch((err) => ({ error: err.message }))
    .then((s) => {
      state.schedule = s;
      $("#nav-flights").textContent = s.error ? "" : String(impactedCount(s) || "");
      $("#nav-fleet").textContent = s.error ? "" : String(s.rows.length);
      renderFleetDecisions();
      return s;
    });
}
const rowOf = (aircraftId) => state.schedule?.rows?.find((r) => r.aircraftId === aircraftId);
const renderFleetPage = () => renderFleet($("#page-fleet"), state.schedule,
  (from, signal) => api(`/api/forecast?${new URLSearchParams({ from, days: "7" })}`, undefined, signal), storyUi);

// ---------- routing ----------

function parseRoute() {
  const [raw, query] = location.hash.replace(/^#\/?/, "").split("?", 2);
  const parts = raw.split("/").map((p) => decodeURIComponent(p));
  if (!parts[0] || parts[0] === "fleet") return { page: "fleet" };
  if (parts[0] === "decisions") return { page: "decisions" };
  if (parts[0] === "dispatch") return { page: "dispatch", aircraftId: parts[1] || null, flightId: parts[2] || null,
    tab: parts[3] || null, nodeId: new URLSearchParams(query).get("node") };
  // An older link to a flight (#DG101-20261130) opens it on Dispatch; the aircraft is found once the fleet is in.
  if (/^DG\d+-\d{8}$/.test(parts[0])) return { page: "dispatch", aircraftId: null, flightId: parts[0], tab: null, legacy: true };
  return { page: "flights" };
}

/** Update the address without a new history entry (tabs, flights within one aircraft). */
const replaceRoute = (hash) => history.replaceState(null, "", hash);

async function route() {
  const r = parseRoute();
  if (state.page === "fleet" && r.page !== "fleet") closeFleetBoard();
  state.page = r.page;
  if (r.page !== "dispatch") state.from = r.page;
  for (const p of document.querySelectorAll(".page")) p.hidden = p.id !== `page-${r.page}`;
  for (const a of document.querySelectorAll(".side-link")) a.classList.toggle("on", a.dataset.page === r.page);
  for (const a of document.querySelectorAll(".side-link")) a.toggleAttribute("aria-current", a.dataset.page === r.page);
  closeSearch();
  window.scrollTo({ top: 0 });
  if (r.page === "flights") renderFlights($("#page-flights"), state.schedule);
  if (r.page === "fleet") renderFleetPage();
  if (r.page !== "dispatch") syncAssistant();
  renderCrumbs();
  if (r.page === "dispatch") await showDispatch(r);
  if (!state.schedule) {
    await scheduleReady;
    if (state.page === "flights") renderFlights($("#page-flights"), state.schedule);
    if (state.page === "fleet") renderFleetPage();
  }
}
window.addEventListener("hashchange", route);

function renderCrumbs() {
  const labels = { flights: "Flights", fleet: "Fleet", dispatch: "Dispatch", decisions: "Decisions" };
  const tabLabel = TABS.find(([id]) => id === state.tab)?.[1];
  $("#crumbs").innerHTML =
    state.page === "dispatch" && state.aircraftId
      ? `<a href="#/${state.from}">${labels[state.from]}</a><i>/</i><b>${esc(tailShort(state.aircraftId))}</b>${state.view ? `<i>/</i><span>${esc(state.view.flight.number)}</span>` : ""}${tabLabel ? `<i>/</i><span>${esc(tabLabel)}</span>` : ""}`
      : `<b>${labels[state.page]}</b>`;
  $("#nav-dispatch").textContent = state.page === "dispatch" && state.aircraftId ? tailShort(state.aircraftId) : "";
}

// ---------- dispatch page ----------

async function showDispatch(r) {
  const head = $("#dp-head");
  const story = $("#story");
  const solo = (on) => $("#page-dispatch").classList.toggle("solo", on);
  if (!state.schedule) {
    solo(true);
    syncAssistant();
    head.innerHTML = `<p class="pg-sub">Loading…</p>`;
    await scheduleReady;
    if (state.page !== "dispatch") return;
  }
  if (state.schedule.error) {
    solo(true);
    syncAssistant();
    head.innerHTML = `<header class="pg-head"><h1>Dispatch</h1><p class="pg-sub">${esc(state.schedule.error)}</p></header>`;
    story.innerHTML = "";
    return;
  }
  if (r.legacy) {
    const owner = state.schedule.rows?.find((row) => row.legs.some((l) => l.id === r.flightId)) ?? state.fleet.find((a) => a.flights.some((f) => f.id === r.flightId));
    return void replaceAndRoute(owner ? dispatchHref(owner.aircraftId ?? owner.id, r.flightId, "summary") : "#/flights");
  }
  if (!r.aircraftId) {
    if (state.aircraftId) return void replaceAndRoute(dispatchHref(state.aircraftId, state.flightId, state.tab));
    return renderPicker();
  }
  const row = rowOf(r.aircraftId);
  if (!row) return renderPicker(`No aircraft called ${r.aircraftId}.`);
  // Pick the flight: the one asked for if this aircraft flies it, else the one that needs attention first.
  const flies = (id) => row.legs.some((l) => l.id === id) || state.fleet.find((a) => a.id === row.aircraftId)?.flights.some((f) => f.id === id);
  const flightId = r.flightId && flies(r.flightId) ? r.flightId : pickFlight(row)?.id;
  const opensAsk = r.tab === "assistant";
  const tab = opensAsk ? "summary" : TABS.some(([id]) => id === r.tab) ? r.tab : state.tab;
  if (flightId !== r.flightId || tab !== r.tab) replaceRoute(dispatchHref(row.aircraftId, flightId, tab));
  const sameFlight = state.flightId === flightId && state.view?.flight.id === flightId;
  if (!sameFlight) state.view = null;
  state.aircraftId = row.aircraftId;
  state.flightId = flightId;
  state.tab = tab;
  syncAssistant(row.aircraftId, flightId);
  if (opensAsk) assistant.open({ key: flightId ? "flight" : "aircraft" });
  solo(false);
  renderDispatchHead(row);
  renderCrumbs();
  if (!flightId) {
    story.innerHTML = `<p class="pg-none">No flights for ${esc(tailShort(row.aircraftId))} in this window.</p>`;
    return;
  }
  if (sameFlight) return void selectTab(tab, r.nodeId);
  story.innerHTML = `<p class="pg-sub">Loading ${esc(flightId.split("-")[0])}…</p>`;
  const view = await api(`/api/flight/${encodeURIComponent(flightId)}`).catch((err) => ({ error: err.message }));
  if (state.page !== "dispatch" || state.flightId !== flightId) return;
  if (view.error) return void (story.innerHTML = `<p class="pg-none">${esc(view.error)}</p>`);
  state.view = view;
  renderCrumbs();
  renderStoryView();
  if (tab === "why" && r.nodeId) selectTab(tab, r.nodeId);
}

function replaceAndRoute(hash) {
  replaceRoute(hash);
  void route();
}

/**
 * The aircraft, then its flights over the window as a list down the left, grouped by day; the chosen one
 * is outlined. On narrow screens the same list runs across the top (the day then shows on each flight).
 */
function renderDispatchHead(row) {
  const s = rowStatus(row);
  const flight = (l) => {
    const body = `<i aria-hidden="true">${vglyph(l.verdict)}</i><b>${esc(l.number)}</b><span>${esc(l.from)} → ${esc(l.to)}</span><small><em>${esc(dayLabel(l.departs))} · </em>${esc(hhmm(l.departs))}</small>`;
    return l.verdict === "FLOWN"
      ? `<span class="dp-flight flown" title="Flown">${body}</span>`
      : `<a class="dp-flight ${vcls(l.verdict)} ${l.id === state.flightId ? "on" : ""}" href="${esc(dispatchHref(row.aircraftId, l.id, state.tab))}" ${l.id === state.flightId ? 'aria-current="true"' : ""} title="${esc(vword(l.verdict))}">${body}</a>`;
  };
  const byDay = new Map();
  for (const l of row.legs) byDay.set(l.departs.slice(0, 10), [...(byDay.get(l.departs.slice(0, 10)) ?? []), l]);
  $("#dp-head").innerHTML = `
    <div class="dp-id">
      <h1>${esc(tailShort(row.aircraftId))}</h1>
      <span class="dp-model">${esc(row.model)} · ${esc(row.aircraftId)}</span>
      <span class="dp-tags">${aircraftStatusChip(s)}<span class="dp-def">${row.openDeferrals} open deferral${row.openDeferrals === 1 ? "" : "s"}</span></span>
    </div>
    <nav class="dp-flights" aria-label="Flights on ${esc(tailShort(row.aircraftId))}">${[...byDay]
      .map(([day, legs]) => `<div class="dp-day">${esc(dayLabel(day))}</div>${legs.map(flight).join("")}`)
      .join("")}</nav>`;
  // The chosen flight is always in view, however many flights come before it.
  const strip = $(".dp-flights");
  const on = $(".dp-flight.on", strip);
  if (on && strip.scrollWidth > strip.clientWidth) strip.scrollLeft += on.getBoundingClientRect().left - strip.getBoundingClientRect().left - (strip.clientWidth - on.offsetWidth) / 2;
  // Switching flights on one aircraft replaces the address, so Back still leads off the page.
  for (const a of document.querySelectorAll(".dp-flight[href]"))
    a.addEventListener("click", (e) => {
      e.preventDefault();
      replaceAndRoute(a.getAttribute("href"));
    });
}

/** Dispatch with no aircraft chosen yet: every aircraft, the ones in trouble first. */
function renderPicker(note) {
  state.aircraftId = null;
  syncAssistant();
  $("#page-dispatch").classList.add("solo");
  renderCrumbs();
  const rank = { nogo: 0, warn: 1, hold: 2, go: 3, idle: 4 };
  const rows = [...(state.schedule?.rows ?? [])].sort((a, b) => rank[rowStatus(a).cls] - rank[rowStatus(b).cls]);
  $("#dp-head").innerHTML = `<header class="pg-head"><h1>Dispatch</h1><p class="pg-sub">${esc(note ?? "Pick an aircraft. A flight on the Flights page opens here too.")}</p></header>`;
  $("#story").innerHTML = `<div class="dp-pick">${rows
    .map((r) => {
      const s = rowStatus(r);
      return `<a href="${esc(dispatchHref(r.aircraftId))}"><b>${esc(tailShort(r.aircraftId))}</b><small>${esc(r.model)}</small>${aircraftStatusChip(s)}</a>`;
    })
    .join("")}</div>`;
}

const storyUi = {
  openLightbox: (src, caption) => openLightbox(src, caption),
  defects: (aircraftId, signal) => api(`/api/defects/${encodeURIComponent(aircraftId)}`, undefined, signal),
  swaps: (flightId, signal) => api(`/api/swaps/${encodeURIComponent(flightId)}`, undefined, signal),
  recovery: (flightId, inspect) => api(`/api/recovery/${encodeURIComponent(flightId)}${inspect ? `?${new URLSearchParams(inspect)}` : ""}`),
  openAssistant: (from) => assistant.open({ key: "flight", from }),
  rehearse: (changes) => api("/api/rehearse", { flightId: state.flightId, defer: [], ...changes }),
  flightOn: (aircraftId) => api(`/api/flight/${encodeURIComponent(state.flightId)}?on=${encodeURIComponent(aircraftId)}`),
  onTab: (tab) => {
    state.tab = tab;
    if (state.page !== "dispatch") return;
    if (parseRoute().tab !== tab) replaceRoute(dispatchHref(state.aircraftId, state.flightId, tab));
    renderCrumbs();
    for (const a of document.querySelectorAll(".dp-flight[href]")) a.href = a.getAttribute("href").replace(/\/[a-z]+$/, `/${tab}`);
  },
};

function renderStoryView() {
  if (!state.view) return;
  renderStory($("#story"), state.view, storyUi, { tab: state.tab });
  renderDetails();
}

/** The Details tab (codes and rule paths) and the form under the Decisions tab. */
function renderDetails() {
  const box = $("#sv-details-body");
  if (!box || !state.view) return;
  const v = state.view;
  const report = v.report;
  const names = new Map(report.cascade.nodes.map((n) => [n.id, n.label]));
  const blocking = report.findings.filter((x) => x.level === "NO_GO");
  const holds = report.findings.filter((x) => x.level === "HOLD");
  const actions = report.findings.filter((x) => x.level === "ACTION");
  const lines = (list) =>
    list
      .map((x) => {
        // One path in view; the rest, with the raw finding, behind the toggle.
        const [first, ...more] = x.paths.filter((p) => p.length).map((p) => `<div class="chain">${esc(chainText(p, names))}</div>`);
        return `<li class="${x.level}"><div class="plain">${esc(plainFinding(x))}</div>${first ?? ""}
          <details class="tech"><summary>${more.length ? `${more.length} more path${more.length === 1 ? "" : "s"} · detail` : "Detail"}</summary>${more.join("")}<p>${esc(x.code)}: ${esc(x.message)}</p></details></li>`;
      })
      .join("");
  box.innerHTML = `
    ${blocking.length ? `<h4>Why it can't go</h4><ul class="reasons">${lines(blocking)}</ul>` : ""}
    ${holds.length ? `<h4>Check before release</h4><ul class="reasons">${lines(holds)}</ul>` : ""}
    ${actions.length ? `<h4>Things to do</h4><ul class="reasons">${lines(actions)}</ul>` : ""}
    ${blocking.length || holds.length || actions.length ? "" : '<p class="hint">No findings.</p>'}
    ${report.procedures.length ? `<h4>Maintenance and operations procedures</h4>${procedureList(report.procedures)}` : ""}
    ${report.openDeferrals.length ? `<h4>Deferral rule references</h4><ul class="mel-links">${report.openDeferrals.map((d) =>
      `<li>${melItemButton(report.typeId, d.ata, `${d.id} · MMEL ${d.ata}`)}</li>`).join("")}</ul>` : ""}`;
  const decide = $("#sv-decide-body");
  if (decide) {
    decide.innerHTML = v.canRecordDecision ? renderDecide(v, report) : '<p class="sv-muted">Decision history is read-only in this demo.</p>';
    bindDecide(v, report);
  }
}

// ---------- decision ----------

function renderDecide(v, report) {
  const reasons = report.findings.filter((x) => x.level === "NO_GO" || x.level === "HOLD").map(plainFinding);
  const suggested = report.verdict === "GO" ? "GO" : "HOLD_FOR_ENGINEERING";
  const summary = report.verdict === "GO" ? `${v.flight.number} cleared: every rule passes.` : `${v.flight.number} held: ${[...new Set(reasons)].join(" ")}`;
  return `<div class="whatif decide"><h3>Record a decision</h3>
    <div class="actions"><select id="decide-verdict" aria-label="Decision">
      ${Object.entries(DECISION).map(([x, label]) => `<option value="${x}" ${x === suggested ? "selected" : ""}>${label}</option>`).join("")}
    </select></div>
    <textarea id="decide-summary" aria-label="Decision summary">${esc(summary)}</textarea>
    <div class="error" id="decide-error"></div>
    <div class="actions"><button class="btn" id="decide-btn">Record decision</button></div></div>`;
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
      await refreshView();
    } catch (err) {
      $("#decide-error").textContent = err.message;
      btn.disabled = false;
    }
  });
}

/** Fetch the open flight again (a decision landed) and redraw it in place: same tab, same sandbox. */
async function refreshView() {
  const id = state.flightId;
  if (!id || state.page !== "dispatch") return;
  const view = await api(`/api/flight/${encodeURIComponent(id)}`);
  if (state.flightId !== id || state.page !== "dispatch") return;
  state.view = view;
  renderStoryView();
}

// ---------- evidence ----------

function openLightbox(src, caption) {
  $("#lightbox-img").src = src;
  $("#lightbox-caption").textContent = caption;
  const lightbox = $("#lightbox");
  if (!lightbox.open) lightbox.showModal();
}
$("#lightbox-close").addEventListener("click", () => $("#lightbox").close());
$("#lightbox").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#lightbox").open) closeSearch();
});

// ---------- search: every hit leads somewhere, or says why it doesn't ----------

let searchTimer;
const closeSearch = () => ($("#search-results").hidden = true);
/** An open write-up belongs to an aircraft in the fleet; a closed one is history only. */
const writeUpAircraft = (id) => state.fleet.find((a) => a.openWriteUps.some((w) => w.id === id))?.id;

$("#search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  $("#search-results").querySelector("[data-go]")?.click();
});
$("#search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = $("#search").value.trim();
  const box = $("#search-results");
  if (q.length < 3) {
    box.hidden = true;
    return;
  }
  searchTimer = setTimeout(async () => {
    const r = await api(`/api/search?q=${encodeURIComponent(q)}`).catch((err) => ({ error: err.message }));
    if (r.error) {
      box.innerHTML = `<p class="hint">${esc(r.error)}</p>`;
      box.hidden = false;
      return;
    }
    const group = (title, list, render) => (list.length ? `<h3>${title}</h3>${list.map(render).join("")}` : "");
    const m = (h) => `<span class="matched">${esc(h.matched.join(" + "))}</span>`;
    box.innerHTML =
      group("Write-ups", r.writeUps, (h) => {
        const ac = writeUpAircraft(h.id);
        return ac
          ? `<button type="button" class="hit" data-go data-ac="${esc(ac)}"><span>${esc(h.id)} · ${esc(tailShort(ac))}: ${esc(h.title.slice(0, 80))}</span>${m(h)}</button>`
          : `<div class="hit static"><span>${esc(h.id)}: ${esc(h.title.slice(0, 80))}</span><span class="matched">closed</span></div>`;
      }) +
        group("Evidence files", r.files, (h) => `<button type="button" class="hit" data-go data-asset="${esc(h.id)}"><span>${esc(h.title)}</span>${m(h)}</button>`) +
        group("MMEL rules", r.mmelReliefs, (h) => h.aircraftType && h.item
          ? `<button type="button" class="hit" data-go data-mmel-type="${esc(h.aircraftType)}" data-mmel-item="${esc(h.item)}"
              data-mmel-relief="${esc(h.id)}"><span>${esc(h.title)} <small>· ${esc(h.aircraftType)}</small></span>${m(h)}</button>`
          : `<div class="hit static"><span>${esc(h.title)}</span>${m(h)}</div>`) +
        group("MMEL pages", r.mmelPages, (h) => `<button type="button" class="hit" data-go data-page="${esc(h.id)}"><span>${esc(h.title)}</span>${m(h)}</button>`) || '<p class="hint">No matches.</p>';
    box.hidden = false;
    for (const h of box.querySelectorAll("[data-ac]"))
      h.addEventListener("click", () => {
        closeSearch();
        location.hash = dispatchHref(h.dataset.ac);
      });
    for (const h of box.querySelectorAll("[data-asset]")) h.addEventListener("click", () => window.open(assetUrl(h.dataset.asset), "_blank", "noopener"));
    for (const h of box.querySelectorAll("[data-page]"))
      h.addEventListener("click", () => {
        closeSearch();
        openLightbox(assetUrl(h.dataset.page), h.textContent);
      });
  }, 350);
});
document.addEventListener("click", (e) => {
  const item = e.target.closest("[data-mmel-item]");
  if (item) {
    const fromSearch = item.closest("#search-results");
    if (fromSearch) closeSearch();
    melReference.open({
      aircraftType: item.dataset.mmelType,
      item: item.dataset.mmelItem,
      reliefId: item.dataset.mmelRelief,
    }, fromSearch ? $("#search") : item);
  }
  if (!e.target.closest(".search")) closeSearch();
});

// ---------- live feed ----------

function renderFleetDecisions() {
  const list = $("#fleet-decisions-list");
  const status = $("#fleet-decisions-status");
  status.textContent = state.liveConnected ? state.liveDecisions.length ? "" : "No decisions recorded yet."
    : state.firstLive ? "Connecting to the live feed…" : "Reconnecting to the live feed…";
  const active = list.contains(document.activeElement) ? document.activeElement.dataset.decision : null;
  list.innerHTML = state.liveDecisions.map((d) => {
    const tail = state.fleet.find((aircraft) => aircraft.flights.some((flight) => flight.id === d.subject))?.id
      ?? state.schedule?.rows?.find((row) => row.legs.some((leg) => leg.id === d.subject))?.aircraftId;
    const href = tail ? dispatchHref(tail, d.subject, "decisions") : null;
    const subject = href ? `<a href="${esc(href)}" data-decision="${esc(d.id)}">${esc(d.subject)}</a>` : `<b>${esc(d.subject)}</b>`;
    return `<li class="sv-decision"><div class="sv-dtop"><span class="sv-dverdict v-${esc(d.verdict)}">${esc(DECISION[d.verdict] ?? d.verdict)}</span>
      ${subject}<span class="sv-muted">by ${esc(d.by)}${d.at ? ` · <time datetime="${esc(d.at)}">${esc(String(d.at).slice(0, 16).replace("T", " "))} UTC</time>` : ""}</span></div>
      <p>${esc(d.summary)}</p><code class="sv-muted">${esc(d.id)}</code></li>`;
  }).join("");
  if (active) list.querySelector(`[data-decision="${CSS.escape(active)}"]`)?.focus({ preventScroll: true });
}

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
    const fresh = live.decisions.filter((d) => !state.knownDecisions.has(d.id));
    if (!state.firstLive)
      for (const d of fresh) toast(`<b>New decision · ${esc(DECISION[d.verdict] ?? d.verdict)}</b><small>${esc(d.subject)} · ${esc(d.by)}</small>`);
    for (const d of live.decisions) state.knownDecisions.add(d.id);
    // Refresh an open flight or invalidate its cached report when the reader returns to it.
    if (!state.firstLive && fresh.some((d) => d.subject === state.flightId)) {
      if (state.page === "dispatch") void refreshView();
      else state.view = null;
    }
    const changed = !state.liveConnected || JSON.stringify(live.decisions) !== JSON.stringify(state.liveDecisions);
    state.firstLive = false;
    state.liveConnected = true;
    state.liveDecisions = live.decisions;
    if (changed) renderFleetDecisions();
  };
  es.onerror = () => {
    $("#live-badge").classList.remove("on");
    $("#live-source").textContent = "Reconnecting";
    state.liveConnected = false;
    renderFleetDecisions();
  };
}

// The page draws at once with "Loading…"; the fleet, then the schedule, fill it in.
scheduleReady = loadFleet()
  .then(loadSchedule)
  .catch((err) => (state.schedule = { error: err.message }));
startLive();
void route();
