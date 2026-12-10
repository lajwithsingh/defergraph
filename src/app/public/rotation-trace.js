import { assetUrl, esc, tailShort, verdictChip, vword } from "/common.js";

const matchLabel = (matched) => matched.length ? `<span class="trace-match">${esc(matched.join(" + "))}</span>` : "";
const pathHtml = (path) => `<code class="trace-path">${path.map(esc).join(" → ")}</code>`;
const regressed = (leg) => leg.before !== "NO_GO" && leg.after === "NO_GO";

function assignmentPath([writeUp, writtenOn, aircraft, flownBy, flight]) {
  return `<code class="trace-path">${esc(writeUp)} —${esc(writtenOn)}→ ${esc(aircraft)} ←${esc(flownBy)}— ${esc(flight)}</code>`;
}

function sourceFile(file) {
  const url = assetUrl(file.assetId);
  const title = esc(file.title);
  const image = file.kind === "image" || file.kind === "page";
  const control = image
    ? `<button type="button" class="trace-photo" data-trace-photo="${url}" data-caption="${title}"><img src="${url}" alt="${title}" loading="lazy"></button>`
    : `<a class="trace-file" href="${url}" target="_blank" rel="noopener">${title}</a>`;
  return `<li>${control}${matchLabel(file.matched)}</li>`;
}

function writeUpHtml(writeUp) {
  const evidence = [...writeUp.evidence].sort((a, b) => b.matched.length - a.matched.length);
  return `<article class="trace-source">
    <h5>${esc(writeUp.id)} ${matchLabel(writeUp.matched)}</h5>
    <p>${esc(writeUp.text)}</p>
    ${evidence.length ? `<ul class="trace-files">${evidence.map(sourceFile).join("")}</ul>` : ""}
    <details><summary>Assignments carrying this fault (${writeUp.impacts.length})</summary>
      <ul class="trace-paths">${writeUp.impacts.map(({ path }) => `<li>${assignmentPath(path)}</li>`).join("")}</ul>
    </details>
  </article>`;
}

function rotationHtml(rotation, trace) {
  const arrivals = new Map(rotation.links.map((link) => [link.to, link.airport]));
  const labels = new Map(rotation.flights.map((flight) => [flight.id, flight.number]));
  const predecessors = new Map(rotation.links.map((link) => [link.to, labels.get(link.from)]));
  return `<article class="trace-rotation">
    <h5>${esc(tailShort(rotation.aircraftId))}</h5>
    <ol>${rotation.flights.map((leg) => {
      const airport = arrivals.get(leg.id);
      const verdictId = `trace-verdict-${esc(leg.id)}`;
      return `<li${airport ? ' class="trace-linked"' : ""}>
        ${airport ? `<div class="trace-turn" aria-label="${esc(`Continues from ${predecessors.get(leg.id)} at ${airport}`)}">via ${esc(airport)}</div>` : ""}
        <button type="button" class="trace-leg" data-inspect="${esc(leg.id)}" data-option="${esc(trace.planId)}"
          aria-label="${esc(`Inspect ${leg.number} in swap trace`)}" aria-describedby="${verdictId}"${regressed(leg) ? " data-regression" : ""}>
          <span><b>${esc(leg.number)}</b> · ${esc(leg.from)} → ${esc(leg.to)}</span>
          <span class="trace-leg-verdict" id="${verdictId}">${esc(vword(leg.before))} →
            ${verdictChip(leg.after)}</span>
        </button>
      </li>`;
    }).join("")}</ol>
  </article>`;
}

export function rotationTraceHtml(trace, example) {
  const rotations = [...trace.rotations].sort((a, b) => b.flights.filter(regressed).length - a.flights.filter(regressed).length);
  return `<div class="trace-grid">
    <section class="trace-evidence" aria-label="Connected write-ups">
      <h4>Evidence carried by the aircraft</h4>
      ${example && trace.search.query && !trace.search.hasMatches && trace.search.query !== "GEN 1 DRIVE"
        ? '<button type="button" class="sv-try trace-example" data-trace-example="GEN 1 DRIVE">Search “GEN 1 DRIVE”</button>' : ""}
      ${trace.writeUps.length ? trace.writeUps.map(writeUpHtml).join("") : '<p class="sv-muted">No inherited write-up newly blocks a moved flight in this swap.</p>'}
    </section>
    <section class="trace-flights" aria-label="Simulated rotations">
      <h4>Flights reassigned by the swap</h4>
      <p><b>${esc(trace.target.number)}</b> ${esc(vword(trace.target.before))} → ${esc(vword(trace.target.after))}</p>
      ${rotations.map((rotation) => rotationHtml(rotation, trace)).join("")}
    </section>
  </div>
  ${trace.baselineRules.length ? `<details class="trace-rules">
    <summary>Why ${esc(trace.target.number)} was blocked before the swap</summary>
    ${trace.baselineRules.map((rule) => `<p>${esc(rule.message)}</p><ul class="trace-paths">${rule.paths.map((path) =>
      `<li>${pathHtml(path)}</li>`).join("")}</ul>`).join("")}
  </details>` : ""}`;
}
