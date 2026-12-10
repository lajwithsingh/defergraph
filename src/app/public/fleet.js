// Fleet page: every aircraft as a card, filtered by status. A card opens the aircraft on the Dispatch page.
// Each card carries a small strip of its flights over the window: grey can go, red can't, hatched amber hold.
import { aircraftStatusChip, dayLabel, dispatchHref, esc, hhmm, keepCaret, pickFlight, rowStatus, seg, shortDay, tailShort, typeShort, vcls, vglyph } from "/common.js";
import { mountFleetForecast } from "/forecast-view.js";
import { mountTailboard } from "/tailboard.js";

const f = { view: "board", status: "all", type: "all", q: "", forecastFrom: null };
let closeBoard;

export function closeFleetBoard() {
  closeBoard?.();
  closeBoard = null;
}

/** schedule = { from, days, rows } from /api/schedule. */
export function renderFleet(el, schedule, readForecast, ui) {
  closeFleetBoard();
  const head = (sub) => `<header class="pg-head"><h1>Fleet</h1><p class="pg-sub">${sub}</p></header>`;
  if (!schedule) return void (el.innerHTML = head("Loading…"));
  if (schedule.error) return void (el.innerHTML = head(esc(schedule.error)));
  const views = seg("view", "Fleet view", f.view, [["board", "Rotation board"], ["schedule", "Aircraft cards"], ["forecast", "7-day forecast"]]);
  const again = () => renderFleet(el, schedule, readForecast, ui);
  const bindFilters = () => {
    for (const b of el.querySelectorAll("[data-f]"))
      b.addEventListener("click", () => {
        f[b.dataset.f] = b.dataset.v;
        again();
        el.querySelector(`[data-f="${b.dataset.f}"][data-v="${b.dataset.v}"]`)?.focus({ preventScroll: true });
      });
  };
  if (f.view === "board") {
    el.innerHTML = `${head(`${schedule.rows.length} aircraft · Select a tail or a flight to inspect its defects and find a swap.`)}<div class="filters">${views}</div><section class="tailboard" aria-label="Fleet rotation board"></section>`;
    bindFilters();
    closeBoard = mountTailboard(el.querySelector(".tailboard"), schedule, ui);
    return;
  }
  if (f.view === "forecast") {
    el.innerHTML = `${head("Daily dispatch verdicts and deferrals coming due.")}<div class="filters">${views}</div><section class="fleet-forecast"></section>`;
    bindFilters();
    mountFleetForecast(el.querySelector(".fleet-forecast"), {
      from: f.forecastFrom ?? schedule.from,
      readForecast,
      onDate: (date) => { f.forecastFrom = date; },
    });
    return;
  }

  const start = Date.parse(`${schedule.from}T00:00:00Z`);
  const span = schedule.days * 86_400_000;
  const pct = (iso) => Math.max(0, Math.min(100, ((Date.parse(iso) - start) / span) * 100));
  const days = Array.from({ length: schedule.days }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
  const rows = schedule.rows.map((r) => ({ r, s: rowStatus(r) }));
  const n = (key) => (key === "all" ? rows.length : rows.filter((x) => x.s.key === key).length);
  const q = f.q.trim().toUpperCase();
  const shown = rows.filter(
    ({ r, s }) => (f.status === "all" || s.key === f.status) && (f.type === "all" || typeShort(r.typeId) === f.type) && (!q || r.aircraftId.toUpperCase().includes(q) || r.model.toUpperCase().includes(q)),
  );

  const card = ({ r, s }) => {
    const { planned, blocked, next } = s;
    const open = pickFlight(r);
    return `<a class="ac-card st-${s.cls}" href="${esc(dispatchHref(r.aircraftId, open?.id, "summary"))}" aria-label="${esc(`${tailShort(r.aircraftId)}, ${r.model}, ${s.text}`)}">
      <span class="ac-top"><b>${esc(tailShort(r.aircraftId))}</b>${aircraftStatusChip(s)}</span>
      <span class="ac-model">${esc(r.model)}</span>
      <span class="ac-strip" aria-hidden="true">${r.legs
        .map((l) => `<i class="${vcls(l.verdict)}" style="left:${pct(l.departs)}%;width:${Math.max(pct(l.arrives) - pct(l.departs), 0.8)}%"></i>`)
        .join("")}</span>
      <span class="ac-days" aria-hidden="true">${days.map((d) => `<span>${esc(dayLabel(d).split(" ")[0])}</span>`).join("")}</span>
      <span class="ac-facts">
        <span><small>Flights</small><b>${planned}</b></span>
        <span><small>Can't go</small><b class="${blocked ? "bad" : ""}">${blocked}</b></span>
        <span><small>Deferrals</small><b>${r.openDeferrals}</b></span>
      </span>
      <span class="ac-next">${next ? `<i class="${vcls(next.verdict)}" aria-hidden="true">${vglyph(next.verdict)}</i><small>Next</small><b>${esc(next.number)}</b><span class="ac-route">${esc(next.from)} → ${esc(next.to)}</span><span class="ac-when">${esc(shortDay(next.departs))} ${esc(hhmm(next.departs))}</span>` : "No flights planned"}</span>
    </a>`;
  };

  const grounded = n("grounded");
  const issues = n("issues");
  keepCaret(el, ".pg-q", () => {
    el.innerHTML = `
      ${head(`${rows.length} aircraft${grounded ? ` · <b class="bad">${grounded} grounded</b>` : ""}${issues ? ` · ${issues} with flights at risk` : ""}`)}
      <div class="filters">
        ${views}
        ${seg("status", "Status", f.status, [["all", `All <em>${n("all")}</em>`], ["ready", `Ready <em>${n("ready")}</em>`], ["issues", `At risk <em>${issues}</em>`], ["grounded", `Grounded <em>${grounded}</em>`]])}
        ${seg("type", "Aircraft type", f.type, [["all", "All types"], ["A320", "A320"], ["737", "737"]])}
        <input class="pg-q" type="search" placeholder="Tail" value="${esc(f.q)}" aria-label="Filter by tail">
      </div>
      <div class="ac-grid">${shown.map(card).join("") || `<p class="pg-none">No aircraft match.</p>`}</div>
      <p class="pg-foot">${shown.length === rows.length ? `${rows.length} aircraft` : `${shown.length} of ${rows.length} aircraft`} · strip shows ${esc(dayLabel(days[0]))} – ${esc(dayLabel(days.at(-1)))} UTC
        <span class="key"><i class="go"></i>Can go <i class="hold"></i>Hold <i class="nogo"></i>Can't go <i class="flown"></i>Flown</span></p>`;
  });

  bindFilters();
  el.querySelector(".pg-q").addEventListener("input", (e) => {
    f.q = e.target.value;
    again();
  });
}
