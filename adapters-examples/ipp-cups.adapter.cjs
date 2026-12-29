// Working IPP / CUPS-Gutenprint controller adapter for Omega RIP & Print Pro.
// Streams verified CMYK + optional Spot bands from controller.cjs into a classic
// interleaved TIFF and submits it over standard RFC 8010/8011 IPP (image/tiff).
//
// Configure target URL via either:
//   - process.env.OMEGA_IPP_URL (e.g. "ipp://127.0.0.1:631/printers/Epson_7900")
//   - sibling file "ipp-cups.config.json": { "ippUrl": "ipp://...", "profile": { ... } }
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const {
  validateIppUrl,
  getPrinterAttributes,
  printJobIpp,
} = requireAppModule("ipp.cjs");
const { tiff } = requireAppModule("output.cjs");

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

const DEFAULT_PROFILE = {
  vendor: "Gutenprint",
  board: "IPP-CUPS",
  firmware: "RFC-8011",
  model: "CUPS / Gutenprint Wide-Format Queue",
  inkSet: "CMYK",
  mode: "Sublimation",
  media: "Dye-sublimation transfer paper",
  dpi: 720,
  passes: 4,
  direction: "Bi",
  screen: false,
  channels: ["C", "M", "Y", "K"],
  maxWidthPx: 40000,
  maxHeightPx: 150000,
};

function loadConfig() {
  const cfgPath = path.join(__dirname, "ipp-cups.config.json");
  try {
    return JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch {
    return {};
  }
}

function createIppAdapter({ ippUrl = "", profile = {} } = {}) {
  const mergedProfile = { ...DEFAULT_PROFILE, ...profile };
  const resolveUrl = () => {
    const raw =
      String(ippUrl || "").trim() ||
      String(process.env.OMEGA_IPP_URL || "").trim() ||
      String(loadConfig().ippUrl || "").trim();
    if (!raw) {
      throw Error(
        "Set OMEGA_IPP_URL or create ipp-cups.config.json with { \"ippUrl\": \"ipp://host:631/printers/queue\" }",
      );
    }
    return validateIppUrl(raw).ippUrl;
  };

  return {
    profile: mergedProfile,
    async identify() {
      const targetUrl = resolveUrl();
      const attrs = await getPrinterAttributes(targetUrl, { timeoutMs: 4000 });
      if (!attrs.ok) {
        throw Error(`IPP target returned ${attrs.statusName}`);
      }
      return {
        vendor: mergedProfile.vendor,
        board: mergedProfile.board,
        firmware: mergedProfile.firmware,
        model: mergedProfile.model,
        inkSet: mergedProfile.inkSet,
        detectedPrinter: attrs.makeAndModel || attrs.name || targetUrl,
        state: attrs.state,
      };
    },
    async begin(prof, raster) {
      const targetUrl = resolveUrl();
      const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "omega-ipp-"));
      const panels = [];
      let current = null;
      const cleanup = async () => {
        if (current?.fd) {
          await current.fd.close().catch(() => {});
          current = null;
        }
        await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      };

      const spotEntries = prof.channels
        .filter((ch) => ch !== "C" && ch !== "M" && ch !== "Y" && ch !== "K")
        .map((name) => ({ baseName: name, exportName: name }));

      return {
        async write(band) {
          const idx = band.number - 1;
          if (!current || current.number !== band.number) {
            if (current?.fd) {
              await current.fd.sync();
              await current.fd.close();
              panels.push(current.file);
            }
            const file = path.join(
              tempDir,
              `panel-${String(band.number).padStart(3, "0")}-${randomUUID()}.tif`,
            );
            const fd = await fsp.open(file, "wx");
            const meta = raster[idx] || band;
            await fd.writeFile(
              tiff(meta.width, meta.height, prof.dpi, spotEntries, null),
            );
            current = { number: band.number, file, fd };
          }

          const n = band.planes.length;
          const pixels = band.width * band.rows;
          const interleaved = Buffer.alloc(pixels * n);
          for (let j = 0; j < n; j++) {
            const plane = band.planes[j];
            for (let k = 0, pos = j; k < pixels; k++, pos += n) {
              interleaved[pos] = j < 4 ? plane[k] : 255 - plane[k];
            }
          }
          await current.fd.writeFile(interleaved);
        },
        async finish() {
          try {
            if (current?.fd) {
              await current.fd.sync();
              await current.fd.close();
              panels.push(current.file);
              current = null;
            }
            const jobIds = [];
            for (const file of panels) {
              const fh = await fsp.open(file, "r");
              try {
                const st = await fh.stat();
                const res = await printJobIpp(targetUrl, fh, st.size, {
                  jobName: path.basename(file),
                  documentFormat: "image/tiff",
                });
                jobIds.push(res.jobId ?? "ok");
              } finally {
                await fh.close();
              }
            }
            return `IPP accepted ${panels.length} panel(s) (job #${jobIds.join(", #")})`;
          } finally {
            await cleanup();
          }
        },
        async abort() {
          await cleanup();
        },
      };
    },
  };
}

const cfg = loadConfig();
const defaultInstance = createIppAdapter({
  ippUrl: cfg.ippUrl || "",
  profile: cfg.profile || {},
});

module.exports = {
  ...defaultInstance,
  createIppAdapter,
};
