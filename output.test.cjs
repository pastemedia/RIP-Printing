const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const sharp = require("sharp");
const { exportPanels } = require("./output.cjs");
const { rip } = require("./engine.cjs");
const { checkRoute, checkRaw, sendPanels } = require("./routing.cjs");
const settings = {
  size: 25.4,
  width: 25.4,
  left: 0,
  top: 0,
  bed: 25.4,
  copies: 2,
  overlap: 0,
  gap: 0,
  gamma: 1,
  crop: 0,
  limit: 300,
  passes: 4,
  dpi: 72,
  page: 1,
  screen: false,
  white: true,
  gloss: true,
  mode: "UV DTF",
};
async function setup(t, opts = {}) {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), "omega-"));
  t.after(() => fs.rmSync(src, { recursive: true, force: true }));
  const file = path.join(src, "art.png"),
    target = path.join(src, "output");
  fs.mkdirSync(target);
  await sharp(
    Buffer.from([255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0]),
    { raw: { width: 2, height: 2, channels: 4 } },
  )
    .png()
    .toFile(file);
  const s = { ...settings, ...opts };
  await rip(file, s, src);
  return { src, target, s };
}
test("CMYK and named spot TIFF delivery for five workflows", async (t) => {
  for (const mode of ["UV", "UV DTF", "Eco-solvent", "Flex", "Sublimation"]) {
    const { src, target, s } = await setup(t, { mode });
    const files = await exportPanels(src, target, s);
    assert.equal(files.length, 2);
    const data = fs.readFileSync(path.join(target, files[0]));
    const tags = {};
    for (let i = 0; i < data.readUInt16LE(8); i++)
      tags[data.readUInt16LE(10 + i * 12)] = data.readUInt32LE(18 + i * 12);
    const count = mode.startsWith("UV") ? 6 : 4;
    assert.equal(tags[277], count);
    assert.equal(data.length, tags[273] + 72 * 72 * count);
    assert.equal(data.readUInt32LE(tags[282]), 72);
    if (count === 6) {
      assert.ok(data.includes(Buffer.from("Varnish")));
      assert.equal(data[tags[273] + 4], 0);
      assert.equal(data[data.length - 1], 255);
    } else {
      const meta = await sharp(path.join(target, files[0])).metadata();
      assert.equal(meta.space, "cmyk");
      assert.equal(meta.width, 72);
    }
    for (const [i, c] of ["C", "M", "Y", "K"].entries()) {
      const plane = fs.readFileSync(path.join(src, "1-" + c + ".tif"));
      assert.equal(data[tags[273] + i], plane[160]);
    }
  }
});
test("late data damage removes unpublished panels, screens blocked", async (t) => {
  const { src, target, s } = await setup(t);
  const file = path.join(src, "2-White.tif"),
    data = fs.readFileSync(file);
  data[185] ^= 1;
  fs.writeFileSync(file, data);
  await assert.rejects(exportPanels(src, target, s), /changed/);
  assert.deepEqual(fs.readdirSync(target), []);
  const screened = await setup(t, { screen: true });
  await assert.rejects(
    exportPanels(screened.src, screened.target, screened.s),
    /screening/,
  );
});
test("operator cancellation delivers nothing", async () => {
  const j = { status: "Ready", settings };
  await sendPanels(
    null,
    {
      showOpenDialog: async () => ({ filePaths: ["example"] }),
      showMessageBox: async () => ({ response: 0 }),
    },
    j,
    "",
    () => assert.fail(),
    () => {},
    "BYHX",
  );
  assert.equal(j.printing, false);
  assert.equal(j.outputStatus, undefined);
});
test("reject renamed artwork, unknown workflow and firmware", () => {
  for (const name of ["setup.exe", "a.xtfx", "test.pdf", "test.tif"])
    assert.throws(() => checkRaw(name, Buffer.alloc(80)));
  for (const prefix of ["MZ", "%PDF", "II*", "PK\x03"])
    assert.throws(() =>
      checkRaw("fake.prn", Buffer.from(prefix + "0123456789abcdef")),
    );
  assert.throws(() => checkRoute({ vendor: "Hoson", mode: "Unknown" }));
});

test(
  "OEM stream stays intact on loopback, even after header inspection",
  { timeout: 10000 },
  async (t) => {
    const net = require("node:net"),
      { once } = require("node:events");
    const { sendLocal } = require("./routing.cjs");
    const src = fs.mkdtempSync(path.join(os.tmpdir(), "omlocal-"));
    const data = Buffer.alloc(1500000, 84);
    const file = path.join(src, "ready.prt");
    fs.writeFileSync(file, data);
    const handle = await fs.promises.open(file, "r");
    const chunks = [];
    const server = net.createServer((socket) =>
      socket.on("data", (b) => chunks.push(b)),
    );
    t.after(async () => {
      server.close();
      await handle.close();
      fs.rmSync(src, { recursive: true, force: true });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const done = once(server, "connection").then(([client]) =>
      once(client, "end"),
    );
    await handle.read(Buffer.alloc(16));
    await sendLocal(handle, data.length, () =>
      net.createConnection(server.address().port, "127.0.0.1"),
    );
    await done;
    assert.deepEqual(Buffer.concat(chunks), data);
  },
);
test(
  "BYHX delivery publishes a single unchanged PRN only after confirmation",
  { timeout: 10000 },
  async (t) => {
    const { submitRaw } = require("./routing.cjs");
    const src = fs.mkdtempSync(path.join(os.tmpdir(), "omprn-"));
    t.after(() => fs.rmSync(src, { recursive: true, force: true }));
    const dest = path.join(src, "watched"),
      file = path.join(src, "ready.prn");
    fs.mkdirSync(dest);
    const data = Buffer.alloc(200000, 18);
    fs.writeFileSync(file, data);
    const dialog = {
      showOpenDialog: async (_, args) => ({
        filePaths: [args.properties[0] === "openFile" ? file : dest],
      }),
      showMessageBox: async () => ({ response: 0 }),
    };
    const arg = { vendor: "BYHX", mode: "Sublimation", route: "manager" };
    await submitRaw(null, dialog, arg);
    assert.equal(fs.readdirSync(dest).length, 0);
    dialog.showMessageBox = async () => ({ response: 1 });
    await submitRaw(null, dialog, arg);
    const sent = fs.readdirSync(dest);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /\.prn$/);
    assert.deepEqual(fs.readFileSync(path.join(dest, sent[0])), data);
  },
);

test("TIFF export supports custom spot names and blackIsZero polarity", async (t) => {
  const { src, target, s } = await setup(t, { mode: "UV DTF" });
  const files = await exportPanels(src, target, s, {
    spotNames: { White: "RDG_WHITE", Varnish: "RDG_GLOSS" },
    spotPolarity: "blackIsZero",
  });
  const data = fs.readFileSync(path.join(target, files[0]));
  assert.ok(data.includes(Buffer.from("RDG_WHITE")));
  assert.ok(data.includes(Buffer.from("RDG_GLOSS")));
  const tags = {};
  for (let i = 0; i < data.readUInt16LE(8); i++)
    tags[data.readUInt16LE(10 + i * 12)] = data.readUInt32LE(18 + i * 12);
  // Under blackIsZero, opaque red pixel (0,0) has White=255 and transparent last pixel has Varnish=0.
  assert.equal(data[tags[273] + 4], 255);
  assert.equal(data[data.length - 1], 0);
});

test("inspectRawHeader parses 0x5555, PJL, and PostScript headers", () => {
  const { inspectRawHeader } = require("./routing.cjs");
  const { shape } = require("./raster.cjs");
  const fmt = shape(320, 480, 360, 720, 6, 8);
  const parsed = inspectRawHeader("job.prn", fmt.header);
  assert.equal(parsed.format, "native-0x5555");
  assert.equal(parsed.width, 320);
  assert.equal(parsed.height, 480);
  assert.equal(parsed.xDpi, 360);
  assert.equal(parsed.yDpi, 720);
  assert.equal(parsed.channels, 6);
  assert.equal(parsed.passes, 8);
  assert.equal(
    inspectRawHeader("a.pcl", Buffer.from("@PJL JOB NAME=\"x\"\r\n")).format,
    "pjl-pcl",
  );
  assert.equal(
    inspectRawHeader("a.ps", Buffer.from("%!PS-Adobe-3.0\r\n")).format,
    "postscript",
  );
});

test(
  "RFC 1179 sendLpr transfers control + data files against mock LPD server",
  { timeout: 10000 },
  async (t) => {
    const net = require("node:net"),
      { once } = require("node:events");
    const { sendLpr } = require("./routing.cjs");
    const src = fs.mkdtempSync(path.join(os.tmpdir(), "omlpr-"));
    const payload = Buffer.from("LPR_PRINT_DATA_PAYLOAD_0123456789");
    const file = path.join(src, "job.prn");
    fs.writeFileSync(file, payload);
    const handle = await fs.promises.open(file, "r");

    let stage = 0;
    let buf = Buffer.alloc(0);
    let receivedQueue = "";
    let receivedData = Buffer.alloc(0);
    const server = net.createServer((socket) => {
      socket.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length > 0) {
          if (stage === 0 || stage === 1 || stage === 3) {
            const nl = buf.indexOf(10);
            if (nl === -1) return;
            const line = buf.subarray(0, nl).toString("ascii");
            buf = buf.subarray(nl + 1);
            if (stage === 0) receivedQueue = line.slice(1);
            stage++;
            socket.write(Buffer.from([0]));
          } else if (stage === 2) {
            const zero = buf.indexOf(0);
            if (zero === -1) return;
            buf = buf.subarray(zero + 1);
            stage++;
            socket.write(Buffer.from([0]));
          } else if (stage === 4) {
            if (buf.length < payload.length + 1) return;
            receivedData = Buffer.from(buf.subarray(0, payload.length));
            buf = buf.subarray(payload.length + 1);
            stage++;
            socket.write(Buffer.from([0]));
          } else {
            return;
          }
        }
      });
    });
    t.after(async () => {
      server.close();
      await handle.close();
      fs.rmSync(src, { recursive: true, force: true });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await sendLpr(handle, payload.length, {
      host: "127.0.0.1",
      port: server.address().port,
      queue: "RAW_UV",
      jobName: "Banner1",
    });
    assert.equal(receivedQueue, "RAW_UV");
    assert.deepEqual(receivedData, payload);
  },
);

test("discoverAdapters loads valid adapters and reports malformed ones", async (t) => {
  const { discoverAdapters } = require("./controller.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omadapt-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, "good.adapter.cjs"),
    `module.exports = {
      profile: {
        vendor: "Hoson",
        board: "H1",
        firmware: "1.0",
        model: "Test",
        inkSet: "CMYK",
        media: "Vinyl",
        direction: "Bidirectional",
        dpi: 360,
        passes: 4
      },
      identify: async () => ({}),
      begin: async () => ({})
    };`,
  );
  fs.writeFileSync(
    path.join(dir, "bad.adapter.cjs"),
    `module.exports = { profile: { vendor: "Unknown" } };`,
  );
  fs.writeFileSync(path.join(dir, "ignored.js"), `throw Error("should not run");`);
  const res = await discoverAdapters(dir);
  assert.equal(res.loaded.length, 1);
  assert.equal(res.loaded[0].file, "good.adapter.cjs");
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].file, "bad.adapter.cjs");
});

test("discoverAdapters accepts widened vendor list including Mimaki, Roland, and Gutenprint", async (t) => {
  const { discoverAdapters } = require("./controller.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omadapt-v-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const vendor of ["Mimaki", "Roland", "Gutenprint", "Meteor"]) {
    fs.writeFileSync(
      path.join(dir, `${vendor.toLowerCase()}.adapter.cjs`),
      `module.exports = {
        profile: {
          vendor: ${JSON.stringify(vendor)},
          board: "B1",
          firmware: "1.0",
          model: "Model",
          inkSet: "CMYK",
          media: "Vinyl",
          direction: "Bi",
          dpi: 720,
          passes: 4
        },
        identify: async () => ({}),
        begin: async () => ({})
      };`,
    );
  }
  const res = await discoverAdapters(dir);
  assert.equal(res.errors.length, 0);
  assert.equal(res.loaded.length, 4);
});

