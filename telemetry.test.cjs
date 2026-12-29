const test = require("node:test");
const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const http = require("node:http");
const {
  MIB_OIDS,
  parseSnmpPdu,
  querySnmpTelemetry,
  queryMachineTelemetry,
} = require("./telemetry.cjs");
const { IPP_OPS, IPP_TAGS } = require("./ipp.cjs");

function berLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), berLen(body.length), body]);

function encodeInt(num) {
  if (num === 0) return tlv(0x02, Buffer.from([0]));
  const bytes = [];
  if (num > 0) {
    let n = num;
    while (n > 0) {
      bytes.unshift(n & 0xff);
      n = Math.floor(n / 256);
    }
    if (bytes[0] & 0x80) bytes.unshift(0);
  } else {
    let v = num;
    while (true) {
      bytes.unshift(v & 0xff);
      v >>= 8;
      if (v === -1 && (bytes[0] & 0x80) !== 0) break;
      if (bytes.length >= 4) break;
    }
  }
  return tlv(0x02, Buffer.from(bytes));
}

function encodeOid(oid) {
  const parts = oid.split(".").map(Number);
  const bytes = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const sub = [v & 0x7f];
    v >>>= 7;
    while (v > 0) {
      sub.unshift((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    bytes.push(...sub);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function encodeSnmpResponse(reqId, varbinds) {
  const vbs = varbinds.map(({ oid, type, value }) => {
    const valBuf =
      type === 0x02
        ? encodeInt(value)
        : type === 0x05
          ? Buffer.from([0x05, 0x00])
          : tlv(0x04, Buffer.from(String(value), "utf8"));
    return tlv(0x30, Buffer.concat([encodeOid(oid), valBuf]));
  });
  const pdu = tlv(
    0xa2,
    Buffer.concat([encodeInt(reqId), encodeInt(0), encodeInt(0), tlv(0x30, Buffer.concat(vbs))]),
  );
  return tlv(0x30, Buffer.concat([encodeInt(0), tlv(0x04, Buffer.from("public")), pdu]));
}

function parseReqIdAndOids(buf) {
  const readTlv = (b, off) => {
    const tag = b[off++];
    let len = b[off++];
    if (len & 0x80) {
      const c = len & 0x7f;
      len = 0;
      for (let i = 0; i < c; i++) len = len * 256 + b[off++];
    }
    return { tag, value: b.subarray(off, off + len), next: off + len };
  };
  const decodeOid = (b) => {
    const out = [Math.floor(b[0] / 40), b[0] % 40];
    let i = 1;
    while (i < b.length) {
      let v = 0;
      let byte;
      do {
        byte = b[i++];
        v = v * 128 + (byte & 0x7f);
      } while (byte & 0x80);
      out.push(v);
    }
    return out.join(".");
  };
  const msg = readTlv(buf, 0);
  const ver = readTlv(msg.value, 0);
  const comm = readTlv(msg.value, ver.next);
  const pdu = readTlv(msg.value, comm.next);
  const reqId = readTlv(pdu.value, 0);
  const errS = readTlv(pdu.value, reqId.next);
  const errI = readTlv(pdu.value, errS.next);
  const vbl = readTlv(pdu.value, errI.next);
  const oids = [];
  let o = 0;
  while (o < vbl.value.length) {
    const vb = readTlv(vbl.value, o);
    const oidTlv = readTlv(vb.value, 0);
    oids.push(decodeOid(oidTlv.value));
    o = vb.next;
  }
  return { pduType: pdu.tag, reqId: reqId.value.readIntBE(0, reqId.value.length), oids };
}

function compareOids(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const av = pa[i] ?? -1;
    const bv = pb[i] ?? -1;
    if (av !== bv) return av - bv;
  }
  return 0;
}

test("querySnmpTelemetry and queryMachineTelemetry decode RFC 3805 tables and merge with IPP", async () => {
  const mib = [
    { oid: MIB_OIDS.sysDescr, type: 0x04, value: "Mimaki JFX200-2513 EX" },
    { oid: MIB_OIDS.hrPrinterStatus, type: 0x02, value: 4 },
    { oid: MIB_OIDS.prtMarkerSuppliesDescription + ".1.1", type: 0x04, value: "Cyan" },
    { oid: MIB_OIDS.prtMarkerSuppliesDescription + ".1.2", type: 0x04, value: "White" },
    { oid: MIB_OIDS.prtMarkerSuppliesDescription + ".1.3", type: 0x04, value: "Yellow" },
    { oid: MIB_OIDS.prtMarkerSuppliesMaxCapacity + ".1.1", type: 0x02, value: 1000 },
    { oid: MIB_OIDS.prtMarkerSuppliesMaxCapacity + ".1.2", type: 0x02, value: 1000 },
    { oid: MIB_OIDS.prtMarkerSuppliesMaxCapacity + ".1.3", type: 0x02, value: 1000 },
    { oid: MIB_OIDS.prtMarkerSuppliesLevel + ".1.1", type: 0x02, value: 650 },
    { oid: MIB_OIDS.prtMarkerSuppliesLevel + ".1.2", type: 0x02, value: -3 },
    { oid: MIB_OIDS.prtMarkerSuppliesLevel + ".1.3", type: 0x02, value: -2 },
    { oid: MIB_OIDS.prtConsoleDisplayBufferText + ".1.1", type: 0x04, value: "Printing UV job" },
    { oid: MIB_OIDS.prtAlertSeverityLevel + ".1.1", type: 0x02, value: 3 },
    { oid: MIB_OIDS.prtAlertSeverityLevel + ".1.2", type: 0x02, value: 4 },
    { oid: MIB_OIDS.prtAlertDescription + ".1.1", type: 0x04, value: "White ink low" },
    { oid: MIB_OIDS.prtAlertDescription + ".1.2", type: 0x04, value: "Cleaning cycle due" },
  ].sort((a, b) => compareOids(a.oid, b.oid));

  const sock = dgram.createSocket("udp4");
  sock.on("message", (msg, rinfo) => {
    const req = parseReqIdAndOids(msg);
    if (req.pduType === 0xa0) {
      const vbs = req.oids.map((oid) => mib.find((e) => e.oid === oid) || { oid, type: 0x05, value: null });
      sock.send(encodeSnmpResponse(req.reqId, vbs), rinfo.port, rinfo.address);
    } else if (req.pduType === 0xa1) {
      const target = req.oids[0];
      const next = mib.find((e) => compareOids(e.oid, target) > 0);
      const vbs = [next || { oid: "1.3.6.1.2.1.99.0", type: 0x05, value: null }];
      sock.send(encodeSnmpResponse(req.reqId, vbs), rinfo.port, rinfo.address);
    }
  });
  await new Promise((r) => sock.bind(0, "127.0.0.1", r));
  const snmpPort = sock.address().port;

  // Mock IPP server for merge check
  const ippServer = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const reqId = raw.readUInt32BE(4);
      const mkAttr = (name, type, val) => {
        const nb = Buffer.from(name, "ascii");
        const vb =
          type === IPP_TAGS.ENUM
            ? (() => {
                const b = Buffer.alloc(4);
                b.writeInt32BE(val, 0);
                return b;
              })()
            : Buffer.from(val, "utf8");
        const rec = Buffer.alloc(1 + 2 + nb.length + 2 + vb.length);
        let o = 0;
        rec[o++] = type;
        rec.writeUInt16BE(nb.length, o);
        o += 2;
        nb.copy(rec, o);
        o += nb.length;
        rec.writeUInt16BE(vb.length, o);
        o += 2;
        vb.copy(rec, o);
        return rec;
      };
      const head = Buffer.alloc(8);
      head[0] = 2;
      head[1] = 0;
      head.writeUInt16BE(0, 2);
      head.writeUInt32BE(reqId, 4);
      const body = Buffer.concat([
        head,
        Buffer.from([IPP_TAGS.PRINTER_ATTRIBUTES]),
        mkAttr("printer-make-and-model", IPP_TAGS.TEXT_WITHOUT_LANGUAGE, "Mimaki JFX200 (IPP)"),
        mkAttr("printer-state", IPP_TAGS.ENUM, 4),
        mkAttr("document-format-supported", IPP_TAGS.MIME_MEDIA_TYPE, "application/pdf"),
        Buffer.from([IPP_TAGS.END_OF_ATTRIBUTES]),
      ]);
      res.writeHead(200, { "Content-Type": "application/ipp", "Content-Length": body.length });
      res.end(body);
    });
  });
  await new Promise((r) => ippServer.listen(0, "127.0.0.1", r));
  const ippPort = ippServer.address().port;

  try {
    const snmp = await querySnmpTelemetry("127.0.0.1", { port: snmpPort, timeoutMs: 1000 });
    assert.equal(snmp.reachable, true);
    assert.equal(snmp.model, "Mimaki JFX200-2513 EX");
    assert.equal(snmp.state, "printing");
    assert.equal(snmp.consoleMessage, "Printing UV job");
    assert.equal(snmp.supplies.length, 3);
    assert.equal(snmp.supplies[0].percent, 65);
    assert.equal(snmp.supplies[1].status, "Some remaining");
    assert.equal(snmp.supplies[2].status, "Unknown");
    assert.deepEqual(snmp.alerts, [
      { severity: "critical", message: "White ink low" },
      { severity: "warning", message: "Cleaning cycle due" },
    ]);

    const merged = await queryMachineTelemetry(
      { host: "127.0.0.1", ippUrl: `ipp://127.0.0.1:${ippPort}/ipp/print` },
      { snmpPort, timeoutMs: 1500 },
    );
    assert.equal(merged.reachable, true);
    assert.deepEqual(merged.sources.sort(), ["ipp", "snmp"]);
    assert.equal(merged.model, "Mimaki JFX200 (IPP)");
    assert.equal(merged.state, "processing");
    assert.equal(merged.supplies.length, 3);
    assert.deepEqual(merged.formats, ["application/pdf"]);
  } finally {
    sock.close();
    ippServer.close();
  }
});

test("parseSnmpPdu handles truncated packets cleanly", () => {
  const empty = parseSnmpPdu(Buffer.from([0x30, 0x01]));
  assert.deepEqual(empty.varbinds, []);
});
