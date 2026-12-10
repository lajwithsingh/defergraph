import { mountHologram } from "/hologram.js";
import { mountMcpSetup } from "/mcp-setup.js";

const { hash, search } = window.location;
// Previous app URLs used the home page with a fragment, which the server does not receive.
if (/^#\/?(?:(?:flights|fleet|dispatch|decisions)(?:\/|\?|$)|DG\d+-\d{8}$)/.test(hash)) {
  window.location.replace(`/app${search}${hash}`);
} else {
  mountMcpSetup(document.querySelector("#mcp-setup"));
  mountHologram(document.querySelector("#landing-aircraft"), [
    { id: "TL-0003", system: "B737NG/IDG-1", systemName: "Engine 1 generator", state: "open" },
    { id: "DEF-0001", system: "B737NG/APU", systemName: "Auxiliary power unit", state: "deferred" },
    { id: "DEF-0002", system: "B737NG/FUEL-CTR-R", systemName: "Right center-tank fuel pump", state: "deferred" },
  ], { model: "737-800", interactive: false, showGrid: false });
}
