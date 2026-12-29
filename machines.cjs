const builtinMachines = require("./machines.json");
const { modes } = require("./layout.js");
const { validateIppUrl } = require("./ipp.cjs");

const ALLOWED_TRANSPORTS = new Set([
  "hotfolder-tiff",
  "hotfolder-pdf",
  "tcp-9100",
  "lpr",
  "ipp",
  "windows-raw",
]);
const ALLOWED_DPIS = new Set([72, 150, 300, 360, 600, 720, 1200]);
const ALLOWED_POLARITIES = new Set(["whiteIsZero", "blackIsZero"]);
const SPOT_NAME_RE = /^[A-Za-z0-9._-]{1,32}$/;
const HOST_RE = /^[A-Za-z0-9._-]{1,253}$/;
const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

function validateMachine(m) {
  if (!m || typeof m !== "object") throw Error("Invalid machine profile");
  if (typeof m.id !== "string" || !ID_RE.test(m.id))
    throw Error("Invalid machine ID");
  if (typeof m.name !== "string" || !m.name.trim() || m.name.length > 120)
    throw Error("Machine name is required");
  if (!Object.hasOwn(modes, m.mode))
    throw Error("Unknown machine workflow mode");
  if (!Number.isFinite(m.width) || m.width < 10 || m.width > 50000)
    throw Error("Machine width must be between 10 and 50000 mm");
  const bed = m.bed ?? 0;
  if (!Number.isFinite(bed) || bed < 0 || bed > 50000)
    throw Error("Machine bed length must be between 0 and 50000 mm");
  if (m.mode === "UV" && bed <= 0)
    throw Error("UV flatbed machines require a positive bed length");
  const defaultDpi = m.defaultDpi ?? 300;
  if (!ALLOWED_DPIS.has(defaultDpi))
    throw Error("Unsupported default DPI");
  const dpis =
    Array.isArray(m.dpis) && m.dpis.length
      ? m.dpis.filter((d) => ALLOWED_DPIS.has(d))
      : [...ALLOWED_DPIS];
  if (!dpis.includes(defaultDpi)) dpis.push(defaultDpi);
  dpis.sort((a, b) => a - b);

  const passes = m.passes ?? 4;
  if (!Number.isInteger(passes) || passes < 1 || passes > 32)
    throw Error("Passes must be an integer between 1 and 32");

  const spotPolarity = m.spotPolarity || "whiteIsZero";
  if (!ALLOWED_POLARITIES.has(spotPolarity))
    throw Error("Invalid spot polarity");

  const spotNames = {
    White:
      typeof m.spotNames?.White === "string" && m.spotNames.White.trim()
        ? m.spotNames.White.trim()
        : "White",
    Varnish:
      typeof m.spotNames?.Varnish === "string" && m.spotNames.Varnish.trim()
        ? m.spotNames.Varnish.trim()
        : "Varnish",
  };
  if (
    !SPOT_NAME_RE.test(spotNames.White) ||
    !SPOT_NAME_RE.test(spotNames.Varnish)
  )
    throw Error(
      "Spot names may contain only letters, numbers, dot, underscore, and hyphen (max 32 chars)",
    );

  const transports = Array.isArray(m.transports)
    ? m.transports.filter((t) => ALLOWED_TRANSPORTS.has(t))
    : ["hotfolder-tiff", "hotfolder-pdf"];
  if (!transports.length) throw Error("Select at least one valid transport");

  const host = m.host ? String(m.host).trim() : "";
  if (host && !HOST_RE.test(host)) throw Error("Invalid host or IP address");

  const port =
    m.port === undefined || m.port === null || m.port === ""
      ? 9100
      : Number(m.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Port must be between 1 and 65535");

  const lprQueue = m.lprQueue ? String(m.lprQueue).trim() : "";
  if (lprQueue && !/^[A-Za-z0-9._-]{1,64}$/.test(lprQueue))
    throw Error("Invalid LPR queue name");

  const driverUrl =
    m.driverUrl === undefined || m.driverUrl === null
      ? ""
      : String(m.driverUrl).trim();
  if (
    driverUrl &&
    (!driverUrl.startsWith("https://") || driverUrl.length > 300)
  )
    throw Error("Driver URL must start with https:// (max 300 chars)");

  const allowedStatuses = new Set([
    "verified-rip-bridge",
    "vendor-supplied",
    "custom",
  ]);
  const verificationStatus = m.verificationStatus
    ? String(m.verificationStatus)
    : m.custom
      ? "custom"
      : "vendor-supplied";
  if (!allowedStatuses.has(verificationStatus))
    throw Error("Invalid verification status");

  const white = Boolean(m.white) && m.mode.startsWith("UV");
  const gloss = Boolean(m.gloss) && m.mode.startsWith("UV");
  const mirror = Boolean(m.mirror);

  const defaultOrder = ["C", "M", "Y", "K"];
  if (white) defaultOrder.push("White");
  if (gloss) defaultOrder.push("Varnish");

  const customOrder =
    Array.isArray(m.defaultOrder) &&
    m.defaultOrder.length === defaultOrder.length &&
    defaultOrder.every((ch) => m.defaultOrder.includes(ch))
      ? [...m.defaultOrder]
      : defaultOrder;

  const windowsQueue =
    m.windowsQueue === undefined || m.windowsQueue === null
      ? ""
      : String(m.windowsQueue).trim().slice(0, 120);

  const detectedTransport =
    m.detectedTransport === undefined || m.detectedTransport === null
      ? ""
      : String(m.detectedTransport).trim().toLowerCase();
  if (
    detectedTransport &&
    !new Set(["usb", "lan", "queue"]).has(detectedTransport)
  )
    throw Error("Invalid detected transport");

  const usbId =
    m.usbId === undefined || m.usbId === null
      ? ""
      : String(m.usbId).trim().toLowerCase();
  if (usbId && !/^[0-9a-f]{4}:[0-9a-f]{4}$/.test(usbId))
    throw Error("USB ID must be in VID:PID hex format (e.g. 0b08:0042)");

  const templateId =
    m.templateId === undefined || m.templateId === null
      ? ""
      : String(m.templateId).trim();
  if (templateId && !ID_RE.test(templateId))
    throw Error("Invalid template ID");

  const rawIppUrl =
    m.ippUrl === undefined || m.ippUrl === null ? "" : String(m.ippUrl).trim();
  const ippUrl = rawIppUrl ? validateIppUrl(rawIppUrl).ippUrl : "";

  const sdkUrl =
    m.sdkUrl === undefined || m.sdkUrl === null ? "" : String(m.sdkUrl).trim();
  if (sdkUrl && (!sdkUrl.startsWith("https://") || sdkUrl.length > 300))
    throw Error("SDK URL must start with https:// (max 300 chars)");

  return {
    id: m.id,
    name: m.name.trim(),
    brand: String(m.brand || "Custom").trim().slice(0, 60),
    controller: String(m.controller || "Generic").trim().slice(0, 40),
    mode: m.mode,
    width: Number(m.width),
    bed: Number(bed),
    media: String(m.media || modes[m.mode][2]).trim().slice(0, 80),
    dpis,
    defaultDpi,
    inkConfig:
      typeof m.inkConfig === "string" && m.inkConfig.trim()
        ? m.inkConfig.trim().slice(0, 40)
        : "CMYK" + (white ? "+W" : "") + (gloss ? "+V" : ""),
    white,
    gloss,
    mirror,
    passes,
    defaultOrder: customOrder,
    spotNames,
    spotPolarity,
    transports,
    ripSoftware: String(m.ripSoftware || "Any TIFF / PDF-capable RIP")
      .trim()
      .slice(0, 120),
    notes: String(m.notes || "").trim().slice(0, 300),
    driverUrl,
    sdkUrl,
    verificationStatus,
    host,
    port,
    lprQueue,
    ippUrl,
    hotFolder: typeof m.hotFolder === "string" ? m.hotFolder.trim().slice(0, 400) : "",
    windowsQueue,
    detectedTransport,
    usbId,
    templateId,
    custom: Boolean(m.custom),
  };
}

const BUILTIN_DRIVER_URLS = new Set(
  builtinMachines
    .map((m) => m.driverUrl)
    .filter((u) => typeof u === "string" && u.startsWith("https://")),
);

const CURATED_SDK_URLS = [
  "https://mimaki.com/download/sdk/",
  "https://gimp-print.sourceforge.io/",
  "https://en.hosonsoft.com/service/",
  "https://en.byhx-china.com/down/class/",
  "https://www.meteorinkjet.com/products-services/software/scanengine-sdk/",
];

const BUILTIN_SDK_URLS = new Set([
  ...CURATED_SDK_URLS,
  ...builtinMachines
    .map((m) => m.sdkUrl)
    .filter((u) => typeof u === "string" && u.startsWith("https://")),
]);

function listMachines(customMachines = [], mode = null) {
  const byId = new Map();
  for (const m of builtinMachines) byId.set(m.id, m);
  for (const raw of customMachines || []) {
    try {
      const valid = validateMachine({ ...raw, custom: true });
      byId.set(valid.id, valid);
    } catch {
      // Ignore corrupted custom entries during listing so built-ins remain usable.
    }
  }
  const all = [...byId.values()];
  return mode ? all.filter((m) => m.mode === mode) : all;
}

function getMachine(id, customMachines = []) {
  return listMachines(customMachines).find((m) => m.id === id) || null;
}

module.exports = {
  builtinMachines,
  validateMachine,
  listMachines,
  getMachine,
  ALLOWED_TRANSPORTS,
  BUILTIN_DRIVER_URLS,
  BUILTIN_SDK_URLS,
};
