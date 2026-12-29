// Read-only RFC 3805 Printer-MIB SNMPv1 + IPP live printer telemetry.
// Strictly read-only: only GetRequest (0xA0) and GetNextRequest (0xA1). Never sends SetRequest.
const dgram = require("node:dgram");
const { getPrinterAttributes } = require("./ipp.cjs");

const MIB_OIDS = {
  sysDescr: "1.3.6.1.2.1.1.1.0",
  hrPrinterStatus: "1.3.6.1.2.1.25.3.5.1.1.1",
  prtConsoleDisplayBufferText: "1.3.6.1.2.1.43.16.5.1.2",
  prtMarkerSuppliesDescription: "1.3.6.1.2.1.43.11.1.1.6",
  prtMarkerSuppliesMaxCapacity: "1.3.6.1.2.1.43.11.1.1.8",
  prtMarkerSuppliesLevel: "1.3.6.1.2.1.43.11.1.1.9",
  prtAlertSeverityLevel: "1.3.6.1.2.1.43.18.1.1.2",
  prtAlertDescription: "1.3.6.1.2.1.43.18.1.1.8",
};

const HR_PRINTER_STATUS = {
  1: "other",
  2: "unknown",
  3: "idle",
  4: "printing",
  5: "warmup",
};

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

function berTlv(tag, body) {
  return Buffer.concat([Buffer.from([tag]), berLen(body.length), body]);
}

function encodeBerInt(num) {
  let n = Math.trunc(Number(num) || 0);
  if (n === 0) return berTlv(0x02, Buffer.from([0]));
  const bytes = [];
  if (n > 0) {
    while (n > 0) {
      bytes.unshift(n & 0xff);
      n = Math.floor(n / 256);
    }
    if (bytes[0] & 0x80) bytes.unshift(0);
  } else {
    // Two's complement for small negative values
    let v = n;
    while (true) {
      bytes.unshift(v & 0xff);
      v >>= 8;
      if (v === -1 && (bytes[0] & 0x80) !== 0) break;
      if (bytes.length >= 4) break;
    }
  }
  return berTlv(0x02, Buffer.from(bytes));
}

function encodeOid(oidStr) {
  const parts = String(oidStr)
    .split(".")
    .filter(Boolean)
    .map((p) => Number(p));
  if (parts.length < 2) throw Error("Invalid OID: " + oidStr);
  const bytes = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i] >>> 0;
    const sub = [v & 0x7f];
    v >>>= 7;
    while (v > 0) {
      sub.unshift((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    bytes.push(...sub);
  }
  return berTlv(0x06, Buffer.from(bytes));
}

function readBerTlv(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const tag = buf[offset++];
  let len = buf[offset++];
  if (len & 0x80) {
    const count = len & 0x7f;
    if (count === 0 || count > 4 || offset + count > buf.length) return null;
    len = 0;
    for (let i = 0; i < count; i++) {
      len = len * 256 + buf[offset++];
    }
  }
  if (offset + len > buf.length) return null;
  return {
    tag,
    value: buf.subarray(offset, offset + len),
    nextOffset: offset + len,
  };
}

function decodeBerInt(val) {
  if (!val.length) return 0;
  let res = val[0] & 0x80 ? -1 : 0;
  for (let i = 0; i < val.length; i++) {
    res = res * 256 + val[i];
  }
  return res;
}

function decodeBerUnsigned(val) {
  let res = 0;
  for (let i = 0; i < val.length; i++) {
    res = res * 256 + val[i];
  }
  return res;
}

function decodeOid(buf) {
  if (!buf.length) return "";
  const first = buf[0];
  const parts = [Math.floor(first / 40), first % 40];
  let i = 1;
  while (i < buf.length) {
    let val = 0;
    let byte;
    do {
      if (i >= buf.length) return parts.join(".");
      byte = buf[i++];
      val = val * 128 + (byte & 0x7f);
    } while (byte & 0x80);
    parts.push(val);
  }
  return parts.join(".");
}

function encodeSnmpPdu(pduType, oids, community = "public", reqId = 1) {
  if (pduType !== 0xa0 && pduType !== 0xa1) {
    throw Error("Only read-only SNMP Get/GetNext requests are permitted");
  }
  const varbinds = oids.map((oid) =>
    berTlv(0x30, Buffer.concat([encodeOid(oid), Buffer.from([0x05, 0x00])])),
  );
  const pduBody = Buffer.concat([
    encodeBerInt(reqId),
    encodeBerInt(0), // error-status
    encodeBerInt(0), // error-index
    berTlv(0x30, Buffer.concat(varbinds)),
  ]);
  return berTlv(
    0x30,
    Buffer.concat([
      encodeBerInt(0), // SNMPv1
      berTlv(0x04, Buffer.from(community, "ascii")),
      berTlv(pduType, pduBody),
    ]),
  );
}

function parseSnmpPdu(buf) {
  const result = {
    version: null,
    community: "",
    requestId: null,
    errorStatus: 0,
    errorIndex: 0,
    varbinds: [],
  };
  if (!Buffer.isBuffer(buf) || buf.length < 10) return result;
  const msg = readBerTlv(buf, 0);
  if (!msg || msg.tag !== 0x30) return result;
  const ver = readBerTlv(msg.value, 0);
  if (!ver) return result;
  result.version = decodeBerInt(ver.value);
  const comm = readBerTlv(msg.value, ver.nextOffset);
  if (!comm) return result;
  result.community = comm.value.toString("ascii");
  const pdu = readBerTlv(msg.value, comm.nextOffset);
  if (!pdu || pdu.tag !== 0xa2) return result; // GetResponse

  const reqId = readBerTlv(pdu.value, 0);
  const errStatus = reqId && readBerTlv(pdu.value, reqId.nextOffset);
  const errIdx = errStatus && readBerTlv(pdu.value, errStatus.nextOffset);
  const vbList = errIdx && readBerTlv(pdu.value, errIdx.nextOffset);
  if (!vbList || vbList.tag !== 0x30) return result;

  result.requestId = decodeBerInt(reqId.value);
  result.errorStatus = decodeBerInt(errStatus.value);
  result.errorIndex = decodeBerInt(errIdx.value);

  let off = 0;
  while (off < vbList.value.length) {
    const vb = readBerTlv(vbList.value, off);
    if (!vb || vb.tag !== 0x30) break;
    off = vb.nextOffset;
    const oidTlv = readBerTlv(vb.value, 0);
    const valTlv = oidTlv && readBerTlv(vb.value, oidTlv.nextOffset);
    if (!oidTlv || oidTlv.tag !== 0x06 || !valTlv) continue;

    let value = null;
    if (valTlv.tag === 0x02) value = decodeBerInt(valTlv.value);
    else if (valTlv.tag === 0x41 || valTlv.tag === 0x42)
      value = decodeBerUnsigned(valTlv.value);
    else if (valTlv.tag === 0x04) value = valTlv.value.toString("utf8").trim();
    else if (valTlv.tag === 0x06) value = decodeOid(valTlv.value);
    else if (valTlv.tag === 0x05) value = null;
    else value = valTlv.value.toString("utf8").trim();

    result.varbinds.push({
      oid: decodeOid(oidTlv.value),
      tag: valTlv.tag,
      value,
    });
  }
  return result;
}

function snmpRequest(
  host,
  pduType,
  oids,
  { port = 161, community = "public", timeoutMs = 1200, reqId = 1 } = {},
) {
  return new Promise((resolve) => {
    let settled = false;
    let sock;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (sock) {
        try {
          sock.close();
        } catch {}
      }
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      const pkt = encodeSnmpPdu(pduType, oids, community, reqId);
      sock = dgram.createSocket("udp4");
      sock.on("error", () => finish(null));
      sock.on("message", (msg) => {
        const parsed = parseSnmpPdu(msg);
        if (parsed.requestId === reqId) finish(parsed);
      });
      sock.send(pkt, port, host, (err) => {
        if (err) finish(null);
      });
    } catch {
      finish(null);
    }
  });
}

async function snmpWalkTable(
  host,
  baseOid,
  { port = 161, community = "public", timeoutMs = 1200, maxRows = 24 } = {},
) {
  const rows = [];
  const prefix = baseOid + ".";
  const seen = new Set();
  let currentOid = baseOid;
  for (let i = 0; i < maxRows; i++) {
    const resp = await snmpRequest(host, 0xa1, [currentOid], {
      port,
      community,
      timeoutMs,
      reqId: 100 + i,
    });
    if (!resp || resp.errorStatus !== 0 || !resp.varbinds.length) break;
    const vb = resp.varbinds[0];
    if (!vb.oid.startsWith(prefix) || seen.has(vb.oid)) break;
    seen.add(vb.oid);
    rows.push({
      oid: vb.oid,
      index: vb.oid.slice(prefix.length),
      value: vb.value,
    });
    currentOid = vb.oid;
  }
  return rows;
}

async function querySnmpTelemetry(
  host,
  { port = 161, community = "public", timeoutMs = 1200 } = {},
) {
  const empty = {
    reachable: false,
    model: "",
    state: "unknown",
    consoleMessage: "",
    supplies: [],
    alerts: [],
  };
  if (!host) return empty;

  const opts = { port, community, timeoutMs };
  const scalar = await snmpRequest(
    host,
    0xa0,
    [MIB_OIDS.sysDescr, MIB_OIDS.hrPrinterStatus],
    { ...opts, reqId: 1 },
  );
  if (!scalar) return empty;

  let model = "";
  let state = "unknown";
  for (const vb of scalar.varbinds) {
    if (vb.oid === MIB_OIDS.sysDescr && typeof vb.value === "string") {
      model = vb.value;
    } else if (
      vb.oid === MIB_OIDS.hrPrinterStatus &&
      typeof vb.value === "number"
    ) {
      state = HR_PRINTER_STATUS[vb.value] || "unknown";
    }
  }

  const [
    consoleRows,
    descRows,
    maxRows,
    levelRows,
    alertSevRows,
    alertDescRows,
  ] = await Promise.all([
    snmpWalkTable(host, MIB_OIDS.prtConsoleDisplayBufferText, opts),
    snmpWalkTable(host, MIB_OIDS.prtMarkerSuppliesDescription, opts),
    snmpWalkTable(host, MIB_OIDS.prtMarkerSuppliesMaxCapacity, opts),
    snmpWalkTable(host, MIB_OIDS.prtMarkerSuppliesLevel, opts),
    snmpWalkTable(host, MIB_OIDS.prtAlertSeverityLevel, opts),
    snmpWalkTable(host, MIB_OIDS.prtAlertDescription, opts),
  ]);

  const consoleMessage = consoleRows
    .map((r) => (typeof r.value === "string" ? r.value.trim() : ""))
    .filter(Boolean)
    .join(" · ");

  const supplyMap = new Map();
  const ensureSupply = (idx) => {
    if (!supplyMap.has(idx)) {
      supplyMap.set(idx, {
        index: idx,
        name: `Supply ${idx}`,
        level: -2,
        max: -2,
        percent: null,
        status: "Unknown",
      });
    }
    return supplyMap.get(idx);
  };
  for (const r of descRows) {
    if (typeof r.value === "string" && r.value)
      ensureSupply(r.index).name = r.value;
  }
  for (const r of maxRows) {
    if (typeof r.value === "number") ensureSupply(r.index).max = r.value;
  }
  for (const r of levelRows) {
    if (typeof r.value === "number") ensureSupply(r.index).level = r.value;
  }
  const supplies = [...supplyMap.values()].map((s) => {
    let percent = null;
    let status = "Unknown";
    if (s.level >= 0 && s.max > 0) {
      percent = Math.min(100, Math.round((s.level / s.max) * 100));
      status = `${percent}%`;
    } else if (s.level === -3) {
      status = "Some remaining";
    } else if (s.level === -2) {
      status = "Unknown";
    } else if (s.level === -1) {
      status = "Other";
    }
    return {
      name: s.name,
      level: s.level,
      max: s.max,
      percent,
      status,
    };
  });

  const alertMap = new Map();
  const ensureAlert = (idx) => {
    if (!alertMap.has(idx)) {
      alertMap.set(idx, { severity: "warning", message: "" });
    }
    return alertMap.get(idx);
  };
  for (const r of alertSevRows) {
    if (typeof r.value === "number") {
      ensureAlert(r.index).severity = r.value === 3 ? "critical" : "warning";
    }
  }
  for (const r of alertDescRows) {
    if (typeof r.value === "string" && r.value) {
      ensureAlert(r.index).message = r.value;
    }
  }
  const alerts = [...alertMap.values()].filter((a) => a.message);

  return {
    reachable: true,
    model,
    state,
    consoleMessage,
    supplies,
    alerts,
  };
}

async function queryMachineTelemetry(
  { host = "", port = 0, ippUrl = "" } = {},
  { snmpPort = 161, community = "public", timeoutMs = 2000 } = {},
) {
  const checkedAt = new Date().toISOString();
  const cleanHost = String(host || "").trim();
  const numPort = Number(port) || 0;
  const resolvedIppUrl =
    String(ippUrl || "").trim() ||
    (cleanHost && numPort === 631
      ? `ipp://${cleanHost}:631/ipp/print`
      : "");

  const tasks = [];
  if (resolvedIppUrl) {
    tasks.push(
      getPrinterAttributes(resolvedIppUrl, { timeoutMs })
        .then((res) => ({ kind: "ipp", res }))
        .catch(() => ({ kind: "ipp", res: null })),
    );
  }
  const skipLocalSnmp =
    cleanHost === "127.0.0.1" && Number(snmpPort) === 161;
  if (cleanHost && !skipLocalSnmp) {
    tasks.push(
      querySnmpTelemetry(cleanHost, {
        port: snmpPort,
        community,
        timeoutMs: Math.min(timeoutMs, 1500),
      })
        .then((res) => ({ kind: "snmp", res }))
        .catch(() => ({ kind: "snmp", res: null })),
    );
  }

  const results = await Promise.all(tasks);
  const ipp = results.find((r) => r.kind === "ipp")?.res || null;
  const snmp = results.find((r) => r.kind === "snmp")?.res || null;

  const sources = [];
  if (ipp?.ok) sources.push("ipp");
  if (snmp?.reachable) sources.push("snmp");

  const supplies =
    snmp?.supplies?.length > 0
      ? snmp.supplies
      : ipp?.supplies?.length > 0
        ? ipp.supplies
        : [];
  const state =
    ipp?.state && ipp.state !== "unknown"
      ? ipp.state
      : snmp?.state || "unknown";

  return {
    reachable: sources.length > 0,
    sources,
    model: ipp?.makeAndModel || snmp?.model || "",
    state,
    stateReasons: ipp?.stateReasons || [],
    consoleMessage: snmp?.consoleMessage || "",
    supplies,
    alerts: snmp?.alerts || [],
    formats: ipp?.formats || [],
    mediaReady: ipp?.mediaReady || [],
    ippUrl: ipp?.ippUrl || resolvedIppUrl || "",
    checkedAt,
  };
}

module.exports = {
  MIB_OIDS,
  encodeSnmpPdu,
  parseSnmpPdu,
  snmpRequest,
  snmpWalkTable,
  querySnmpTelemetry,
  queryMachineTelemetry,
};
