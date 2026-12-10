import { dayLabel, dispatchHref, esc, panelLoader, tailShort, verdictChip, vword } from "/common.js";

const REASON = {
  OPEN_WRITE_UP: "Open write-up",
  CAPABILITY_LOST: "Required capability unavailable",
  CAPABILITY_NOT_CERTIFIED: "Aircraft lacks a required certification",
  PREREQUISITE_INOPERATIVE: "Equipment required by a relief is inoperative",
  WRITE_UP_NOT_ADDRESSED: "Selected rule does not cover the write-up",
  DEFERRAL_EXPIRED: "Deferral expired",
  DEFERRAL_DUE_TODAY: "Deferral due",
  BELOW_MINIMUM_EQUIPMENT: "Below minimum equipment",
  NO_MEL_RELIEF: "No applicable relief",
  CONSIDERED_INOPERATIVE: "Related equipment treated as inoperative",
  CHECK_CONDITION: "Relief condition needs confirmation",
};

function tableHtml(data) {
  if (!data.rows.length) return '<p class="sv-muted">No aircraft in this forecast.</p>';
  const dates = data.rows[0].cells.map((cell) => cell.date);
  return `<div class="forecast-scroll" role="region" aria-label="Fleet forecast table" tabindex="0">
    <table class="tbl forecast-table" aria-label="Seven-day fleet forecast">
      <thead><tr><th scope="col">Aircraft</th>${dates.map((date) => `<th scope="col">${esc(dayLabel(date))}</th>`).join("")}</tr></thead>
      <tbody>${data.rows.map((row, index) => `<tr><th scope="row">${esc(tailShort(row.aircraftId))}</th>
        ${row.cells.map((cell, day) => `<td><button type="button" class="forecast-cell" data-forecast-row="${index}"
          data-forecast-day="${day}" aria-controls="forecast-detail" aria-pressed="false"
          aria-label="${esc(`${tailShort(row.aircraftId)} · ${dayLabel(cell.date)} · ${vword(cell.verdict)}${cell.dueToday.length ? ` · Due ${cell.dueToday.join(", ")}` : ""}`)}">
          ${verdictChip(cell.verdict)}${cell.dueToday.length ? `<small>Due ${esc(cell.dueToday.join(", "))}</small>` : ""}</button></td>`).join("")}</tr>`).join("")}</tbody>
    </table></div>`;
}

function detailHtml(row, cell) {
  return `<header class="sv-sheet-head"><h3 id="forecast-detail-title" tabindex="-1">${esc(tailShort(row.aircraftId))} · ${esc(dayLabel(cell.date))}</h3>${verdictChip(cell.verdict)}</header>
    ${cell.dueToday.length ? `<p class="forecast-due"><b>Deferrals due</b> ${esc(cell.dueToday.join(", "))}</p>` : ""}
    ${cell.reasons.length ? `<ul>${cell.reasons.map((reason) => {
      const [level, code] = reason.split(":");
      const label = REASON[code] ?? code?.replaceAll("_", " ").toLowerCase() ?? reason;
      return `<li><b>${esc(level === "NO_GO" ? "Blocks" : level === "HOLD" ? "Hold" : "Action")}</b> · ${esc(label)}</li>`;
    }).join("")}</ul>` : '<p class="sv-muted">No dispatch findings.</p>'}
    ${cell.flightIds.length ? `<ul class="mel-links">${cell.flightIds.map((id) =>
      `<li><a class="sv-try mel-item-link" href="${esc(dispatchHref(row.aircraftId, id, "details"))}">${esc(id.split("-")[0])} · Dispatch details</a></li>`).join("")}</ul>`
      : '<p class="sv-muted">No flights for this date. The forecast uses a standard flight check for the aircraft.</p>'}`;
}

export function mountFleetForecast(host, { from, readForecast, onDate }) {
  host.innerHTML = `<form class="forecast-controls">
      <label for="forecast-from">Week starting</label>
      <input id="forecast-from" class="dispatch-select" name="from" type="date" value="${esc(from)}" required>
      <button class="sv-try" type="submit">Update forecast</button>
    </form>
    <p class="forecast-status" role="status" aria-atomic="true"></p>
    <p class="forecast-scroll-hint sv-muted" hidden data-forecast-hint>Scroll across for all seven days.</p>
    <div data-forecast-table></div>
    <section class="forecast-detail" id="forecast-detail" aria-labelledby="forecast-detail-title" hidden></section>`;
  const form = host.querySelector("form");
  const status = host.querySelector(".forecast-status");
  const hint = host.querySelector("[data-forecast-hint]");
  const table = host.querySelector("[data-forecast-table]");
  const detail = host.querySelector("#forecast-detail");
  const loader = panelLoader(table, status);
  let forecast;
  let selected;

  function load(date) {
    onDate(date);
    selected = null;
    detail.hidden = true;
    hint.hidden = true;
    return loader.load("Loading seven-day forecast…", (signal) => readForecast(date, signal), (data) => {
      forecast = data;
      table.innerHTML = tableHtml(data);
      hint.hidden = data.rows.length === 0;
    });
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void load(form.elements.from.value);
  });
  table.addEventListener("click", (event) => {
    const button = event.target.closest("[data-forecast-row]");
    if (!button) return;
    const row = forecast.rows[Number(button.dataset.forecastRow)];
    const cell = row.cells[Number(button.dataset.forecastDay)];
    selected?.setAttribute("aria-pressed", "false");
    selected = button;
    selected.setAttribute("aria-pressed", "true");
    detail.hidden = false;
    detail.innerHTML = detailHtml(row, cell);
    detail.querySelector("h3").focus({ preventScroll: true });
    detail.scrollIntoView({ block: "nearest" });
  });
  void load(from);
}
