// Small helpers shared by the Flights, Fleet and Dispatch pages.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const webUrl = (value) => /^https?:\/\//i.test(value ?? "") && URL.canParse(value) ? value : "";
export const assetUrl = (id) => `/api/asset/${encodeURIComponent(id)}`;

/** Load a panel and discard a response if a newer request or a close supersedes it. */
export function panelLoader(content, status) {
  let request;
  return {
    cancel() {
      request?.abort();
      content.setAttribute("aria-busy", "false");
    },
    async load(message, read, render) {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      const current = () => !signal.aborted && content.isConnected;
      content.replaceChildren();
      content.setAttribute("aria-busy", "true");
      status.textContent = message;
      try {
        const value = await read(signal);
        if (current()) {
          render(value);
          status.textContent = "";
        }
      } catch (error) {
        if (current()) status.textContent = error.message;
      } finally {
        if (current()) content.setAttribute("aria-busy", "false");
      }
    },
  };
}

/** Only problems carry colour: GO is neutral, NO-GO red, HOLD hatched amber, FLOWN faint. */
export const vcls = (v) => (v === "GO" ? "go" : v === "HOLD" ? "hold" : v === "FLOWN" ? "flown" : "nogo");
export const vword = (v) => (v === "NO_GO" ? "Can't go" : v === "HOLD" ? "Hold" : v === "FLOWN" ? "Flown" : "Can go");
export const vglyph = (v) => (v === "NO_GO" ? "✕" : v === "HOLD" ? "!" : v === "FLOWN" ? "·" : "✓");
export const VERDICT_ORDER = { NO_GO: 0, HOLD: 1, GO: 2, FLOWN: 3 };

export function verdictChip(verdict, { title = false } = {}) {
  const label = esc(vword(verdict));
  return `<span class="chip ${vcls(verdict)}"${title ? ` title="${label}"` : ""}><i aria-hidden="true">${vglyph(verdict)}</i><span>${label}</span></span>`;
}

export function aircraftStatusChip({ cls, text }) {
  return `<span class="chip ${esc(cls)}">${esc(text)}</span>`;
}

/** Compact label for a repair or swap suggested by the dispatch engine. */
export function wayLabel(way, swap) {
  if (way.kind === "tail_swap") {
    return swap ? `Swap with ${way.aircraftId} at ${swap.at}` : `Fly it on ${way.aircraftId}`;
  }
  return way.plain.replace(/\s*\((?:DEF|TL)-[\w-]+\)/g, "").replace(/,?\s+and\s+\S+\s+can go.*$/, "");
}

export const hhmm = (iso) => iso.slice(11, 16);
/** "2026-11-30" → "Mon 30 Nov" */
export const dayLabel = (d) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
/** "2026-11-30T19:00:00Z" → "30 Nov" */
export const shortDay = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
/** "A320CEO" → "A320", "B737NG" → "737". */
export const typeShort = (t) => (/A320/i.test(t) ? "A320" : /737/.test(t) ? "737" : t);
/** "DG-B738-01" → "B738-01" */
export const tailShort = (id) => String(id).replace(/^DG-/, "");

/** Finding codes in a word or two, for tables. */
const REASON = {
  OPEN_WRITE_UP: "Open write-up",
  CAPABILITY_LOST: "Capability lost",
  PREREQUISITE_INOPERATIVE: "Prerequisite broken",
  WRITE_UP_NOT_ADDRESSED: "Wrong deferral",
  DEFERRAL_EXPIRED: "Deferral expired",
  DEFERRAL_DUE_TODAY: "Deferral due",
  BELOW_MINIMUM_EQUIPMENT: "Below minimum",
  NO_MEL_RELIEF: "No MEL relief",
  CAPABILITY_NOT_CERTIFIED: "Not certified",
  CONSIDERED_INOPERATIVE: "Treated as broken",
  CHECK_CONDITION: "Check condition",
};
/** ["NO_GO:CAPABILITY_LOST", "ACTION:…"] → "Capability lost" (blocking and hold reasons only). */
export const reasonText = (codes = []) =>
  [...new Set(codes.filter((c) => /^(NO_GO|HOLD):/.test(c)).map((c) => REASON[c.split(":")[1]] ?? c.split(":")[1].replace(/_/g, " ").toLowerCase()))].join(" · ");

/** An aircraft's status over the window, in one word or two. */
export function rowStatus(row) {
  const planned = row.legs.filter((l) => l.verdict !== "FLOWN");
  const blocked = planned.filter((l) => l.verdict === "NO_GO").length;
  const counts = { planned: planned.length, blocked, next: planned[0] };
  if (!planned.length) return { ...counts, cls: "idle", key: "ready", text: "No flights" };
  if (blocked === planned.length) return { ...counts, cls: "nogo", key: "grounded", text: "Grounded" };
  if (blocked) return { ...counts, cls: "warn", key: "issues", text: `${blocked} can't go` };
  if (planned.some((l) => l.verdict === "HOLD")) return { ...counts, cls: "hold", key: "issues", text: "Hold" };
  return { ...counts, cls: "go", key: "ready", text: "Ready" };
}

/** The flight to open for an aircraft: its first that can't go, else its first hold, else its next. */
export const pickFlight = (row) =>
  row.legs.find((l) => l.verdict === "NO_GO") ?? row.legs.find((l) => l.verdict === "HOLD") ?? row.legs.find((l) => l.verdict !== "FLOWN") ?? row.legs[0];

/** Addresses: #/flights, #/fleet, #/dispatch/<aircraft>/<flight>/<tab>. */
export const dispatchHref = (aircraftId, flightId, tab) =>
  `#/dispatch/${[aircraftId, flightId, tab].filter(Boolean).map(encodeURIComponent).join("/")}`;

/** A segmented control; `options` = [[value, label], …]. */
export const seg = (name, label, current, options) =>
  `<div class="seg" role="group" aria-label="${esc(label)}">${options
    .map(([v, text]) => `<button type="button" data-f="${esc(name)}" data-v="${esc(v)}" class="${current === v ? "on" : ""}" aria-pressed="${current === v}">${text}</button>`)
    .join("")}</div>`;

export function sortHeading(key, label, sort, direction) {
  if (!key) return `<th scope="col">${esc(label)}</th>`;
  const active = sort === key;
  const order = active ? (direction > 0 ? "ascending" : "descending") : "none";
  const arrow = active ? (direction > 0 ? "↑" : "↓") : "";
  return `<th scope="col" aria-sort="${order}"><button type="button" data-sort="${esc(key)}">${esc(label)}<i aria-hidden="true">${arrow}</i></button></th>`;
}

/** Re-render while typing in a filter box without losing the caret. */
export function keepCaret(el, selector, render) {
  const active = document.activeElement?.matches?.(selector) ? document.activeElement.selectionStart : null;
  render();
  if (active === null) return;
  const input = el.querySelector(selector);
  input?.focus();
  input?.setSelectionRange(active, active);
}
