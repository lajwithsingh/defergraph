// Flights page: how many flights are hit, and which. Five figures that double as filters, then one
// row per flight. A row opens the flight on the Dispatch page.
import { dayLabel, dispatchHref, esc, hhmm, keepCaret, reasonText, seg, sortHeading, tailShort, typeShort, vcls, VERDICT_ORDER, verdictChip } from "/common.js";

// Filters, sort, and page survive re-renders (live feed, coming back to the page).
const f = { status: "planned", type: "all", day: "all", q: "", sort: "departs", dir: 1, page: 0 };
const PAGE_SIZE = 10;
const STATUS = {
  planned: (l) => l.verdict !== "FLOWN",
  nogo: (l) => l.verdict === "NO_GO",
  hold: (l) => l.verdict === "HOLD",
  go: (l) => l.verdict === "GO",
  flown: (l) => l.verdict === "FLOWN",
};
const SORT = {
  flight: (a, b) => a.number.localeCompare(b.number, "en", { numeric: true }),
  departs: (a, b) => a.departs.localeCompare(b.departs),
  aircraft: (a, b) => a.aircraftId.localeCompare(b.aircraftId) || a.departs.localeCompare(b.departs),
  status: (a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || a.departs.localeCompare(b.departs),
};

function matchingFlights(legs) {
  const query = f.q.trim().toUpperCase();
  return legs.filter((leg) => STATUS[f.status](leg) &&
    (f.type === "all" || typeShort(leg.typeId) === f.type) &&
    (f.day === "all" || leg.departs.startsWith(f.day)) &&
    (!query || [leg.number, leg.aircraftId, leg.from, leg.to].some((value) => value.toUpperCase().includes(query))));
}

export function filteredFlightIds(schedule) {
  if (!schedule?.rows) return undefined;
  return matchingFlights(schedule.rows.flatMap((row) => row.legs.map((leg) => ({ ...leg, typeId: row.typeId })))).map((leg) => leg.id);
}

/** schedule = { from, days, rows } from /api/schedule. */
export function renderFlights(el, schedule) {
  const head = (sub) => `<header class="pg-head"><h1>Flights</h1><p class="pg-sub">${sub}</p></header>`;
  if (!schedule) return void (el.innerHTML = head("Loading…"));
  if (schedule.error) return void (el.innerHTML = head(esc(schedule.error)));

  const legs = schedule.rows.flatMap((r) => r.legs.map((l) => ({ ...l, model: r.model, typeId: r.typeId })));
  const count = (k) => legs.filter(STATUS[k]).length;
  const planned = count("planned");
  const impacted = count("nogo") + count("hold");
  const days = [...new Set(legs.map((l) => l.departs.slice(0, 10)))].sort();
  const shown = matchingFlights(legs)
    .sort((a, b) => SORT[f.sort](a, b) * f.dir);
  const lastPage = Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1);
  f.page = Math.min(f.page, lastPage);
  const start = f.page * PAGE_SIZE;
  const pageRows = shown.slice(start, start + PAGE_SIZE);
  const range = lastPage ? `${start + 1}–${start + pageRows.length} of ${shown.length} flights`
    : `${shown.length} ${shown.length === 1 ? "flight" : "flights"}`;

  const kpi = (key, label, bad = false) =>
    `<button type="button" class="kpi ${bad && count(key) ? "bad" : ""} ${f.status === key ? "on" : ""}" data-kpi="${key}" aria-pressed="${f.status === key}"><b>${count(key)}</b><span>${label}</span></button>`;
  const th = (key, label) => sortHeading(key, label, f.sort, f.dir);
  const row = (l) => {
    const flown = l.verdict === "FLOWN";
    const href = dispatchHref(l.aircraftId, l.id, "summary");
    return `<tr class="${vcls(l.verdict)} ${flown ? "flown" : ""}" ${flown ? "" : `data-href="${esc(href)}" tabindex="0"`}>
      <td class="t-flight">${flown ? esc(l.number) : `<a href="${esc(href)}" tabindex="-1">${esc(l.number)}</a>`}</td>
      <td class="t-route">${esc(l.from)} <i>→</i> ${esc(l.to)}</td>
      <td class="t-when"><span>${esc(dayLabel(l.departs))}</span> ${esc(hhmm(l.departs))}</td>
      <td class="t-ac"><b>${esc(tailShort(l.aircraftId))}</b><small>${esc(l.model)}</small></td>
      <td class="t-st">${verdictChip(l.verdict, { title: true })}</td>
      <td class="t-why">${esc(reasonText(l.reasons)) || "<span>—</span>"}</td>
    </tr>`;
  };

  keepCaret(el, ".pg-q", () => {
    el.innerHTML = `
      ${head(`<b class="${impacted ? "bad" : ""}">${impacted}</b> of ${planned} flights impacted · ${esc(dayLabel(days[0] ?? schedule.from))} – ${esc(dayLabel(days.at(-1) ?? schedule.from))} · UTC`)}
      <div class="kpis">${kpi("planned", "Planned")}${kpi("nogo", "Can't go", true)}${kpi("hold", "Hold", true)}${kpi("go", "Can go")}${kpi("flown", "Flown")}</div>
      <div class="filters">
        ${seg("type", "Aircraft type", f.type, [["all", "All types"], ["A320", "A320"], ["737", "737"]])}
        ${seg("day", "Day", f.day, [["all", "All days"], ...days.map((d) => [d, dayLabel(d).replace(/ \w+$/, "")])])}
        <input class="pg-q" type="search" placeholder="Flight, tail or airport" value="${esc(f.q)}" aria-label="Filter flights">
      </div>
      <div class="tbl-wrap">
        <table class="tbl">
          <thead><tr>${th("flight", "Flight")}${th(null, "Route")}${th("departs", "Departs UTC")}${th("aircraft", "Aircraft")}${th("status", "Status")}${th(null, "Why")}</tr></thead>
          <tbody>${pageRows.map(row).join("") || `<tr class="none"><td colspan="6">No flights match.</td></tr>`}</tbody>
        </table>
      </div>
      <div class="pg-foot">
        <span id="flights-range">${range}</span>
        <div class="seg" role="group" aria-label="Flight pages">
          <button type="button" data-flights-page="-1" aria-label="Previous page" aria-describedby="flights-range" ${f.page === 0 ? "disabled" : ""}>Previous</button>
          <button type="button" data-flights-page="1" aria-label="Next page" aria-describedby="flights-range" ${f.page === lastPage ? "disabled" : ""}>Next</button>
        </div>
      </div>`;
  });

  const again = () => {
    f.page = 0;
    renderFlights(el, schedule);
  };
  for (const button of el.querySelectorAll("[data-flights-page]")) {
    button.addEventListener("click", () => {
      const step = Number(button.dataset.flightsPage);
      f.page += step;
      renderFlights(el, schedule);
      const next = el.querySelector(`[data-flights-page="${step}"]:enabled`)
        ?? el.querySelector(`[data-flights-page="${-step}"]:enabled`);
      next?.focus({ preventScroll: true });
    });
  }
  for (const b of el.querySelectorAll("[data-kpi]"))
    b.addEventListener("click", () => {
      f.status = f.status === b.dataset.kpi && b.dataset.kpi !== "planned" ? "planned" : b.dataset.kpi;
      again();
    });
  for (const b of el.querySelectorAll("[data-f]"))
    b.addEventListener("click", () => {
      f[b.dataset.f] = b.dataset.v;
      again();
    });
  for (const b of el.querySelectorAll("[data-sort]"))
    b.addEventListener("click", () => {
      f.dir = f.sort === b.dataset.sort ? -f.dir : 1;
      f.sort = b.dataset.sort;
      again();
    });
  el.querySelector(".pg-q").addEventListener("input", (e) => {
    f.q = e.target.value;
    again();
  });
  for (const tr of el.querySelectorAll("tr[data-href]")) {
    tr.addEventListener("click", () => (location.hash = tr.dataset.href));
    tr.addEventListener("keydown", (e) => {
      if (e.key === "Enter") location.hash = tr.dataset.href;
    });
  }
}

/** For the sidebar: flights that can't go or are on hold. */
export const impactedCount = (schedule) => (schedule?.rows ?? []).flatMap((r) => r.legs).filter((l) => l.verdict === "NO_GO" || l.verdict === "HOLD").length;
