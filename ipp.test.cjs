const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const {
  validateIppUrl,
  encodeIppRequest,
  decodeIppResponse,
  getPrinterAttributes,
  printJobIpp,
  IPP_OPS,
  IPP_TAGS,
} = require("./ipp.cjs");
const {
  transfer,
  discoverAdapters,
  installExampleAdapter,
} = require("./controller.cjs");
const { header } = require("./engine.cjs");

function encodeIppResponse({ statusCode = 0x0000, requestId = 1, groups = [] }) {
  const chunks = [];
  const head = Buffer.alloc(8);
  head[0] = 2;
  head[1] = 0;
  head.writeUInt16BE(statusCode, 2);
  head.writeUInt32BE(requestId >>> 0, 4);
  chunks.push(head);

  for (const g of groups) {
    chunks.push(Buffer.from([g.tag]));
    for (const attr of g.attrs || []) {
      const nameBuf = Buffer.from(attr.name, "ascii");
      const vals = Array.isArray(attr.value) ? attr.value : [attr.value];
      vals.forEach((v, idx) => {
        const nBuf = idx === 0 ? nameBuf : Buffer.alloc(0);
        let vBuf;
        if (attr.type === IPP_TAGS.INTEGER || attr.type === IPP_TAGS.ENUM) {
          vBuf = Buffer.alloc(4);
          vBuf.writeInt32BE(v, 0);
        } else if (attr.type === IPP_TAGS.BOOLEAN) {
          vBuf = Buffer.from([v ? 1 : 0]);
        } else {
          vBuf = Buffer.from(String(v), "utf8");
        }
        const rec = Buffer.alloc(1 + 2 + nBuf.length + 2 + vBuf.length);
        let o = 0;
        rec[o++] = attr.type;
        rec.writeUInt16BE(nBuf.length, o);
        o += 2;
        nBuf.copy(rec, o);
        o += nBuf.length;
        rec.writeUInt16BE(vBuf.length, o);
        o += 2;
        vBuf.copy(rec, o);
        chunks.push(rec);
      });
    }
  }
  chunks.push(Buffer.from([IPP_TAGS.END_OF_ATTRIBUTES]));
  return Buffer.concat(chunks);
}

function parseIppRequestSplit(raw) {
  const opId = raw.readUInt16BE(2);
  const reqId = raw.readUInt32BE(4);
  let off = 8;
  const attrs = {};
  let lastName = null;
  while (off < raw.length) {
    const tag = raw[off++];
    if (tag === IPP_TAGS.END_OF_ATTRIBUTES) break;
    if (tag <= 0x0f) continue;
    const nLen = raw.readUInt16BE(off);
    off += 2;
    const name = raw.subarray(off, off + nLen).toString("utf8");
    off += nLen;
    const vLen = raw.readUInt16BE(off);
    off += 2;
    const val = raw.subarray(off, off + vLen).toString("utf8");
    off += vLen;
    if (nLen === 0 && lastName) {
      attrs[lastName] = Array.isArray(attrs[lastName])
        ? [...attrs[lastName], val]
        : [attrs[lastName], val];
    } else if (name) {
      lastName = name;
      attrs[name] = val;
    }
  }
  return { opId, reqId, attrs, data: raw.subarray(off) };
}

test("validateIppUrl normalizes valid URLs and rejects unsafe inputs", () => {
  const a = validateIppUrl("ipp://192.168.1.50");
  assert.equal(a.ippUrl, "ipp://192.168.1.50:631/ipp/print");
  assert.equal(a.httpUrl, "http://192.168.1.50:631/ipp/print");
  assert.equal(a.port, 631);

  const b = validateIppUrl("ipps://cups.local:631/printers/Epson_7900");
  assert.equal(b.protocol, "ipps:");
  assert.equal(b.path, "/printers/Epson_7900");

  for (const bad of [
    "",
    "ftp://192.168.1.50/ipp/print",
    "ipp://user:pass@192.168.1.50/ipp/print",
    "ipp://192.168.1.50:70000/ipp/print",
    "not a url",
  ]) {
    assert.throws(() => validateIppUrl(bad), "Expected rejection for: " + bad);
  }
});

test("encodeIppRequest and decodeIppResponse handle 1setOf and status codes", () => {
  const buf = encodeIppRequest({
    operationId: IPP_OPS.GET_PRINTER_ATTRIBUTES,
    requestId: 42,
    operationAttributes: [
      { tag: "charset", name: "attributes-charset", value: "utf-8" },
      { tag: "keyword", name: "requested-attributes", value: ["printer-name", "marker-levels"] },
    ],
  });
  const parsed = decodeIppResponse(buf);
  assert.equal(parsed.requestId, 42);
  assert.equal(parsed.operationAttributes["attributes-charset"], "utf-8");
  assert.deepEqual(parsed.operationAttributes["requested-attributes"], [
    "printer-name",
    "marker-levels",
  ]);

  const errBuf = encodeIppResponse({
    statusCode: 0x040a,
    requestId: 7,
    groups: [
      {
        tag: IPP_TAGS.OPERATION_ATTRIBUTES,
        attrs: [{ name: "attributes-charset", type: IPP_TAGS.CHARSET, value: "utf-8" }],
      },
    ],
  });
  const errParsed = decodeIppResponse(errBuf);
  assert.equal(errParsed.statusCode, 0x040a);
  assert.equal(errParsed.statusName, "client-error-document-format-not-supported");
});

test("mock IPP/CUPS server supports Get-Printer-Attributes, Print-Job streaming, and format rejection", async () => {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const reqInfo = parseIppRequestSplit(Buffer.concat(chunks));
      if (reqInfo.opId === IPP_OPS.GET_PRINTER_ATTRIBUTES) {
        const body = encodeIppResponse({
          statusCode: 0x0000,
          requestId: reqInfo.reqId,
          groups: [
            {
              tag: IPP_TAGS.OPERATION_ATTRIBUTES,
              attrs: [
                { name: "attributes-charset", type: IPP_TAGS.CHARSET, value: "utf-8" },
                { name: "attributes-natural-language", type: IPP_TAGS.NATURAL_LANGUAGE, value: "en" },
              ],
            },
            {
              tag: IPP_TAGS.PRINTER_ATTRIBUTES,
              attrs: [
                { name: "printer-name", type: IPP_TAGS.NAME_WITHOUT_LANGUAGE, value: "Epson_7900_CUPS" },
                { name: "printer-make-and-model", type: IPP_TAGS.TEXT_WITHOUT_LANGUAGE, value: "Epson Stylus Pro 7900 Gutenprint" },
                { name: "printer-state", type: IPP_TAGS.ENUM, value: 3 },
                { name: "printer-is-accepting-jobs", type: IPP_TAGS.BOOLEAN, value: true },
                {
                  name: "document-format-supported",
                  type: IPP_TAGS.MIME_MEDIA_TYPE,
                  value: ["application/pdf", "image/tiff"],
                },
                {
                  name: "marker-names",
                  type: IPP_TAGS.NAME_WITHOUT_LANGUAGE,
                  value: ["Cyan", "Magenta", "Yellow"],
                },
                {
                  name: "marker-levels",
                  type: IPP_TAGS.INTEGER,
                  value: [78, -3, -2],
                },
              ],
            },
          ],
        });
        res.writeHead(200, { "Content-Type": "application/ipp", "Content-Length": body.length });
        res.end(body);
        return;
      }

      if (reqInfo.opId === IPP_OPS.PRINT_JOB) {
        const fmt = reqInfo.attrs["document-format"];
        if (fmt === "application/x-unsupported") {
          const body = encodeIppResponse({ statusCode: 0x040a, requestId: reqInfo.reqId, groups: [] });
          res.writeHead(200, { "Content-Type": "application/ipp", "Content-Length": body.length });
          res.end(body);
          return;
        }
        received.push({ fmt, jobName: reqInfo.attrs["job-name"], data: reqInfo.data });
        const body = encodeIppResponse({
          statusCode: 0x0000,
          requestId: reqInfo.reqId,
          groups: [
            {
              tag: IPP_TAGS.JOB_ATTRIBUTES,
              attrs: [
                { name: "job-id", type: IPP_TAGS.INTEGER, value: 100 + received.length },
                { name: "job-state", type: IPP_TAGS.ENUM, value: 3 },
              ],
            },
          ],
        });
        res.writeHead(200, { "Content-Type": "application/ipp", "Content-Length": body.length });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const ippUrl = `ipp://127.0.0.1:${port}/printers/Epson_7900_CUPS`;

  try {
    const attrs = await getPrinterAttributes(ippUrl);
    assert.equal(attrs.ok, true);
    assert.equal(attrs.name, "Epson_7900_CUPS");
    assert.equal(attrs.state, "idle");
    assert.deepEqual(attrs.formats, ["application/pdf", "image/tiff"]);
    assert.equal(attrs.supplies[0].percent, 78);
    assert.equal(attrs.supplies[1].status, "Some remaining");
    assert.equal(attrs.supplies[2].status, "Unknown");

    const sample = Buffer.from("%PDF-1.4\nOmega Test Payload\n%%EOF\n");
    const r1 = await printJobIpp(ippUrl, sample, sample.length, {
      jobName: "Test PDF",
      documentFormat: "application/pdf",
    });
    assert.equal(r1.jobId, 101);
    assert.deepEqual(received[0].data, sample);

    // FileHandle streaming path
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "omega-ipp-test-"));
    try {
      const fPath = path.join(tmpDir, "stream.tif");
      const rawTiff = Buffer.from("II*\x00" + "A".repeat(4096));
      await fs.writeFile(fPath, rawTiff);
      const fh = await fs.open(fPath, "r");
      try {
        const r2 = await printJobIpp(ippUrl, fh, rawTiff.length, {
          jobName: "Streamed TIFF",
          documentFormat: "image/tiff",
        });
        assert.equal(r2.jobId, 102);
        assert.deepEqual(received[1].data, rawTiff);
      } finally {
        await fh.close();
      }

      // Rejection on unsupported format
      await assert.rejects(
        () =>
          printJobIpp(ippUrl, sample, sample.length, {
            documentFormat: "application/x-unsupported",
          }),
        /client-error-document-format-not-supported/,
      );

      // End-to-end test of installed ipp-cups.adapter.cjs via installExampleAdapter + discoverAdapters + transfer()
      const adaptersDir = path.join(tmpDir, "adapters");
      await installExampleAdapter(
        "ipp-cups.adapter.cjs",
        path.join(__dirname, "adapters-examples"),
        adaptersDir,
      );
      const disc = await discoverAdapters(adaptersDir);
      assert.equal(disc.errors.length, 0);
      assert.equal(disc.loaded.length, 1);
      assert.equal(disc.loaded[0].profile.vendor, "Gutenprint");

      const installedAdapterMod = require(disc.loaded[0].path);
      const adapter = installedAdapterMod.createIppAdapter({ ippUrl });

      // Build minimal verified 1-panel Sublimation job folder (4x2 px at 720 dpi)
      const jobDir = path.join(tmpDir, "job");
      await fs.mkdir(jobDir);
      const width = 4;
      const height = 2;
      const mmW = (width * 25.4) / 720;
      const mmH = (height * 25.4) / 720;
      const sha256 = {};
      for (const ch of ["C", "M", "Y", "K"]) {
        const plane = Buffer.alloc(width * height, ch === "C" ? 120 : 0);
        sha256[ch] = createHash("sha256").update(plane).digest("hex");
        await fs.writeFile(
          path.join(jobDir, `1-${ch}.tif`),
          Buffer.concat([header(width, height, 720), plane]),
        );
      }
      await fs.writeFile(
        path.join(jobDir, "job.json"),
        JSON.stringify({
          settings: {
            mode: "Sublimation",
            media: "Dye-sublimation transfer paper",
            dpi: 720,
            passes: 4,
            direction: "Bi",
            screen: false,
            white: false,
            gloss: false,
          },
          panels: [{ width: mmW, height: mmH }],
          raster: [{ width, height, sha256 }],
        }),
      );

      const summary = await transfer(jobDir, adapter);
      assert.match(summary, /IPP accepted 1 panel/);
      assert.equal(received[2].fmt, "image/tiff");
      assert.equal(received[2].data.subarray(0, 2).toString("ascii"), "II");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  } finally {
    server.close();
  }
});
