const { test } = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  sharp = require("sharp");
const { layout, modes } = require("./layout.js"),
  { rip, inspect } = require("./engine.cjs");
const s = {
  mode: "UV DTF",
  size: 25.4,
  width: 25.4,
  bed: 0,
  left: 0,
  top: 0,
  gap: 0,
  copies: 1,
  overlap: 2,
  dpi: 72,
  limit: 300,
  gamma: 1,
  crop: 0,
  passes: 4,
  page: 1,
  white: true,
  gloss: true,
};
function dir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "press-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
test("roll overlap, UV sheets, invalid layout", () => {
  const p = layout({ ...s, size: 60 }, 0.5);
  assert.equal(p.length, 3);
  assert.equal(p[1].items[0].x, -23.4);
  assert.equal(
    layout({ ...s, mode: "UV", width: 52, copies: 5, bed: 26 }, 1).length,
    3,
  );
  for (const changes of [
    { left: 26 },
    { copies: 0 },
    { size: 80, overlap: 26 },
    { crop: 50 },
    { dpi: 0 },
  ])
    assert.throws(() => layout({ ...s, ...changes }, 1));
});
test("all workflows, alpha masks, mirror and screen", async (t) => {
  const file = path.join(dir(t), "in.png");
  await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 0, 0]), {
    raw: { width: 2, height: 1, channels: 4 },
  })
    .png()
    .toFile(file);
  assert.equal((await inspect(file)).aspect, 0.5);
  for (const mode in modes) {
    const d = dir(t),
      uv = mode.startsWith("UV");
    const report = await rip(
      file,
      { ...s, mode, bed: mode === "UV" ? 12.7 : 0, mirror: true, screen: true },
      d,
    );
    assert.equal(Object.keys(report).length, uv ? 6 : 4);
    const plate = path.join(d, "1-M.tif");
    const meta = await sharp(plate).metadata();
    assert.deepEqual([meta.width, meta.height, meta.density], [72, 36, 72]);
    const raw = fs.readFileSync(plate).subarray(160);
    assert.deepEqual([...new Set(raw)].sort(), [0, 255]);
    assert.equal(raw[1], 0);
    assert.ok(raw.subarray(55, 72).includes(255));
    if (uv) {
      const white = fs.readFileSync(path.join(d, "1-White.tif")).subarray(160);
      assert.equal(white[0], 0);
      assert.equal(white[71], 255);
    }
  }
});
test("PDF with transparent margin and band boundaries", async (t) => {
  const d = dir(t),
    file = path.join(d, "test.pdf");
  const parts = ["%PDF-1.4\n"],
    offset = [];
  const stream = "1 0 0 rg 36 0 36 72 re f\n";
  for (const obj of [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /MediaBox [0 0 72 72] /Parent 2 0 R /Resources << >> /Contents 4 0 R >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream",
  ]) {
    offset.push(parts.join("").length);
    parts.push(offset.length + " 0 obj\n" + obj + "\nendobj\n");
  }
  const start = parts.join("").length;
  fs.writeFileSync(
    file,
    parts.join("") +
      "xref\n0 5\n0000000000 65535 f \n" +
      offset.map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("") +
      "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n" +
      start +
      "\n%%EOF",
  );
  assert.equal((await inspect(file)).pages, 1);
  await rip(file, { ...s, width: 50.8, size: 50.8, dpi: 1200 }, d);
  const mask = fs.readFileSync(path.join(d, "1-White.tif")).subarray(160);
  for (const y of [1, 624, 625, 1500, 2398]) {
    assert.equal(mask[y * 2400 + 100], 0);
    assert.equal(mask[y * 2400 + 2100], 255);
  }
});
test("JPEG and TIFF import, invalid ICC fails closed", async (t) => {
  const d = dir(t);
  for (const ext of ["jpg", "tif"]) {
    const file = path.join(d, "in." + ext);
    await sharp({
      create: { width: 100, height: 50, channels: 3, background: "red" },
    }).toFile(file);
    assert.equal((await inspect(file)).aspect, 0.5);
    await assert.rejects(rip(file, { ...s, profile: file }, d), /CMYK ICC/);
  }
});
test("Windows RGB spool header, top-down BGRX, transparent padding and spot exclusion", async (t) => {
  const d = dir(t),
    file = path.join(d, "red.png");
  await sharp({
    create: { width: 8, height: 8, channels: 3, background: "red" },
  })
    .png()
    .toFile(file);
  await rip(file, { ...s, mode: "Flex", driver: true, width: 50.8 }, d);
  const data = fs.readFileSync(path.join(d, "driver.rgb"));
  assert.deepEqual(
    [0, 4, 8, 12, 16].map((i) => data.readUInt32LE(i)),
    [0x31474d4f, 72, 144, 1, 72],
  );
  assert.equal(data.length, 20 + 144 * 72 * 4);
  assert.deepEqual([...data.subarray(20, 24)], [0, 0, 255, 255]);
  assert.deepEqual([...data.subarray(-4)], [255, 255, 255, 255]);
  const spot = dir(t);
  await rip(file, { ...s, driver: true }, spot);
  assert.ok(!fs.existsSync(path.join(spot, "driver.rgb")));
});

test("controller boundary streams ordered planes for every workflow and fails closed", async (t) => {
  const { transfer } = require("./controller.cjs");
  const folder = dir(t),
    file = path.join(folder, "test.png");
  await sharp({
    create: { width: 10, height: 10, channels: 3, background: "red" },
  })
    .png()
    .toFile(file);
  for (const mode of Object.keys(modes)) {
    const d = dir(t);
    const settings = {
      ...s,
      mode,
      bed: mode === "UV" ? 25.4 : 0,
      media: "Test media",
      screen: false,
      direction: "Bidirectional",
    };
    await rip(file, settings, d);
    const channels = ["K", "Y", "M", "C"];
    if (mode.startsWith("UV")) channels.unshift("White", "Varnish");
    const profile = {
      ...settings,
      board: "fixture",
      model: "fixture",
      inkSet: "test",
      firmware: "test",
      channels,
      maxWidthPx: 72,
      maxHeightPx: 72,
    };
    let opened = 0,
      aborted = 0;
    const adapter = {
      profile,
      identify: async () => profile,
      begin: async () => {
        opened++;
        return {
          write: async ({ planes, number }) => {
            assert.equal(number, 1);
            channels.forEach((name, i) =>
              assert.deepEqual(
                planes[i],
                fs
                  .readFileSync(path.join(d, "1-" + name + ".tif"))
                  .subarray(160),
              ),
            );
          },
          finish: async () => "fixture",
          abort: async () => aborted++,
        };
      },
    };
    for (const vendor of ["Hoson", "BYHX", "Senyang"]) {
      profile.vendor = vendor;
      assert.equal(await transfer(d, adapter), "fixture");
    }
    await assert.rejects(
      transfer(d, {
        ...adapter,
        identify: async () => ({ ...profile, firmware: "other" }),
      }),
      /mismatch/,
    );
    await assert.rejects(
      transfer(d, { ...adapter, profile: { ...profile, passes: 8 } }),
      /Unsupported/,
    );
    await assert.rejects(
      transfer(d, {
        ...adapter,
        profile: { ...profile, channels: ["C", "C", "K", "M"] },
      }),
      /channels/,
    );
    assert.equal(opened, 3);
    const stop = new AbortController();
    await assert.rejects(
      transfer(
        d,
        {
          ...adapter,
          begin: async () => ({
            write: () => stop.abort(),
            abort: () => aborted++,
          }),
        },
        stop.signal,
      ),
      { name: "AbortError" },
    );
    assert.equal(aborted, 1);
    const plate = path.join(d, "1-Y.tif"),
      data = fs.readFileSync(plate);
    data[160] ^= 1;
    fs.writeFileSync(plate, data);
    await assert.rejects(transfer(d, adapter), /changed/);
    fs.unlinkSync(plate);
    await assert.rejects(transfer(d, adapter), /ENOENT/);
    assert.equal(opened, 3);
  }
});

test("a damaged last panel prevents opening the first panel", async (t) => {
  const { transfer } = require("./controller.cjs");
  const folder = dir(t),
    file = path.join(folder, "art.png");
  await sharp({
    create: { width: 10, height: 10, channels: 3, background: "blue" },
  })
    .png()
    .toFile(file);
  const settings = {
    ...s,
    mode: "UV",
    bed: 25.4,
    copies: 2,
    media: "Test",
    direction: "Bidirectional",
    screen: false,
  };
  await rip(file, settings, folder);
  fs.truncateSync(path.join(folder, "2-Varnish.tif"), 161);
  let contacted = false;
  const profile = {
    ...settings,
    vendor: "Hoson",
    model: "fixture",
    board: "fixture",
    inkSet: "test",
    firmware: "test",
    channels: ["White", "C", "M", "Y", "K", "Varnish"],
    maxWidthPx: 72,
    maxHeightPx: 72,
  };
  await assert.rejects(
    transfer(folder, {
      profile,
      identify: () => {
        contacted = true;
      },
    }),
    /Invalid Varnish plate on panel 2/,
  );
  assert.equal(contacted, false);
});

test("Floyd-Steinberg FM screening, Bayer-8, preserveBlack and per-channel limits", async (t) => {
  const d = dir(t),
    file = path.join(d, "grad.png");
  const w = 64,
    h = 40;
  const raw = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      raw[i] = 0;
      raw[i + 1] = 0;
      raw[i + 2] = 0;
      raw[i + 3] = 255;
    }
  }
  await sharp(raw, { raw: { width: w, height: h, channels: 4 } })
    .png()
    .toFile(file);

  const pbDir = dir(t);
  await rip(
    file,
    {
      ...s,
      mode: "Flex",
      bed: 0,
      preserveBlack: true,
      channelLimits: { C: 80, M: 80, Y: 80, K: 90 },
    },
    pbDir,
  );
  for (const ch of ["C", "M", "Y"]) {
    const buf = fs.readFileSync(path.join(pbDir, "1-" + ch + ".tif")).subarray(160);
    assert.ok(buf.every((v) => v === 0), ch + " should be 0 when preserveBlack is true");
  }
  const kBuf = fs.readFileSync(path.join(pbDir, "1-K.tif")).subarray(160);
  assert.ok(kBuf.every((v) => v === Math.round(255 * 0.9)));

  const fmDir = dir(t);
  const gray = Buffer.alloc(64 * 64 * 4);
  for (let i = 0; i < gray.length; i += 4) {
    gray[i] = 128;
    gray[i + 1] = 128;
    gray[i + 2] = 128;
    gray[i + 3] = 255;
  }
  const grayFile = path.join(d, "gray.png");
  await sharp(gray, { raw: { width: 64, height: 64, channels: 4 } })
    .png()
    .toFile(grayFile);
  await rip(
    grayFile,
    { ...s, mode: "Flex", bed: 0, halftone: "floyd", colorBar: true },
    fmDir,
  );
  const fmK = fs.readFileSync(path.join(fmDir, "1-K.tif")).subarray(160);
  assert.deepEqual([...new Set(fmK)].sort(), [0, 255]);

  const b8Dir = dir(t);
  await rip(grayFile, { ...s, mode: "Flex", bed: 0, halftone: "bayer8" }, b8Dir);
  const b8K = fs.readFileSync(path.join(b8Dir, "1-K.tif")).subarray(160);
  assert.deepEqual([...new Set(b8K)].sort(), [0, 255]);
});

test("UV non-white auto-knockout and morphological white choke", async (t) => {
  const d = dir(t),
    file = path.join(d, "box.png");
  const w = 20,
    h = 20;
  const raw = Buffer.alloc(w * h * 4, 255);
  for (let y = 5; y < 15; y++) {
    for (let x = 5; x < 15; x++) {
      const i = (y * w + x) * 4;
      raw[i] = 220;
      raw[i + 1] = 20;
      raw[i + 2] = 20;
      raw[i + 3] = 255;
    }
  }
  await sharp(raw, { raw: { width: w, height: h, channels: 4 } })
    .png()
    .toFile(file);

  const dpi = 72;
  const mm = (20 * 25.4) / dpi;
  const noChoke = dir(t);
  await rip(
    file,
    {
      ...s,
      mode: "UV DTF",
      dpi,
      size: mm,
      width: mm,
      bed: mm,
      whiteMode: "nonwhite",
      whiteChoke: 0,
    },
    noChoke,
  );
  const w0 = fs.readFileSync(path.join(noChoke, "1-White.tif")).subarray(160);
  assert.equal(w0[0], 0, "Opaque white background should knock out");
  assert.equal(w0[10 * 20 + 10], 255, "Colored center should receive white");

  const choked = dir(t);
  await rip(
    file,
    {
      ...s,
      mode: "UV DTF",
      dpi,
      size: mm,
      width: mm,
      bed: mm,
      whiteMode: "nonwhite",
      whiteChoke: 2,
    },
    choked,
  );
  const wc = fs.readFileSync(path.join(choked, "1-White.tif")).subarray(160);
  assert.equal(wc.length, w * h);
  assert.equal(wc[5 * 20 + 5], 0, "Outer edge should be eroded by 2px choke");
  assert.equal(wc[6 * 20 + 6], 0, "Second pixel inward should be eroded by 2px choke");
  assert.equal(wc[10 * 20 + 10], 255, "Deep interior should remain solid white");
});

test("nestLayout and ripNest pack multiple artworks with verified plates", async (t) => {
  const { nestLayout } = require("./layout.js");
  const { ripNest } = require("./engine.cjs");
  const d = dir(t);
  const f1 = path.join(d, "a.png");
  const f2 = path.join(d, "b.png");
  await sharp({
    create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
  }).png().toFile(f1);
  await sharp({
    create: { width: 20, height: 10, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } },
  }).png().toFile(f2);

  const settings = { ...s, mode: "UV DTF", width: 100, bed: 0, gap: 2, dpi: 72 };
  const nested = nestLayout(settings, [
    { file: f1, name: "Square", aspect: 1, size: 30, copies: 2, allowRotate: true },
    { file: f2, name: "Rect", aspect: 0.5, size: 40, copies: 2, allowRotate: true },
  ]);
  assert.equal(nested.pages.length, 1);
  assert.equal(nested.pages[0].items.length, 4);
  assert.ok(nested.utilization > 0.3 && nested.utilization <= 1);

  const outDir = dir(t);
  const cov = await ripNest(
    [
      { file: f1, name: "Square", size: 30, copies: 2, allowRotate: true },
      { file: f2, name: "Rect", size: 40, copies: 2, allowRotate: true },
    ],
    settings,
    outDir,
  );
  assert.ok(cov.White > 0);
  const report = JSON.parse(fs.readFileSync(path.join(outDir, "job.json"), "utf8"));
  assert.equal(report.nested, true);
  assert.equal(report.raster.length, 1);
});

test("inspect returns native physical dimensions and alpha diagnostics", async (t) => {
  const d = dir(t);
  const file = path.join(d, "dpi.png");
  await sharp({
    create: { width: 300, height: 150, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } },
  })
    .withMetadata({ density: 300 })
    .png()
    .toFile(file);
  const info = await inspect(file);
  assert.equal(info.pixelWidth, 300);
  assert.equal(info.pixelHeight, 150);
  assert.equal(info.sourceDpi, 300);
  assert.equal(info.physicalWidthMm, 25.4);
  assert.equal(info.physicalHeightMm, 12.7);
  assert.equal(info.hasAlpha, true);
});
