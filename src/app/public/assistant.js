import { dispatchHref, esc } from "/common.js";

const SUGGESTIONS = {
  flight: [["verdict", "Why this verdict?"], ["recovery", "Which plan helps the most flights?"]],
  flights: [["blocked_flights", "Which flights are blocked?"]],
  fleet: [["fleet_impact", "Which aircraft have the most blocked flights?"]],
  aircraft: [["fleet_impact", "Which flights are blocked on this aircraft?"]],
};

function sourcesHtml(result, entry, scope) {
  const routeLink = ({ aircraftId, flightId, tab, title }, node) => {
    const route = dispatchHref(aircraftId, flightId, tab);
    const href = node ? `${route}?${new URLSearchParams({ node })}` : route;
    return `<a class="sv-try" data-assistant-route href="${esc(href)}">${esc(title)}</a>`;
  };
  const links = (result.links ?? []).map((link) => routeLink(link));
  if (scope.kind === "flight") {
    const flight = { aircraftId: entry.aircraftId, flightId: scope.flightId };
    links.push(...(result.nodes ?? []).map(({ id, title }) => routeLink({ ...flight, tab: "why", title }, id)));
    if (result.recovery) links.push(routeLink({ ...flight, tab: "recovery", title: "Open Recovery" }));
    if (result.files?.length) links.push(routeLink({ ...flight, tab: "evidence", title: "View Evidence" }));
  }
  if (!links.length) return "";
  return `<div class="assistant-citations"><span class="sv-kicker">Sources</span><div class="actions">${links.join("")}</div></div>`;
}

export function mountAssistant(panel, trigger, { requestAnswer, scopeFor }) {
  panel.innerHTML = `<header class="sv-sheet-head assistant-header">
      <h2 id="ask-title">Ask DeferGraph</h2>
      <button class="sv-try" type="button" data-assistant-close>Close</button>
    </header>
    <div class="assistant-controls">
      <label for="ask-scope" class="sv-kicker">Scope</label>
      <select id="ask-scope" class="dispatch-select"></select>
      <div class="actions" data-assistant-suggestions></div>
    </div>
    <div class="assistant-thread" role="log" aria-label="Conversation"></div>
    <footer class="assistant-footer">
      <form class="assistant-form" hidden>
        <label for="ask-question" class="sv-kicker">Question</label>
        <textarea id="ask-question" class="dispatch-select" name="question" rows="2" maxlength="1000" required></textarea>
        <button class="btn" type="submit">Ask</button>
      </form>
      <p class="sv-muted assistant-setup">Typed questions: local mode, with a model key.</p>
    </footer>`;
  const picker = panel.querySelector("#ask-scope");
  const form = panel.querySelector(".assistant-form");
  const thread = panel.querySelector(".assistant-thread");
  const suggestions = panel.querySelector("[data-assistant-suggestions]");
  const history = [];
  let entries = [];
  let pageContext = "";
  let restoreFocus = trigger;
  let busy = false;

  function renderSuggestions() {
    suggestions.innerHTML = (SUGGESTIONS[picker.value] ?? []).map(([kind, question]) =>
      `<button class="sv-try" type="button" data-ask-kind="${kind}" ${busy ? "disabled" : ""}>${question}</button>`).join("");
    form.querySelector("button").disabled = busy;
  }

  function open({ key, from = trigger } = {}) {
    if (key && entries.some((entry) => entry.key === key)) {
      picker.value = key;
      renderSuggestions();
    }
    if (panel.hidden) restoreFocus = from;
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    (form.hidden ? picker : form.elements.question).focus({ preventScroll: true });
  }

  function close() {
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    (restoreFocus.isConnected && restoreFocus.getClientRects().length ? restoreFocus : trigger).focus({ preventScroll: true });
  }

  async function ask(question, request) {
    const entry = entries.find(({ key }) => key === picker.value);
    if (busy || !entry) return;
    const scope = scopeFor(entry);
    const button = suggestions.querySelector(`[data-ask-kind="${request.kind}"]`);
    const restoreSuggestion = document.activeElement === button;
    busy = true;
    if (restoreSuggestion) picker.focus({ preventScroll: true });
    renderSuggestions();
    const turn = document.createElement("article");
    turn.className = "assistant-turn";
    turn.innerHTML = `<span class="sv-kicker">${esc(entry.label)}</span><h3>${esc(question)}</h3>
      <div class="assistant-answer" role="status"><p class="sv-muted">Checking the graph…</p></div>`;
    thread.append(turn);
    thread.scrollTop = thread.scrollHeight;
    const answer = turn.querySelector(".assistant-answer");
    try {
      if (!scope) throw new Error("The schedule is loading. Try again in a moment.");
      const result = await requestAnswer({ scope, request });
      answer.innerHTML = `<div class="assistant-copy">${formatAnswer(result.answer)}</div>${sourcesHtml(result, entry, scope)}`;
      history.push({ question, answer: result.answer.slice(0, 3000) });
      if (history.length > 4) history.shift();
    } catch (error) {
      answer.textContent = error.message;
    } finally {
      busy = false;
      renderSuggestions();
      if (restoreSuggestion && document.activeElement === picker) {
        suggestions.querySelector(`[data-ask-kind="${request.kind}"]`)?.focus({ preventScroll: true });
      }
    }
  }

  trigger.addEventListener("click", () => panel.hidden ? open() : close());
  picker.addEventListener("change", renderSuggestions);
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  });
  panel.addEventListener("click", (event) => {
    const kind = event.target.closest("[data-ask-kind]")?.dataset.askKind;
    const suggestion = SUGGESTIONS[picker.value]?.find(([key]) => key === kind);
    if (suggestion) void ask(suggestion[1], { kind });
    const route = event.target.closest("[data-assistant-route]");
    if (event.target.closest("[data-assistant-close]") || (route && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)) close();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const question = form.elements.question.value.trim();
    if (!question || busy) return;
    form.reset();
    void ask(question, { kind: "question", question, history: [...history] });
  });

  return {
    open,
    setEnabled(enabled) {
      form.hidden = !enabled;
      panel.querySelector(".assistant-setup").hidden = enabled;
    },
    setContext(next, preferred) {
      const key = `${preferred}:${next.find((entry) => entry.key === preferred)?.id ?? ""}`;
      const selected = key === pageContext && next.some((entry) => entry.key === picker.value) ? picker.value : preferred;
      entries = next;
      pageContext = key;
      picker.innerHTML = entries.map(({ key, label }) => `<option value="${esc(key)}">${esc(label)}</option>`).join("");
      picker.value = selected;
      renderSuggestions();
    },
  };
}

/** Escaped text with **bold** turned into <strong>. Models often ignore "plain text" and use it. */
function formatAnswer(text) {
  return esc(text).replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
}
