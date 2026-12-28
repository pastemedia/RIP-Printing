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
