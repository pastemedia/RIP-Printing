// Internal boundary for an SDK adapter. No controller protocol is implied.
// Run in a utility process. Always preflight ALL panels before opening a job.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { header } = require("./engine.cjs");
const { modes } = require("./layout.js");

if (!process.env.OMEGA_APP_DIR) process.env.OMEGA_APP_DIR = __dirname;

const ALLOWED_VENDORS = [
  "Hoson",
  "BYHX",
  "Senyang",
  "Mimaki",
  "Roland",
  "Mutoh",
  "Epson",
  "HP",
  "Canon",
  "Fujifilm",
  "Meteor",
  "Gutenprint",
  "Generic",
];
const ADAPTER_FILE_RE = /^[A-Za-z0-9._-]+\.adapter\.cjs$/;

async function* readBands(folder, panel, number, profile, signal) {
  const { width, height } = panel;
  const expected = header(width, height, profile.dpi);
  const handles = [];
  const hashes = profile.channels.map(() => createHash("sha256"));
  try {
    for (const name of profile.channels) {
      const file = await fs.open(
        path.join(folder, number + "-" + name + ".tif"),
        "r",
      );
      handles.push(file);
      const meta = await file.stat();
      const buf = Buffer.alloc(expected.length);
      if (
        !meta.isFile() ||
        meta.size !== expected.length + width * height ||
        (await file.read(buf, 0, buf.length, 0)).bytesRead !== buf.length ||
        !buf.equals(expected)
      )
        throw Error("Invalid " + name + " plate on panel " + number);
    }
    const step = Math.max(1, Math.floor(1500000 / width));
    for (let y = 0; y < height; y += step) {
      signal?.throwIfAborted();
      const rows = Math.min(step, height - y);
      const planes = await Promise.all(
        handles.map(async (file, i) => {
          const buf = Buffer.alloc(width * rows);
          const result = await file.read(
            buf,
            0,
            buf.length,
            expected.length + y * width,
          );
          if (result.bytesRead !== buf.length)
            throw Error("Incomplete plate read");
          hashes[i].update(buf);
          return buf;
        }),
      );
      yield { number, width, height, y, rows, planes };
    }
    hashes.forEach((hash, i) => {
      if (hash.digest("hex") !== panel.sha256[profile.channels[i]])
        throw Error("Ink data changed on panel " + number);
    });
  } finally {
    await Promise.all(handles.map((file) => file.close()));
  }
}

// profile is a single supported print mode from a trusted driver, never a user
// supplied executable or an inferred mapping from a controller brand.
async function transfer(folder, adapter, signal) {
  signal?.throwIfAborted();
  const {
    settings: s,
    raster,
    panels,
  } = JSON.parse(await fs.readFile(path.join(folder, "job.json"), "utf8"));
  if (
    !raster?.length ||
    raster.length !== panels?.length ||
    raster.length > 500
  )
    throw Error("Re-RIP this job to generate verified plates");
  const p = structuredClone(adapter.profile);
  if (
    !Object.hasOwn(modes, s.mode) ||
    !ALLOWED_VENDORS.includes(p.vendor) ||
    !["board", "firmware", "model", "inkSet", "media", "direction"].every(
      (key) => typeof p[key] === "string" && p[key].trim(),
    ) ||
    !["mode", "media", "dpi", "passes", "direction", "screen"].every(
      (key) => p[key] === s[key],
    ) ||
    !Number.isInteger(p.dpi) ||
    p.dpi <= 0 ||
    !Number.isInteger(p.passes) ||
    p.passes < 1 ||
    typeof p.screen !== "boolean"
  )
    throw Error("Unsupported machine or print mode");
  const inks = ["C", "M", "Y", "K"];
  if (s.mode.startsWith("UV")) {
    if (s.white) inks.push("White");
    if (s.gloss) inks.push("Varnish");
  }
  if (
    !Array.isArray(p.channels) ||
    p.channels.length !== inks.length ||
    !inks.every((n) => p.channels.includes(n))
  )
    throw Error("Incompatible ink channels");
  for (const [i, r] of raster.entries()) {
    const { width: w, height: h } = r;
    if (
      !Number.isSafeInteger(w) ||
      !Number.isSafeInteger(h) ||
      w < 1 ||
      h < 1 ||
      w > 150000 ||
      w * h > 4e9 ||
      !(w <= p.maxWidthPx && h <= p.maxHeightPx) ||
      w !== Math.round(panels[i].width * (p.dpi / 25.4)) ||
      h !== Math.round(panels[i].height * (p.dpi / 25.4)) ||
      Object.keys(r.sha256).length !== inks.length
    )
      throw Error("Invalid panel dimensions or ink count");
    for await (const band of readBands(folder, r, i + 1, p, signal)) {
      signal?.throwIfAborted();
    }
  }
  signal?.throwIfAborted();
  const actual = await adapter.identify();
  for (const key of ["vendor", "board", "firmware", "model", "inkSet"])
    if (actual[key] !== p[key]) throw Error("Controller mismatch: " + key);
  signal?.throwIfAborted();
  const job = await adapter.begin(structuredClone(p), structuredClone(raster));
  try {
    for (const [i, r] of raster.entries()) {
      for await (const band of readBands(folder, r, i + 1, p, signal)) {
        signal?.throwIfAborted();
        await job.write(band);
      }
    }
    signal?.throwIfAborted();
    return await job.finish();
  } catch (error) {
    try {
      await job.abort();
    } catch (abortError) {
      throw new AggregateError(
        [error, abortError],
        "Check controller before retrying",
      );
    }
    throw error;
  }
}
async function discoverAdapters(adaptersDir) {
  const loaded = [];
  const errors = [];
  let entries;
  try {
    entries = await fs.readdir(adaptersDir, { withFileTypes: true });
  } catch (e) {
    if (e.code === "ENOENT") return { loaded, errors };
    throw e;
  }
  const resolvedRoot = path.resolve(adaptersDir);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".adapter.cjs")) continue;
    const full = path.resolve(resolvedRoot, entry.name);
    if (!full.startsWith(resolvedRoot + path.sep)) continue;
    try {
      const mod = require(full);
      const adapter = mod && typeof mod === "object" ? mod : null;
      if (
        !adapter ||
        !adapter.profile ||
        typeof adapter.profile !== "object" ||
        typeof adapter.identify !== "function" ||
        typeof adapter.begin !== "function"
      ) {
        throw Error("Adapter must export { profile, identify(), begin() }");
      }
      const p = adapter.profile;
      if (
        !ALLOWED_VENDORS.includes(p.vendor) ||
        !["board", "firmware", "model", "inkSet", "media", "direction"].every(
          (k) => typeof p[k] === "string" && p[k].trim(),
        ) ||
        !Number.isInteger(p.dpi) ||
        p.dpi <= 0 ||
        !Number.isInteger(p.passes) ||
        p.passes < 1
      ) {
        throw Error("Adapter profile is missing required verified fields");
      }
      loaded.push({
        file: entry.name,
        path: full,
        profile: structuredClone(p),
      });
    } catch (e) {
      errors.push({ file: entry.name, error: e.message });
    }
  }
  return { loaded, errors };
}

async function installExampleAdapter(exampleFile, examplesDir, adaptersDir) {
  if (typeof exampleFile !== "string" || !ADAPTER_FILE_RE.test(exampleFile)) {
    throw Error("Invalid adapter filename");
  }
  const srcRoot = path.resolve(examplesDir);
  const srcPath = path.resolve(srcRoot, exampleFile);
  if (!srcPath.startsWith(srcRoot + path.sep)) {
    throw Error("Adapter source path escapes examples directory");
  }
  const stat = await fs.lstat(srcPath);
  if (!stat.isFile()) {
    throw Error("Example adapter file not found");
  }
  const dstRoot = path.resolve(adaptersDir);
  await fs.mkdir(dstRoot, { recursive: true });
  const dstPath = path.resolve(dstRoot, exampleFile);
  if (!dstPath.startsWith(dstRoot + path.sep)) {
    throw Error("Adapter destination path escapes adapters directory");
  }
  await fs.copyFile(srcPath, dstPath);
  return { file: exampleFile, path: dstPath };
}

module.exports = {
  ALLOWED_VENDORS,
  transfer,
  readBands,
  discoverAdapters,
  installExampleAdapter,
};
