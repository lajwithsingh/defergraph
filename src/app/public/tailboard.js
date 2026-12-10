import { dayLabel, dispatchHref, esc, hhmm, panelLoader, pickFlight, rowStatus, tailShort, vcls, verdictChip, vword } from "/common.js";
import { mountHologram } from "/hologram.js";

function timeline(schedule, selected, preview) {
  const start = Date.parse(`${schedule.from}T00:00:00Z`);
  const day = 86_400_000;
  const pct = (time) => Math.max(0, Math.min(100, (Date.parse(time) - start) * 100 / (day * schedule.days)));
  const days = Array.from({ length: schedule.days }, (_, i) => dayLabel(new Date(start + i * day).toISOString()));
  const moves = new Map([...(preview?.gives ?? []), ...(preview?.takes ?? [])].map((leg) => [leg.flightId, leg]));
  const legs = schedule.rows.flatMap((row) => row.legs);
  function block(leg, aircraftId) {
    const move = moves.get(leg.id);
    const incoming = move?.aircraftId === aircraftId;
    const verdict = incoming ? move.verdict : leg.verdict;
    const title = `${leg.number} · ${leg.from} → ${leg.to} · ${dayLabel(leg.departs)} ${hhmm(leg.departs)} UTC · ${vword(verdict)}${move ? incoming ? " after swap" : " before swap" : ""}`;
    const left = pct(leg.departs);
    return `<button type="button" data-leg="${esc(leg.id)}" aria-label="${esc(title)}" title="${esc(title)}" aria-pressed="${selected?.id === leg.id}" class="tb-leg ${vcls(verdict)} ${move ? incoming ? "moved" : "ghost" : ""}"
      style="left:${left}%;width:${Math.max(.35, pct(leg.arrives) - left)}%" ${verdict === "FLOWN" ? "disabled" : ""}>${esc(leg.number)}</button>`;
  }
  return `<div class="tb-days"><b>Aircraft</b><div>${days.map((date) => `<span>${esc(date)} UTC</span>`).join("")}</div></div>
    ${schedule.rows.map((row) => {
      const incoming = legs.filter((leg) => moves.get(leg.id)?.aircraftId === row.aircraftId && leg.aircraftId !== row.aircraftId);
      return `<div class="tb-row"><button class="tb-ac" type="button" data-tail="${esc(row.aircraftId)}"><b>${esc(tailShort(row.aircraftId))}</b><small>${esc(rowStatus(row).text)}</small></button>
        <div class="tb-track">${[...row.legs, ...incoming].map((leg) => block(leg, row.aircraftId)).join("")}</div></div>`;
    }).join("")}`;
}

/** The preview draws the staged FLOWN_BY assignments on the schedule; the API rolls them back. */
export function mountTailboard(host, schedule, ui) {
  host.innerHTML = `<div class="tb-scroll" role="region" tabindex="0" aria-label="Aircraft rotations in UTC"><div class="tb-grid" style="--days:${schedule.days}"></div></div>
    <p class="pg-foot"><span class="key"><i class="go"></i>Can go <i class="hold"></i>Hold <i class="nogo"></i>Can't go <i class="flown"></i>Flown</span></p>
    <div class="tb-detail"></div>`;
  const grid = host.querySelector(".tb-grid");
  const detail = host.querySelector(".tb-detail");
  const legs = new Map(schedule.rows.flatMap((row) => row.legs.map((leg) => [leg.id, leg])));
  let selected, preview, holo, swaps, defects;

  function cleanup() {
    holo?.destroy();
    holo = null;
    swaps?.cancel();
    defects?.cancel();
  }
  function drawGrid() {
    grid.innerHTML = timeline(schedule, selected, preview);
  }
  function select(row, leg) {
    cleanup();
    selected = leg;
    preview = null;
    drawGrid();
    const planned = leg && leg.verdict !== "FLOWN";
    detail.innerHTML = `<section aria-label="Selected aircraft"><header class="sv-sheet-head"><h2>${esc(tailShort(row.aircraftId))}</h2><span>${esc(row.model)}</span></header>
      <div class="tb-plane" data-fill="true"></div><p class="tb-status" role="status"></p><ul class="tb-defects"></ul></section>
      <section aria-label="Selected flight"><header class="sv-sheet-head"><h2>${leg ? esc(leg.number) : "No scheduled flight"}</h2>${leg ? verdictChip(leg.verdict) : ""}</header>
      ${leg ? `<p>${esc(leg.from)} → ${esc(leg.to)} · ${esc(dayLabel(leg.departs))} ${esc(hhmm(leg.departs))} UTC</p>` : ""}
      ${planned ? `<div class="actions"><button type="button" class="sv-try" data-find>Find swaps</button> <a class="sv-try" href="${esc(dispatchHref(row.aircraftId, leg.id, "recovery"))}">Open Recovery</a></div>
        <p class="tb-swap-status" role="status"></p><div class="tb-options"></div>
        <details class="sv-words"><summary>Technical details</summary><p>${esc(leg.reasons.join(" · ") || "No blocking findings.")}</p>
        <a href="${esc(dispatchHref(row.aircraftId, leg.id, "why"))}">Trace the verdict</a> · <a href="${esc(dispatchHref(row.aircraftId, leg.id, "details"))}">Rules and procedures</a></details>` : ""}</section>`;

    const list = detail.querySelector(".tb-defects");
    defects = panelLoader(list, detail.querySelector(".tb-status"));
    const plane = detail.querySelector(".tb-plane");
    defects.load("Loading aircraft defects…", (signal) => ui.defects(row.aircraftId, signal), (result) => {
      holo = mountHologram(plane, result.defects, { model: row.model });
      list.innerHTML = result.defects.length ? result.defects.map((d) => `<li>${esc(d.plain)}</li>`).join("") : "<li>No open defects.</li>";
    });
    if (!planned) return;
    const options = detail.querySelector(".tb-options");
    swaps = panelLoader(options, detail.querySelector(".tb-swap-status"));
    detail.querySelector("[data-find]").onclick = () => {
      preview = null;
      drawGrid();
      swaps.load("Checking both rotations…", (signal) => ui.swaps(leg.id, signal), (result) => {
        options.innerHTML = (result.options.length ? result.options.map((opt, index) => `<div class="tb-option"><b>${esc(tailShort(opt.aircraftId))} · ${esc(opt.outcome)}</b>
          <span>${esc(opt.summary)}</span><button class="sv-try" type="button" data-preview="${index}" aria-pressed="false">Preview swap</button></div>`).join("") : "<p>No eligible swap for this flight.</p>") +
          `<small>Same type and departure airport · 45-minute minimum turn. ${result.storeUnchanged ? "Original assignments verified after rollback." : "Original assignments could not be verified."}</small>`;
        options.onclick = (event) => {
          const button = event.target.closest("[data-preview]");
          if (!button) return;
          const opt = result.options[Number(button.dataset.preview)];
          preview = preview === opt ? null : opt;
          for (const b of options.querySelectorAll("[data-preview]")) {
            const active = result.options[Number(b.dataset.preview)] === preview;
            b.setAttribute("aria-pressed", String(active));
            b.textContent = active ? "Clear preview" : "Preview swap";
          }
          drawGrid();
        };
      });
    };
  }
  grid.onclick = (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const leg = legs.get(button.dataset.leg);
    const row = schedule.rows.find((r) => r.aircraftId === (leg?.aircraftId ?? button.dataset.tail));
    if (!row) return;
    const selector = leg ? `[data-leg="${CSS.escape(leg.id)}"]` : `[data-tail="${CSS.escape(row.aircraftId)}"]`;
    select(row, leg ?? pickFlight(row));
    grid.querySelector(selector)?.focus({ preventScroll: true });
  };
  const first = schedule.rows.find((r) => r.legs.some((leg) => leg.verdict === "NO_GO")) ?? schedule.rows[0];
  if (first) select(first, pickFlight(first));
  else detail.textContent = "No aircraft in this schedule.";
  return cleanup;
}
