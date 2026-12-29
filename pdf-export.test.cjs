const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const sharp = require("sharp");
const { rip } = require("./engine.cjs");
const { exportPdf, encodePdfName } = require("./pdf-export.cjs");

const base = {
  mode: "UV DTF",
  size: 25.4,
  width: 25.4,
  bed: 25.4,
  left: 0,
  top: 0,
  gap: 0,
  copies: 2,
  overlap: 0,
  dpi: 72,
  limit: 300,
  gamma: 1,
  crop: 0,
  passes: 4,
  page: 1,
  white: true,
  gloss: true,
  screen: false,
};

test("exportPdf generates valid multi-panel CMYK+Spot PDF parsed by pdfjs-dist", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omega-pdf-"));
  const out = path.join(dir, "out");
  fs.mkdirSync(out);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const art = path.join(dir, "art.png");
  await sharp({
    create: { width: 8, height: 8, channels: 4, background: { r: 220, g: 40, b: 60, alpha: 1 } },
  })
    .png()
    .toFile(art);

  await rip(art, base, dir);
  const files = await exportPdf(dir, out, base, {
    spotNames: { White: "RDG_WHITE", Varnish: "RDG_GLOSS" },
  });
  assert.equal(files.length, 1);
  assert.match(files[0], /\.pdf$/);

  const bytes = fs.readFileSync(path.join(out, files[0]));
  const text = bytes.toString("latin1");
  assert.ok(text.includes("/Separation /RDG_WHITE /DeviceCMYK"));
  assert.ok(text.includes("/Separation /RDG_GLOSS /DeviceCMYK"));
  assert.ok(text.includes("/OP true /op true /OPM 1"));
  assert.ok(text.includes("/MediaBox [0 0 72 72]"));

  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  assert.equal(doc.numPages, 2);
  const page1 = await doc.getPage(1);
  const vp = page1.getViewport({ scale: 1 });
  assert.equal(Math.round(vp.width), 72);
  assert.equal(Math.round(vp.height), 72);
});

test("exportPdf rejects tampered plates, binary screening, and cleans up partial file", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omega-pdf-bad-"));
  const out = path.join(dir, "out");
  fs.mkdirSync(out);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const art = path.join(dir, "art.png");
  await sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
  })
    .png()
    .toFile(art);

  await rip(art, base, dir);
  const whitePlate = path.join(dir, "2-White.tif");
  const buf = fs.readFileSync(whitePlate);
  buf[160] ^= 1;
  fs.writeFileSync(whitePlate, buf);
  await assert.rejects(exportPdf(dir, out, base), /changed/);
  assert.deepEqual(fs.readdirSync(out), []);

  const screenedDir = path.join(dir, "scr");
  fs.mkdirSync(screenedDir);
  const scrSettings = { ...base, halftone: "floyd" };
  await rip(art, scrSettings, screenedDir);
  await assert.rejects(exportPdf(screenedDir, out, scrSettings), /screening/);
});

test("encodePdfName escapes PDF delimiters", () => {
  assert.equal(encodePdfName("RDG_WHITE"), "RDG_WHITE");
  assert.equal(encodePdfName("Spot #1 (A/B)"), "Spot#20#231#20#28A#2FB#29");
});
