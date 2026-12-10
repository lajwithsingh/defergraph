import { assetUrl, esc, panelLoader, webUrl } from "/common.js";

export function melItemButton(aircraftType, item, label = `MMEL ${item}`, reliefId = "") {
  return `<button class="sv-try mel-item-link" type="button" data-mmel-type="${esc(aircraftType)}"
    data-mmel-item="${esc(item)}" data-mmel-relief="${esc(reliefId)}">${esc(label)}</button>`;
}

export function procedureList(procedures) {
  const label = { M: "Maintenance", O: "Operations" };
  return `<ol class="procedure-list">${procedures.map((step) =>
    `<li><b>${esc(label[step.kind] ?? step.kind)}${step.ata ? ` · ${esc(step.ata)}` : ""}</b>
      <span>${esc(step.text)}</span></li>`).join("")}</ol>`;
}

function facts({ category, installed, required, maxFlightLevel, repairLimit }) {
  const values = [
    ["Category", category],
    ["Installed", installed],
    ["Required", required],
    ["Maximum flight level", maxFlightLevel],
    ["Repair limit", repairLimit],
  ];
  return `<dl class="mel-facts">${values.filter(([, value]) => value != null && value !== "").map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>`;
}

function reliefHtml(relief, aircraftType, show) {
  const row = relief.id.split("/").at(-1)?.replace(/^R/, "");
  const title = [`Relief row ${row}`, relief.option ? `option ${relief.option}` : ""].filter(Boolean).join(" · ");
  const variant = relief.variantTitle || relief.variant;
  return `<details class="mel-relief"${show ? " open" : ""}>
    <summary><b>${esc(title)}</b>${relief.pageLabel ? ` <span class="sv-muted">· page ${esc(relief.pageLabel)}</span>` : ""}</summary>
    ${variant ? `<p class="mel-variant">${esc(variant)}</p>` : ""}
    ${facts(relief)}
    ${relief.pageAsset ? `<button type="button" class="sv-try" data-mel-page="${esc(relief.pageAsset)}" data-page-label="${esc(relief.pageLabel ?? "")}">Open source page</button>` : ""}
    ${relief.remarks ? `<p>${esc(relief.remarks)}</p>`
      : relief.conditions?.length ? `<ul>${relief.conditions.map((condition) => `<li>${esc(condition)}</li>`).join("")}</ul>` : ""}
    ${relief.prohibits?.length ? `<p><b>Restricted capabilities</b> ${esc(relief.prohibits.join(", "))}</p>` : ""}
    ${relief.links?.length ? `<h4>Linked items</h4><ul class="mel-links">${relief.links.map((link) =>
      `<li><button type="button" class="sv-try mel-item-link" data-mel-related="${esc(link.item)}" data-mmel-type="${esc(aircraftType)}">MMEL ${esc(link.item)} · ${esc(link.title)}</button>
        <p>${link.hard === false ? "Verify linked condition" : link.kind === "REQUIRES_ITEM" ? "Requires item to operate" : "Treats item as inoperative"}${link.phrase ? ` · ${esc(link.phrase)}` : ""}</p></li>`).join("")}</ul>` : ""}
  </details>`;
}

function itemHtml(item, reliefId) {
  const selected = item.reliefs.find((relief) => relief.id === reliefId)
    ?? item.reliefs.find((relief) => item.selected.includes(relief.id)) ?? item.reliefs[0];
  const otherRows = item.reliefs.filter((relief) => relief !== selected);
  return `${facts(item)}
    <section class="mel-section"><h3>Relief rows</h3>
      ${selected ? reliefHtml(selected, item.aircraftType, true) : '<p class="sv-muted">Load the full MMEL dataset to view source relief rows.</p>'}
      ${otherRows.length ? `<details class="mel-other-rows"><summary>Other relief rows (${otherRows.length})</summary>
        ${otherRows.map((relief) => reliefHtml(relief, item.aircraftType, false)).join("")}</details>` : ""}</section>
    ${item.procedures.length ? `<section class="mel-section"><h3>Procedures</h3>${procedureList(item.procedures)}</section>` : ""}
    ${item.sources.length ? `<section class="mel-section"><h3>Source documents</h3><ul>${item.sources.map((source) => {
      const title = esc(source.title);
      const url = webUrl(source.url);
      return `<li>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${title}</a>` : title}
        ${source.page ? ` · page ${esc(source.page)}` : ""}</li>`;
    }).join("")}</ul></section>` : ""}`;
}

export function mountMelReference(dialog, { readItem, openLightbox }) {
  const title = dialog.querySelector("#mel-title");
  const back = dialog.querySelector("[data-mel-back]");
  const status = dialog.querySelector(".mel-status");
  const body = dialog.querySelector("[data-mel-body]");
  const loader = panelLoader(body, status);
  let current;
  let returnFocus;
  const history = [];

  function load(reference) {
    current = reference;
    title.textContent = `MMEL ${reference.item} · ${reference.aircraftType}`;
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
    back.hidden = history.length === 0;
    return loader.load("Loading MMEL item…", (signal) => readItem(reference, signal), (item) => {
      title.textContent = `MMEL ${item.ata} · ${item.title}`;
      body.innerHTML = itemHtml(item, reference.reliefId);
    });
  }

  back.addEventListener("click", () => {
    const previous = history.pop();
    if (previous) void load(previous);
  });
  dialog.addEventListener("click", (event) => {
    const target = event.target.closest("[data-mel-related], [data-mel-page]");
    if (!target) return;
    if (target.dataset.melPage) {
      openLightbox(assetUrl(target.dataset.melPage),
        target.dataset.pageLabel ? `MMEL page ${target.dataset.pageLabel}` : "MMEL source page");
      return;
    }
    history.push(current);
    void load({ aircraftType: target.dataset.mmelType, item: target.dataset.melRelated });
  });
  dialog.addEventListener("close", () => {
    loader.cancel();
    returnFocus?.focus();
    returnFocus = null;
  });

  return {
    open(reference, focusAfterClose) {
      history.length = 0;
      returnFocus = focusAfterClose;
      if (!dialog.open) dialog.showModal();
      void load(reference);
    },
  };
}
