const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { createHash } = require("node:crypto");
const { encode, shape, packRow } = require("./raster.cjs");
const { rip } = require("./engine.cjs");
const sharp = require("sharp");
const { modes } = require("./layout.js");
test("reference file dimensions, drop order and row padding", () => {
  const { header, stride, bytes } = shape(7370, 18073, 720, 1440, 6, 8);
  assert.equal(stride, 1848);
  assert.equal(bytes, 200393472);
  assert.equal(
    header.toString("hex"),
    "55550000d0020000a00500003807000099460000ca1c0000000000000600000002000000080000000000000000000000",
  );
  const packed = Buffer.alloc(8);
  packRow(packed, 0, Buffer.from([0, 85, 170, 255, 170]), 0, 5, 0, 0);
  assert.deepEqual([...packed], [27, 128, 0, 0, 0, 0, 0, 0]);
});
test("native four and six plane files from fresh artwork for every workflow", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "raster-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "red.png");
  await sharp({
    create: { width: 16, height: 16, channels: 3, background: "red" },
  })
    .png()
    .toFile(file);
  for (const mode of Object.keys(modes)) {
    const s = {
      mode,
      size: 25.4,
      width: 25.4,
      left: 0,
      top: 0,
      bed: 25.4,
      copies: 2,
      gap: 0,
      overlap: 0,
      gamma: 1,
      crop: 0,
      limit: 300,
      passes: 4,
      dpi: 72,
      page: 1,
      screen: false,
      white: true,
      gloss: true,
    };
    const folder = path.join(root, mode);
    fs.mkdirSync(folder);
    const coverage = await rip(file, s, folder);
    const order = Object.keys(coverage).reverse();
    const options = { order, vertical: 2 };
    const dir = path.join(folder, await encode(folder, s, options));
    const manifest = JSON.parse(
      fs.readFileSync(path.join(dir, "manifest.json")),
    );
    assert.equal(manifest.files.length, 2);
    assert.deepEqual(manifest.order, order);
    for (const entry of manifest.files) {
      const b = fs.readFileSync(path.join(dir, entry.name));
      assert.equal(createHash("sha256").update(b).digest("hex"), entry.sha256);
      assert.equal(b.readUInt32LE(8), 144);
      assert.equal(b.readUInt32LE(16), 144);
      assert.equal(b.readUInt32LE(28), order.length);
      assert.equal(b.length, 48 + 24 * 144 * order.length);
      for (const [channel, ink] of order.entries()) {
        const plane = fs.readFileSync(path.join(folder, "1-" + ink + ".tif"));
        let intensity = 0;
        for (let y = 0; y < 144; y++) {
          const start = 48 + (y * order.length + channel) * 24;
          assert.ok(b.subarray(start + 18, start + 24).every((v) => v === 0));
          for (const v of b.subarray(start, start + 18))
            intensity += (v & 3) + ((v >> 2) & 3) + ((v >> 4) & 3) + (v >> 6);
        }
        const mean = plane.subarray(160).reduce((a, x) => a + x, 0) / 72 / 72;
        assert.ok(Math.abs((intensity * 85) / 72 / 144 - mean) < 3);
      }
    }
    await assert.rejects(
      encode(folder, s, { ...options, order: order.map(() => "C") }),
      /ink/,
    );
    fs.truncateSync(path.join(folder, "2-K.tif"), 170);
    await assert.rejects(encode(folder, s, options), /Invalid K/);
    assert.equal(
      fs.readdirSync(folder).filter((n) => n.includes("raster-")).length,
      1,
    );
  }
});

test("2-bit Floyd-Steinberg FM screening, custom drop curves, and vertical 3x/4x sampling", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "raster-fm-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "mid.png");
  await sharp({
    create: { width: 24, height: 24, channels: 3, background: { r: 120, g: 180, b: 60 } },
  })
    .png()
    .toFile(file);
  const s = {
    mode: "Flex",
    size: 25.4,
    width: 25.4,
    left: 0,
    top: 0,
    bed: 0,
    copies: 1,
    gap: 0,
    overlap: 0,
    gamma: 1,
    crop: 0,
    limit: 300,
    passes: 4,
    dpi: 72,
    page: 1,
    screen: false,
    white: false,
    gloss: false,
  };
  await rip(file, s, root);
  const drops = [0, 64, 150, 255];
  const outName = await encode(root, s, {
    order: ["C", "M", "Y", "K"],
    vertical: 3,
    screening: "floyd",
    drops,
  });
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, outName, "manifest.json"), "utf8"),
  );
  assert.equal(manifest.screening, "floyd");
  assert.deepEqual(manifest.drops, drops);
  assert.equal(manifest.yDpi, 72 * 3);
  const bin = fs.readFileSync(path.join(root, outName, manifest.files[0].name));
  assert.equal(bin.readUInt32LE(8), 216);
  assert.equal(bin.readUInt32LE(16), 216);

  await assert.rejects(
    encode(root, s, {
      order: ["C", "M", "Y", "K"],
      vertical: 1,
      drops: [0, 200, 100, 255],
    }),
    /Drop curve/,
  );
});
