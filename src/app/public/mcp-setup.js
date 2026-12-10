import { esc } from "/common.js";

function displayName(name) {
  if (/codex/i.test(name)) return "Codex";
  if (/claude[- ]?desktop/i.test(name)) return "Claude Desktop";
  if (/claude[- ]?code/i.test(name)) return "Claude Code";
  return name;
}

const STATES = { connected: "Connected", recent: "Recently seen", idle: "Idle" };
const STATE_ORDER = { connected: 0, recent: 1, idle: 2 };

export function mountMcpSetup(details) {
  const loopback = /^(localhost|127(?:\.\d+){3}|\[::1\])$/i.test(location.hostname);
  const endpoint = new URL("/mcp", loopback ? location.origin : "http://localhost:4173").href;
  const commands = {
    codex: `codex mcp add defergraph-app --url ${endpoint}`,
    claude: `claude mcp add --transport http defergraph-app ${endpoint}`,
  };
  const content = details.querySelector("[data-mcp-setup]");
  const setup = (key, name) => `<section class="mcp-command" aria-labelledby="mcp-${key}-title">
    <h3 id="mcp-${key}-title">${name}</h3>
    <pre><code>${esc(commands[key])}</code></pre>
    <button type="button" class="sv-try" data-copy-mcp="${key}" aria-label="Copy ${name} command">Copy command</button>
  </section>`;
  content.innerHTML = `<p>Run the command for your local client while DeferGraph is running. In a new client session, ask it to check flight <code>DG101-20261130</code> using DeferGraph.</p>
    ${setup("codex", "Codex")}
    ${setup("claude", "Claude Code")}
    <p class="sv-muted mcp-copy-status" data-mcp-copy-status role="status"></p>
    <section class="mcp-activity" aria-labelledby="mcp-activity-title" hidden>
      <h3 id="mcp-activity-title">Local client activity</h3>
      <div data-mcp-clients aria-live="polite"></div>
    </section>`;

  const copyStatus = content.querySelector("[data-mcp-copy-status]");
  content.addEventListener("click", async (event) => {
    const key = event.target.closest("[data-copy-mcp]")?.dataset.copyMcp;
    if (!key) return;
    try {
      await navigator.clipboard.writeText(commands[key]);
      copyStatus.textContent = "Command copied.";
    } catch {
      copyStatus.textContent = "Select and copy the command above.";
    }
  });

  const reveal = () => {
    if (location.hash === `#${details.id}`) details.open = true;
  };
  window.addEventListener("hashchange", reveal);
  reveal();

  if (!loopback) return;
  const section = content.querySelector(".mcp-activity");
  const activity = section.querySelector("[data-mcp-clients]");
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  let feed;

  function update(clients) {
    section.hidden = !Array.isArray(clients);
    if (section.hidden) return;
    const seen = new Set();
    const rows = [];
    for (const client of [...clients].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state])) {
      const name = displayName(client.name);
      if (seen.has(name)) continue;
      seen.add(name);
      rows.push(`<li><div><strong>${esc(name)}</strong><span class="sv-kicker">${esc(STATES[client.state])}</span></div>
        <small>Last seen ${esc(clock.format(client.lastSeenAt))}${client.lastTool ? ` · <code>${esc(client.lastTool)}</code>` : ""}</small></li>`);
    }
    const html = rows.length ? `<ul class="mcp-clients">${rows.join("")}</ul>` : '<p class="sv-muted">Waiting for a local client.</p>';
    if (activity.innerHTML !== html) activity.innerHTML = html;
  }

  function syncFeed() {
    if (!details.open) {
      feed?.close();
      feed = null;
    } else if (!feed) {
      feed = new EventSource("/api/live");
      feed.onmessage = ({ data }) => update(JSON.parse(data).mcpClients);
      feed.onerror = () => {
        if (!section.hidden) activity.textContent = "Reconnecting to DeferGraph…";
      };
    }
  }
  details.addEventListener("toggle", syncFeed);
  syncFeed();
}
