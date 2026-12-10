// Rehearse tab: try changes and see their effect on the aircraft, the answer and its technical detail. Every
// change is rehearsed on the server in a transaction that is rolled back, so nothing here is saved.
import { esc, vcls, vword, wayLabel } from "/common.js";
import { mountHologram } from "/hologram.js";
import { melItemButton } from "/mel-reference.js";

const capShort = (id) => (id === "ETOPS_BEYOND_120" ? "ETOPS 120+" : String(id).replace(/_/g, " "));
const at = (iso) => (iso ? `${new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" })} ${iso.slice(11, 16)} UTC` : "");
const LEVEL = { NO_GO: "Blocks", HOLD: "Hold", ACTION: "To do", INFO: "Info" };
/** The unit a write-up names, from a candidate's "governs IDG-1 named in the write-up". */
const unitFromVia = (c) => (/governs (.+?) named/.exec(c.via ?? "")?.[1].split(",")[0].trim() ?? "1");
/**
 * Mount the rehearsal space for the flight in `view` inside `host`.
 * deps = { data: Promise<{ ways, swaps }>, preset: { repair, rectify, swap }, rehearse(changes), defects(aircraftId), flightOn(aircraftId) }.
 * Returns { apply(preset), destroy() }. The ways and swap options join the left rail when they arrive.
 */
export function mountStage(host, view, deps) {
  const f = view.story.flight;
  const tail = view.report.aircraftId;
  const chg = { repair: new Set(), rectify: new Set(), defer: new Map(), swap: null };
  const st = { result: null, busy: false, seq: 0, defects: new Map(), holo: null, alive: true };
  let extra = { ways: null, swaps: null };

  const el = document.createElement("div");
  el.className = "stage";
  el.innerHTML = `
    <header class="sv-sheet-head stg-top">
      <span class="stg-tag">Sandbox</span>
      <span class="stg-flight"><b>${esc(f.number)}</b> ${esc(f.from)} <i>→</i> ${esc(f.to)}</span>
      <span class="stg-safe">Changes are simulated</span>
    </header>
    <div class="stg-body">
      <aside class="stg-rail stg-changes" aria-label="Changes"><div class="stg-h">Changes</div><p class="stg-muted">Loading…</p></aside>
      <div class="stg-world">
        <div class="stg-hud tl"><span>Tail</span><b class="stg-tail">${esc(tail)}</b><span>${esc(view.report.model)}</span></div>
        <div class="stg-hud tr"><span>${esc(view.flight.from)} → ${esc(view.flight.to)}</span><b>${esc(at(view.flight.departs))}</b></div>
        <div class="stg-model">
          <div class="stg-holo" data-fill="1"></div>
          <div class="stg-callouts" aria-hidden="true"></div>
        </div>
        <div class="stg-hint">Drag in any direction or use the arrow keys to orbit</div>
      </div>
      <aside class="stg-rail stg-result" aria-label="Answer" aria-live="polite"></aside>
    </div>`;
  host.append(el);
  const $ = (s) => el.querySelector(s);

  // ---------- the aircraft ----------
  const aircraftNow = () => chg.swap ?? tail;
  const defectsOf = async (id) => {
    if (!st.defects.has(id)) st.defects.set(id, await deps.defects(id).then((r) => r.defects).catch(() => []));
    return st.defects.get(id);
  };
  const marked = (list) =>
    chg.swap ? list : list.map((d) => ({ ...d, state: chg.repair.has(d.id) || chg.rectify.has(d.id) ? "fixed" : chg.defer.has(d.id) ? "deferred" : undefined }));
  const callouts = $(".stg-callouts");
  let labels = [];
  let measuredWidth = 0;
  const drawCallouts = (list) => {
    callouts.innerHTML = list
      .map((d) => {
        const status = d.state === "fixed" ? "Fixed" : d.state === "deferred" ? "Deferred" :
          d.kind === "write-up" ? "Open write-up" : d.dueOn ? `Deferred · due ${d.dueOn.slice(5)}` : "Deferred";
        return `<div class="stg-co ${d.state ?? "open"}"><i class="stg-co-leader"></i><div class="stg-co-box">
          <b>${esc(d.systemName || d.system)}</b><span class="stg-co-meta">${esc(d.id)} · ${esc(status)}</span></div></div>`;
      })
      .join("");
    labels = [...callouts.children].map((el) => ({ el, leader: el.firstElementChild, box: el.lastElementChild }));
    measuredWidth = 0;
  };

  // Keep labels inside the viewer and clear of nearby pins and important aircraft features.
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
  const place = (points, features) => {
    const width = callouts.clientWidth;
    const height = callouts.clientHeight;
    if (!width || !height) return;
    if (measuredWidth !== width) {
      for (const label of labels) {
        label.width = label.box.offsetWidth;
        label.height = label.box.offsetHeight;
      }
      measuredWidth = width;
    }
    const placed = [];
    points.forEach((p, i) => {
      const label = labels[i];
      if (!label) return;
      const right = p.x + 22;
      const left = p.x - 22 - label.width;
      const above = p.y - label.height - 24;
      const below = p.y + 24;
      const center = p.x - label.width / 2;
      const candidates = [[left, above], [left, below], [right, above], [right, below], [center, above - 10],
        [center, below + 10], [left, below + 32], [right, below + 32], [center, above - label.height - 22]];
      let best;
      for (const [position, [x, y]] of candidates.entries()) {
        const l = clamp(x, 6, width - label.width - 6);
        const t = clamp(y, 6, height - label.height - 6);
        const r = l + label.width;
        const b = t + label.height;
        const endX = clamp(p.x, l, r);
        const endY = clamp(p.y, t, b);
        const distance = Math.hypot(endX - p.x, endY - p.y);
        const overlap = placed.reduce((area, a) =>
          area + Math.max(0, Math.min(r, a.r + 5) - Math.max(l, a.l - 5)) *
            Math.max(0, Math.min(b, a.b + 5) - Math.max(t, a.t - 5)), 0);
        const covers = (point, padding) => point.x >= l - padding && point.x <= r + padding && point.y >= t - padding && point.y <= b + padding;
        const blocked = points.filter((point) => covers(point, 8)).length;
        const occluded = features.filter((point) => covers(point, 5)).length;
        const preference = position < 4 && ((position < 2) !== (p.x < width / 2)) ? 8 : 0;
        const relocation = label.position !== undefined && position !== label.position ? 15 : 0;
        const score = overlap * 2 + blocked * 800 + occluded * 24 + distance + Math.hypot(l - x, t - y) * .5 + preference + relocation;
        if (!best || score < best.score) best = { l, t, r, b, endX, endY, distance, score, position };
      }
      placed.push(best);
      label.position = best.position;
      const angle = Math.atan2(best.endY - p.y, best.endX - p.x);
      label.el.classList.toggle("behind", p.behind);
      label.box.style.transform = `translate(${Math.round(best.l)}px, ${Math.round(best.t)}px)`;
      label.leader.style.transform = `translate(${p.x}px, ${p.y}px) rotate(${angle}rad) scaleX(${best.distance})`;
    });
  };
  const showAircraft = async () => {
    const id = aircraftNow();
    const list = marked(await defectsOf(id));
    if (!st.alive || id !== aircraftNow()) return;
    $(".stg-tail").textContent = id;
    drawCallouts(list);
    if (st.holo) st.holo.update(list);
    else st.holo = mountHologram($(".stg-holo"), list, { model: view.report.model, onFrame: place });
  };

  // ---------- changes ----------
  const renderChanges = async () => {
    const list = await defectsOf(tail);
    if (!st.alive) return;
    const name = new Map(list.map((d) => [d.id, d.systemName || d.system]));
    const dfr = view.report.openDeferrals.map(
      (d) => `<label class="stg-opt ${chg.repair.has(d.id) ? "on" : ""}">
        <input type="checkbox" data-repair="${esc(d.id)}" ${chg.repair.has(d.id) ? "checked" : ""} ${chg.swap ? "disabled" : ""}>
        <span class="stg-check" aria-hidden="true"></span>
        <span class="stg-txt"><b>Repair ${esc(name.get(d.id) ?? d.title)}</b><small>${esc(d.id)} · MEL ${esc(d.ata)} · due ${esc(d.dueOn)}</small></span></label>`,
    );
    const wu = (view.openWriteUps ?? []).map((w) => {
      const v = chg.rectify.has(w.id) ? "rectify" : chg.defer.has(w.id) ? "defer" : "";
      const picked = chg.defer.get(w.id);
      return `<div class="stg-opt stg-wu ${v ? "on" : ""}">
        <span class="stg-txt"><b>${esc(name.get(w.id) ?? w.id)}</b><small>${esc(w.id)} · open write-up</small></span>
        <div class="seg" role="group" aria-label="${esc(w.id)}">${[["", "Leave"], ["rectify", "Fix"], ["defer", "Defer"]]
          .map(([val, t]) => `<button type="button" data-wu="${esc(w.id)}" data-v="${val}" class="${v === val ? "on" : ""}" aria-pressed="${v === val}" ${chg.swap ? "disabled" : ""}>${t}</button>`)
          .join("")}</div>
        ${v === "defer" ? `<select class="dispatch-select" data-mel="${esc(w.id)}" aria-label="Defer ${esc(w.id)} under">${w.candidates
          .map((c) => `<option value="${esc(c.ata)}|${esc(unitFromVia(c))}" ${picked?.melItem === c.ata ? "selected" : ""}>MEL ${esc(c.ata)} ${esc(c.title)}${c.match === "exact" ? " ✓" : ""}</option>`)
          .join("")}</select>` : ""}
        ${picked ? melItemButton(view.report.typeId, picked.melItem, `Read MMEL ${picked.melItem}`) : ""}
      </div>`;
    });
    const swapOptions = (extra.swaps?.options ?? []).filter((o) => o.outcome !== "none");
    const swaps = swapOptions.length
      ? `<div class="stg-h">Swap aircraft</div>
        ${[{ aircraftId: null }, ...swapOptions]
          .map(
            (o) => `<label class="stg-opt ${chg.swap === o.aircraftId ? "on" : ""}"><input type="radio" name="stg-swap-${esc(view.flight.id)}" data-swap="${esc(o.aircraftId ?? "")}" ${chg.swap === o.aircraftId ? "checked" : ""}>
            <span class="stg-radio" aria-hidden="true"></span>
            <span class="stg-txt">${o.aircraftId ? `<b>Fly on ${esc(o.aircraftId)}</b><small>Swap at ${esc(o.at)} · ${esc(o.summary)}</small>` : `<b>Keep ${esc(tail)}</b><small>No swap</small>`}</span></label>`,
          )
          .join("")}`
      : "";
    const ways = extra.ways?.ways?.length
      ? `<div class="stg-h">Ways to go</div><ul class="sv-evlist">${extra.ways.ways
          .map((w, i) => `<li><button type="button" data-way="${i}"><b>${esc(wayLabel(w))}</b><span>${vword(w.verdictAfter)}</span></button></li>`)
          .join("")}</ul>`
      : "";
    const box = $(".stg-changes");
    box.innerHTML = `<div class="stg-h">Changes</div>
      ${dfr.length || wu.length ? `<div class="stg-list">${dfr.join("")}${wu.join("")}</div>` : `<p class="stg-muted">Nothing open on ${esc(tail)}.</p>`}
      ${swaps}${ways}
      <button type="button" class="stg-clear">Clear changes</button>`;

    for (const c of box.querySelectorAll("[data-repair]"))
      c.addEventListener("change", () => {
        if (c.checked) chg.repair.add(c.dataset.repair);
        else chg.repair.delete(c.dataset.repair);
        update();
      });
    for (const b of box.querySelectorAll("[data-wu]"))
      b.addEventListener("click", () => {
        const id = b.dataset.wu;
        chg.rectify.delete(id);
        chg.defer.delete(id);
        if (b.dataset.v === "rectify") chg.rectify.add(id);
        if (b.dataset.v === "defer") {
          const c = view.openWriteUps.find((w) => w.id === id)?.candidates?.[0];
          if (c) chg.defer.set(id, { melItem: c.ata, unit: unitFromVia(c) });
        }
        update();
      });
    for (const s of box.querySelectorAll("[data-mel]"))
      s.addEventListener("change", () => {
        const [melItem, unit] = s.value.split("|");
        chg.defer.set(s.dataset.mel, { melItem, unit });
        update();
      });
    for (const r of box.querySelectorAll("[data-swap]"))
      r.addEventListener("change", () => apply({ swap: r.dataset.swap || null }, { keep: !r.dataset.swap }));
    for (const b of box.querySelectorAll("[data-way]"))
      b.addEventListener("click", () => {
        const w = extra.ways.ways[Number(b.dataset.way)];
        apply(w.kind === "tail_swap" ? { swap: w.aircraftId } : { repair: w.close, rectify: w.rectify });
      });
    box.querySelector(".stg-clear").addEventListener("click", () => apply({}));
  };

  // ---------- the answer, then its technical detail ----------
  const none = () => !chg.repair.size && !chg.rectify.size && !chg.defer.size && !chg.swap;
  const renderResult = () => {
    const before = view.report.verdict;
    const r = st.result;
    const after = r?.verdict ?? before;
    const lostBefore = new Set(view.report.lostCapabilities.map((c) => c.id));
    const lostAfter = new Set((r?.lost ?? view.report.lostCapabilities).map((c) => c.id));
    const headsBefore = (view.story.reasons ?? []).map((x) => x.headline);
    const headsAfter = (r?.reasons ?? view.story.reasons ?? []).map((x) => x.headline);
    const cleared = headsBefore.filter((h) => !headsAfter.includes(h));
    const watch = r?.watch ?? view.story.watch ?? [];
    const needs = view.report.plannedCapabilities
      .filter((c, _, all) => !(c.id === "ETOPS" && all.some((x) => x.id === "ETOPS_BEYOND_120")))
      .map((c) => {
        const ok = !lostAfter.has(c.id);
        const note = lostBefore.has(c.id) && ok ? "back" : !lostBefore.has(c.id) && !ok ? "lost" : "";
        return `<li class="${ok ? "ok" : "lost"}" title="${esc(c.label)}"><i aria-hidden="true">${ok ? "✓" : "✕"}</i>${esc(capShort(c.id))}${note ? `<span>${note}</span>` : ""}</li>`;
      })
      .join("");
    // Findings by code: the ones still raised after the change, then the ones it cleared.
    const key = (x) => `${x.level}:${x.code}`;
    const findBefore = view.report.findings.filter((x) => x.level !== "INFO");
    const findAfter = (r?.findings ?? view.report.findings).filter((x) => x.level !== "INFO");
    const beforeKeys = new Set(findBefore.map(key));
    const afterKeys = new Set(findAfter.map(key));
    const uniq = (list) => [...new Map(list.map((x) => [key(x), x])).values()];
    const tech = [
      ...uniq(findAfter).map((x) => ({ x, cls: beforeKeys.has(key(x)) ? "" : "new" })),
      ...uniq(findBefore.filter((x) => !afterKeys.has(key(x)))).map((x) => ({ x, cls: "cleared" })),
    ];
    const answer = $(".stg-result");
    answer.setAttribute("aria-busy", String(st.busy));
    answer.innerHTML = `
      <div class="stg-h">Answer</div>
      <div class="stg-verdict ${none() ? "same" : ""}">
        <div><span>Now</span><b class="chip ${vcls(before)}">${vword(before)}</b></div>
        <i aria-hidden="true">→</i>
        <div><span>${chg.swap ? `On ${esc(chg.swap)}` : "With changes"}</span><b class="chip ${vcls(after)}">${st.busy ? "…" : vword(after)}</b></div>
      </div>
      <div class="stg-h">Flight needs</div><ul class="stg-needs">${needs}</ul>
      <div class="stg-h">${after === "GO" ? "Blocking" : "Still blocking"}</div>
      ${headsAfter.length ? `<ol class="stg-reasons">${headsAfter.map((h) => `<li>${esc(h)}</li>`).join("")}</ol>` : `<p class="stg-ok">Nothing.</p>`}
      ${cleared.length ? `<div class="stg-h">Cleared</div><ol class="stg-reasons cleared">${cleared.map((h) => `<li>${esc(h)}</li>`).join("")}</ol>` : ""}
      ${watch.length ? `<div class="stg-h">Watch</div><ul class="stg-watch">${watch.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
      ${r?.restored?.length ? `<div class="stg-h">Restored</div><p class="stg-restored">${r.restored.map(esc).join(" · ")}</p>` : ""}
      ${r?.newlyInoperative?.length ? `<div class="stg-h">Now broken too</div><p class="stg-broken">${r.newlyInoperative.map(esc).join(" · ")}</p>` : ""}
      <div class="stg-h">Technical</div>
      ${tech.length ? `<ul class="stg-tech">${tech.map(({ x, cls }) => `<li class="${cls}" title="${esc(x.message)}"><span class="lv-${esc(x.level)}">${esc(LEVEL[x.level] ?? x.level)}</span><code>${esc(x.code)}</code>${cls ? `<em>${cls}</em>` : ""}</li>`).join("")}</ul>` : `<p class="stg-ok">No findings.</p>`}
      <div class="stg-proof ${r ? "" : "idle"}"><i aria-hidden="true"></i>${r ? (r.rolledBack === false ? "Not rolled back" : "Rehearsed and rolled back · nothing saved") : "Pick a change to rehearse it"}</div>`;
  };

  const update = async () => {
    const seq = ++st.seq;
    renderChanges();
    showAircraft();
    if (none()) {
      st.result = null;
      st.busy = false;
      renderResult();
      return;
    }
    st.busy = true;
    renderResult();
    try {
      let result;
      if (chg.swap) {
        const v = await deps.flightOn(chg.swap);
        result = { verdict: v.report.verdict, reasons: v.story.reasons, watch: v.story.watch, lost: v.report.lostCapabilities, findings: v.report.findings, restored: [], rolledBack: true };
      } else {
        const r = await deps.rehearse({
          repair: [...chg.repair],
          rectify: [...chg.rectify],
          defer: [...chg.defer].map(([techLogId, d]) => ({ techLogId, ...d })),
        });
        result = {
          verdict: r.verdictAfter,
          reasons: r.story.reasons,
          watch: r.story.watch,
          lost: r.after.lostCapabilities,
          findings: r.after.findings,
          restored: r.restored,
          newlyInoperative: r.newlyInoperative,
          rolledBack: r.rolledBack,
        };
      }
      if (seq !== st.seq || !st.alive) return;
      st.result = result;
    } catch (err) {
      if (seq !== st.seq || !st.alive) return;
      st.result = { verdict: view.report.verdict, reasons: [{ headline: err.message }], watch: [], lost: view.report.lostCapabilities, findings: view.report.findings, restored: [] };
    }
    st.busy = false;
    renderResult();
  };

  /** Start from a preset ({} clears every change). A swap replaces repairs; keep:true leaves them. */
  function apply(preset = {}, { keep = false } = {}) {
    if (!keep) {
      chg.repair = new Set(preset.repair ?? []);
      chg.rectify = new Set(preset.rectify ?? []);
      chg.defer = new Map();
    }
    chg.swap = preset.swap ?? null;
    update();
  }

  renderResult();
  Promise.resolve(deps.data)
    .then((d) => {
      if (!st.alive || !d) return;
      extra = { ways: d.ways ?? null, swaps: d.swaps ?? null };
      renderChanges();
    })
    .catch(() => {});
  apply(deps.preset ?? {});

  return {
    el,
    apply,
    destroy() {
      st.alive = false;
      st.holo?.destroy();
      el.remove();
    },
  };
}
