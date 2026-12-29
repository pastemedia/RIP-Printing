// Scaffold adapter for the Mimaki MDL (Mimaki Device Language) Command SDK.
// Official SDK (free registration required): https://mimaki.com/download/sdk/
//
// IMPORTANT:
// - Mimaki MDL commands control table/head position, print-start triggers, ink levels,
//   and error telemetry alongside RasterLink / Mimaki Driver (not raw printhead firing).
// - This adapter checks live RFC 3805 SNMP Printer-MIB telemetry in identify() when
//   OMEGA_MIMAKI_HOST is configured, and fails closed in begin() until the registered
//   Mimaki MDL SDK module is attached locally.
const fs = require("node:fs");
const path = require("node:path");

function requireAppModule(name) {
  const candidates = [
    path.join(__dirname, "..", name),
    process.env.OMEGA_APP_DIR ? path.join(process.env.OMEGA_APP_DIR, name) : "",
    require.main?.filename
      ? path.join(path.dirname(require.main.filename), name)
      : "",
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return require(c);
  }
  throw Error(`Cannot locate Omega module "${name}" from adapter ${__filename}`);
}

const { querySnmpTelemetry } = requireAppModule("telemetry.cjs");

const SDK_PORTAL_URL = "https://mimaki.com/download/sdk/";

const profile = {
  vendor: "Mimaki",
  board: "MDL-Gateway",
  firmware: "Mimaki-MDL-SDK",
  model: "Mimaki UJF / JFX / CJV / TS330 Series",
  inkSet: "CMYK",
  mode: "Eco-solvent",
  media: "Vinyl",
  dpi: 720,
  passes: 4,
  direction: "Bi",
  screen: false,
  channels: ["C", "M", "Y", "K"],
  maxWidthPx: 60000,
  maxHeightPx: 150000,
};

async function identify() {
  const host = String(process.env.OMEGA_MIMAKI_HOST || "").trim();
  if (host) {
    const telemetry = await querySnmpTelemetry(host, { timeoutMs: 1500 });
    if (telemetry.reachable) {
      return {
        vendor: profile.vendor,
        board: profile.board,
        firmware: profile.firmware,
        model: profile.model,
        inkSet: profile.inkSet,
        snmpModel: telemetry.model,
        state: telemetry.state,
        supplies: telemetry.supplies,
      };
    }
  }
  throw Error(
    `Mimaki MDL SDK not attached. Set OMEGA_MIMAKI_HOST for SNMP status or register for the free MDL Command SDK at ${SDK_PORTAL_URL}`,
  );
}

async function begin() {
  throw Error(
    `Direct Mimaki MDL execution requires the official SDK package. Register (free) at ${SDK_PORTAL_URL}, attach the downloaded MDL command library here, and keep RasterLink / Mimaki Driver configured for imaging.`,
  );
}

module.exports = { profile, identify, begin };
