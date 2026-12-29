// Safe, read-only USB & LAN machine auto-detection.
// Probes never send print data to raw TCP ports (9100/515).
const dgram = require("node:dgram");
const net = require("node:net");
const os = require("node:os");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { getPrinterAttributes } = require("./ipp.cjs");

const runFile = promisify(execFile);

const USB_VENDORS = {
  "04b8": "Epson",
  "0b08": "Roland",
  "0e1b": "Mimaki",
  "0892": "Mutoh",
  "03f0": "HP",
  "04a9": "Canon",
  "04cb": "Fujifilm",
};

const BRIDGE_VENDORS = {
  "04b4": "Cypress USB Bridge",
  "0403": "FTDI USB-Serial",
  "1a86": "WCH USB-Serial",
};

const PRINTER_KEYWORDS = [
  "printer",
  "roland",
  "mimaki",
  "mutoh",
  "epson",
  "latex",
  "arizona",
  "acuity",
  "hoson",
  "byhx",
  "senyang",
  "printexp",
  "ultraprint",
  "riin",
];

const MDNS_SERVICES = [
  "_pdl-datastream._tcp.local",
  "_printer._tcp.local",
  "_ipp._tcp.local",
];

const SNMP_OIDS = {
  sysDescr: "1.3.6.1.2.1.1.1.0",
  hrDeviceDescr: "1.3.6.1.2.1.25.3.2.1.3.1",
  printerName: "1.3.6.1.2.1.43.5.1.1.16.1",
};

const MODEL_RULES = [
  { id: "roland-truevis-vg3-640", re: /\b(vg3|sg3)[-\s]?(640|540|300)?\b|truevis/i },
  { id: "roland-versacamm-vs640i", re: /\bvs[-\s]?640i?\b|versacamm/i },
  { id: "roland-versauv-lef2-300", re: /\blef2[-\s]?(300|200)\b|versauv/i },
  { id: "roland-texart-rt640", re: /\brt[-\s]?640\b|texart/i },
  { id: "mimaki-jv330-cjv300", re: /\b(jv330|cjv300)\b/i },
  { id: "mimaki-jfx200-2513-ex", re: /\bjfx200\b/i },
  { id: "mimaki-ujf-6042-mkii", re: /\bujf[-\s]?6042\b/i },
  { id: "mimaki-ts330-1600", re: /\bts330\b/i },
  { id: "mutoh-xpertjet-1641sr-pro", re: /\b1641sr\b/i },
  { id: "mutoh-xpertjet-1642wr-pro", re: /\b1642wr\b/i },
  { id: "epson-surecolor-s80600", re: /\b(s80600|s60600|sc-s80600|sc-s60600)\b/i },
  { id: "epson-surecolor-f9470-f10070", re: /\b(f9470|f10070|sc-f9470|sc-f10070)\b/i },
  { id: "epson-gutenprint-escp2-wide", re: /\b(gutenprint|gimp-print|escp2|stylus\s*pro|p5000)\b/i },
  { id: "hp-latex-700-800", re: /\blatex\s*(700|800)\w*\b/i },
  { id: "canon-arizona-1300", re: /\barizona\s*13\d{2}\b/i },
  { id: "fujifilm-acuity-prime", re: /\bacuity\s*prime\b/i },
  { id: "byhx-km512i-flex-3200", re: /\b(km512i|km1024i)\b/i },
];

const BRAND_RULES = [
  { controller: "Roland", re: /\broland\b/i },
  { controller: "Mimaki", re: /\bmimaki\b/i },
  { controller: "Mutoh", re: /\bmutoh\b/i },
  { controller: "Epson", re: /\bepson\b/i },
  { controller: "HP", re: /\b(hewlett[-\s]?packard|hp\s+latex|\bhp\b)\b/i },
  { controller: "Canon", re: /\bcanon\b/i },
  { controller: "Fujifilm", re: /\bfujifilm\b/i },
  { controller: "Hoson", re: /\b(hoson|printexp|riin)\b/i },
  { controller: "BYHX", re: /\b(byhx|printermanager|printer\s*manager)\b/i },
  { controller: "Senyang", re: /\bsenyang\b/i },
];

function hasPrinterKeyword(text) {
  const lower = String(text || "").toLowerCase();
  return PRINTER_KEYWORDS.some((kw) => lower.includes(kw));
}

function classifyUsb(vid, pid, name, manufacturer, pnpClass) {
  const v = String(vid || "").toLowerCase();
  const p = String(pid || "").toLowerCase();
  const combined = [name, manufacturer, pnpClass].filter(Boolean).join(" ");
  const isPrinterClass =
    /^0?7$/i.test(String(pnpClass || "").trim()) ||
    /^(printer|usbprint)$/i.test(String(pnpClass || "").trim());

  if (Object.hasOwn(USB_VENDORS, v)) {
    return {
      include: true,
      vendor: USB_VENDORS[v],
      isBridge: false,
    };
  }
  if (Object.hasOwn(BRIDGE_VENDORS, v)) {
    if (isPrinterClass || hasPrinterKeyword(combined)) {
      return {
        include: true,
        vendor: BRIDGE_VENDORS[v],
        isBridge: true,
      };
    }
    return { include: false };
  }
  if (isPrinterClass && hasPrinterKeyword(combined)) {
    return {
      include: true,
      vendor: manufacturer || "USB Printer",
      isBridge: false,
    };
  }
  if (isPrinterClass) {
    return {
      include: true,
      vendor: manufacturer || "USB Printer",
      isBridge: true,
    };
  }
  return { include: false };
}

function parseWindowsUsbJson(jsonText) {
  if (!jsonText || !String(jsonText).trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const devices = [];
  const seen = new Set();

  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    if (row.PortName || row.DriverName) {
      const name = String(row.Name || row.DisplayName || "").trim();
      if (!name) continue;
      const key = "queue:" + name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      devices.push({
        id: key,
        transport: "queue",
        name,
        vendor: String(row.DriverName || "").trim(),
        model: String(row.Description || row.DriverName || "").trim(),
        queue: name,
        portName: String(row.PortName || "").trim(),
        driverName: String(row.DriverName || "").trim(),
        isBridge: false,
      });
      continue;
    }

    const pnpId = String(row.PNPDeviceID || row.DeviceID || "");
    const m = /VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})/.exec(pnpId);
    const vid = m ? m[1].toLowerCase() : "";
    const pid = m ? m[2].toLowerCase() : "";
    const name = String(row.FriendlyName || row.Name || "").trim();
    const manufacturer = String(row.Manufacturer || "").trim();
    const pnpClass = String(row.PNPClass || "").trim();
    const cls = classifyUsb(vid, pid, name, manufacturer, pnpClass);
    if (!cls.include) continue;
    const key = "usb:" + (vid || "0000") + ":" + (pid || "0000") + ":" + name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    devices.push({
      id: key,
      transport: "usb",
      vid,
      pid,
      name: name || `${cls.vendor} (${vid}:${pid})`,
      vendor: cls.vendor,
      model: name,
      pnpClass,
      isBridge: cls.isBridge,
    });
  }
  return devices;
}

async function readTrim(file) {
  try {
    return (await fs.readFile(file, "utf8")).trim();
  } catch {
    return "";
  }
}

async function scanLinuxSysfsUsb(sysfsDir = "/sys/bus/usb/devices") {
  let entries;
  try {
    entries = await fs.readdir(sysfsDir);
  } catch {
    return [];
  }
  const ifaceClasses = new Map();
  for (const name of entries) {
    if (!name.includes(":")) continue;
    const parent = name.split(":")[0];
    const cls = await readTrim(path.join(sysfsDir, name, "bInterfaceClass"));
    if (cls) {
      if (!ifaceClasses.has(parent)) ifaceClasses.set(parent, []);
      ifaceClasses.get(parent).push(cls);
    }
  }
  const devices = [];
  const seen = new Set();
  for (const name of entries) {
    if (name.includes(":")) continue;
    const dir = path.join(sysfsDir, name);
    const vid = (await readTrim(path.join(dir, "idVendor"))).toLowerCase();
    const pid = (await readTrim(path.join(dir, "idProduct"))).toLowerCase();
    if (!vid || !pid) continue;
    const manufacturer = await readTrim(path.join(dir, "manufacturer"));
    const product = await readTrim(path.join(dir, "product"));
    const devClass = await readTrim(path.join(dir, "bDeviceClass"));
    const classes = ifaceClasses.get(name) || [];
    const pnpClass =
      devClass === "07" || classes.includes("07") ? "07" : devClass;
    const cls = classifyUsb(vid, pid, product, manufacturer, pnpClass);
    if (!cls.include) continue;
    const displayName = product || `${cls.vendor} (${vid}:${pid})`;
    const key = `usb:${vid}:${pid}:${displayName.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    devices.push({
      id: key,
      transport: "usb",
      vid,
      pid,
      name: displayName,
      vendor: cls.vendor,
      model: product || manufacturer,
      pnpClass: pnpClass === "07" ? "Printer" : pnpClass,
      isBridge: cls.isBridge,
    });
  }
  return devices;
}

function normalizeWindowsPrinters(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const p of list) {
    if (!p || typeof p !== "object") continue;
    const name = String(p.name || p.Name || p.displayName || p.DisplayName || "").trim();
    if (!name) continue;
    out.push({
      id: "queue:" + name.toLowerCase(),
      transport: "queue",
      name,
      vendor: String(p.driverName || p.DriverName || p.description || p.Description || "").trim(),
      model: String(p.description || p.Description || name).trim(),
      queue: name,
      portName: String(p.portName || p.PortName || "").trim(),
      isBridge: false,
    });
  }
  return out;
}

function parseCupsLpstat(lpstatVOut = "", lpstatPOut = "", ppdMap = {}) {
  const devices = new Map();
  for (const line of String(lpstatVOut || "").split(/\r?\n/)) {
    const m = /^device\s+for\s+([^\s:]+):\s*(.+?)\s*$/i.exec(line.trim());
    if (!m) continue;
    const queue = m[1];
    const uri = m[2];
    const ppdText = String(ppdMap[queue] || "");
    const nickMatch = /^\*NickName:\s*"([^"]+)"/m.exec(ppdText);
    const modelMatch = /^\*ModelName:\s*"([^"]+)"/m.exec(ppdText);
    const driverDesc = (nickMatch?.[1] || modelMatch?.[1] || "").trim();
    const isGutenprint = /gutenprint|gimp-print|escp2/i.test(
      driverDesc + " " + uri + " " + queue,
    );
    const model = driverDesc || queue;
    const vendorGuess =
      (BRAND_RULES.find((r) => r.re.test(driverDesc + " " + queue + " " + uri))
        ?.controller) || "";
    devices.set(queue, {
      id: "queue:" + queue.toLowerCase(),
      transport: "queue",
      name: queue,
      vendor: vendorGuess,
      driverName: driverDesc,
      model,
      queue,
      portName: uri,
      ippUrl: "ipp://127.0.0.1:631/printers/" + encodeURIComponent(queue),
      isGutenprint,
      isBridge: false,
      sources: ["cups"],
    });
  }

  for (const line of String(lpstatPOut || "").split(/\r?\n/)) {
    const m = /^printer\s+([^\s]+)\s+(.+)$/i.exec(line.trim());
    if (!m) continue;
    const queue = m[1];
    const stateText = m[2].trim();
    if (!devices.has(queue)) {
      const ppdText = String(ppdMap[queue] || "");
      const nickMatch = /^\*NickName:\s*"([^"]+)"/m.exec(ppdText);
      const modelMatch = /^\*ModelName:\s*"([^"]+)"/m.exec(ppdText);
      const driverDesc = (nickMatch?.[1] || modelMatch?.[1] || "").trim();
      const isGutenprint = /gutenprint|gimp-print|escp2/i.test(
        driverDesc + " " + queue,
      );
      devices.set(queue, {
        id: "queue:" + queue.toLowerCase(),
        transport: "queue",
        name: queue,
        vendor:
          (BRAND_RULES.find((r) => r.re.test(driverDesc + " " + queue))
            ?.controller) || "",
        driverName: driverDesc,
        model: driverDesc || queue,
        queue,
        portName: "",
        ippUrl: "ipp://127.0.0.1:631/printers/" + encodeURIComponent(queue),
        isGutenprint,
        isBridge: false,
        sources: ["cups"],
      });
    }
    devices.get(queue).printerState = stateText;
  }

  return [...devices.values()];
}

async function scanCupsQueues({
  platform = process.platform,
  ppdDir = "/etc/cups/ppd",
} = {}) {
  if (platform === "win32") return [];
  let lpstatV = "";
  let lpstatP = "";
  try {
    const resV = await runFile("lpstat", ["-v"], { timeout: 3000 });
    lpstatV = resV.stdout || "";
  } catch {
    return [];
  }
  try {
    const resP = await runFile("lpstat", ["-p"], { timeout: 3000 });
    lpstatP = resP.stdout || "";
  } catch {
    lpstatP = "";
  }

  const parsedNames = new Set();
  for (const line of (lpstatV + "\n" + lpstatP).split(/\r?\n/)) {
    const mv = /^device\s+for\s+([^\s:]+):/i.exec(line.trim());
    if (mv) parsedNames.add(mv[1]);
    const mp = /^printer\s+([^\s]+)\s+/i.exec(line.trim());
    if (mp) parsedNames.add(mp[1]);
  }

  const ppdMap = {};
  for (const q of parsedNames) {
    if (!/^[A-Za-z0-9._-]+$/.test(q)) continue;
    const ppdPath = path.join(ppdDir, q + ".ppd");
    try {
      const fh = await fs.open(ppdPath, "r");
      try {
        const buf = Buffer.alloc(8192);
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        ppdMap[q] = buf.subarray(0, bytesRead).toString("utf8");
      } finally {
        await fh.close();
      }
    } catch {
      // PPD unreadable or absent — continue with queue info only
    }
  }

  return parseCupsLpstat(lpstatV, lpstatP, ppdMap);
}

async function scanUsb({
  platform = process.platform,
  sysfsDir = "/sys/bus/usb/devices",
  windowsPrinters = [],
} = {}) {
  let found = [];
  if (platform === "win32") {
    try {
      const ps = [
        "$usb = Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue |",
        "  Where-Object { $_.PNPDeviceID -like 'USB\\VID_*' } |",
        "  Select-Object PNPDeviceID,Name,Manufacturer,PNPClass;",
        "$prn = Get-Printer -ErrorAction SilentlyContinue |",
        "  Select-Object Name,DriverName,PortName,Comment;",
        "@($usb) + @($prn) | ConvertTo-Json -Compress -Depth 2",
      ].join(" ");
      const { stdout } = await runFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", ps],
        { timeout: 8000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      );
      found = parseWindowsUsbJson(stdout);
    } catch {
      found = [];
    }
  } else {
    if (platform === "linux") {
      found = await scanLinuxSysfsUsb(sysfsDir);
    }
    const cupsQueues = await scanCupsQueues({ platform });
    found = [...found, ...cupsQueues];
  }

  const byId = new Map();
  for (const d of found) byId.set(d.id, d);
  for (const q of normalizeWindowsPrinters(windowsPrinters)) {
    if (!byId.has(q.id)) byId.set(q.id, q);
  }
  return [...byId.values()];
}

// --- mDNS / DNS-SD (RFC 6762 / 6763) ---
function encodeDnsName(name) {
  const parts = String(name).split(".").filter(Boolean);
  const chunks = [];
  for (const label of parts) {
    const b = Buffer.from(label, "utf8");
    chunks.push(Buffer.from([b.length]), b);
  }
  chunks.push(Buffer.from([0]));
  return Buffer.concat(chunks);
}

function encodeDnsQuery(serviceNames = MDNS_SERVICES) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // ID
  header.writeUInt16BE(0, 2); // Standard query
  header.writeUInt16BE(serviceNames.length, 4); // QDCOUNT
  const questions = serviceNames.map((name) => {
    const qName = encodeDnsName(name);
    const meta = Buffer.alloc(4);
    meta.writeUInt16BE(12, 0); // QTYPE = PTR
    meta.writeUInt16BE(1, 2); // QCLASS = IN
    return Buffer.concat([qName, meta]);
  });
  return Buffer.concat([header, ...questions]);
}

function readDnsName(buf, startOffset) {
  const labels = [];
  let offset = startOffset;
  let jumped = false;
  let nextOffset = startOffset;
  const visited = new Set();

  while (offset < buf.length) {
    if (visited.has(offset)) return null; // compression loop guard
    visited.add(offset);
    const len = buf[offset];
    if (len === 0) {
      if (!jumped) nextOffset = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) return null;
      const ptr = ((len & 0x3f) << 8) | buf[offset + 1];
      if (!jumped) {
        nextOffset = offset + 2;
        jumped = true;
      }
      offset = ptr;
      continue;
    }
    if (len > 63 || offset + 1 + len > buf.length) return null;
    labels.push(buf.subarray(offset + 1, offset + 1 + len).toString("utf8"));
    offset += 1 + len;
  }
  return { name: labels.join("."), nextOffset };
}

function parseDnsPacket(buf) {
  const records = { ptr: [], srv: [], txt: [], a: [] };
  if (!Buffer.isBuffer(buf) || buf.length < 12) return records;
  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);
  const nsCount = buf.readUInt16BE(8);
  const arCount = buf.readUInt16BE(10);
  let offset = 12;

  for (let i = 0; i < qdCount; i++) {
    const q = readDnsName(buf, offset);
    if (!q || q.nextOffset + 4 > buf.length) return records;
    offset = q.nextOffset + 4;
  }

  const totalRr = anCount + nsCount + arCount;
  for (let i = 0; i < totalRr; i++) {
    const rrName = readDnsName(buf, offset);
    if (!rrName || rrName.nextOffset + 10 > buf.length) break;
    offset = rrName.nextOffset;
    const type = buf.readUInt16BE(offset);
    const rdLength = buf.readUInt16BE(offset + 8);
    const rdataStart = offset + 10;
    const rdataEnd = rdataStart + rdLength;
    if (rdataEnd > buf.length) break;

    if (type === 12) {
      // PTR
      const target = readDnsName(buf, rdataStart);
      if (target) records.ptr.push({ name: rrName.name, target: target.name });
    } else if (type === 33 && rdLength >= 6) {
      // SRV
      const port = buf.readUInt16BE(rdataStart + 4);
      const target = readDnsName(buf, rdataStart + 6);
      if (target)
        records.srv.push({ name: rrName.name, port, target: target.name });
    } else if (type === 16) {
      // TXT
      const txt = {};
      let p = rdataStart;
      while (p < rdataEnd) {
        const len = buf[p++];
        if (p + len > rdataEnd) break;
        const entry = buf.subarray(p, p + len).toString("utf8");
        p += len;
        const eq = entry.indexOf("=");
        if (eq > 0) txt[entry.slice(0, eq).toLowerCase()] = entry.slice(eq + 1);
      }
      records.txt.push({ name: rrName.name, txt });
    } else if (type === 1 && rdLength === 4) {
      // A
      const ip = [
        buf[rdataStart],
        buf[rdataStart + 1],
        buf[rdataStart + 2],
        buf[rdataStart + 3],
      ].join(".");
      records.a.push({ name: rrName.name, ip });
    }
    offset = rdataEnd;
  }
  return records;
}

function scanMdns({ timeoutMs = 1500, serviceNames = MDNS_SERVICES } = {}) {
  return new Promise((resolve) => {
    const ptrs = new Map();
    const srvs = new Map();
    const txts = new Map();
    const addrs = new Map();
    let done = false;
    let socket;

    function finish() {
      if (done) return;
      done = true;
      try {
        socket?.close();
      } catch {}
      const out = [];
      for (const [instance, service] of ptrs.entries()) {
        const srv = srvs.get(instance);
        const host = srv ? addrs.get(srv.target) : null;
        if (!host) continue;
        const txt = txts.get(instance) || {};
        const model =
          txt.ty || txt.usb_mdl || txt.product || instance.split(".")[0];
        const vendor = txt.usb_mfg || "";
        const port =
          srv.port ||
          (service.includes("_printer") ? 515 : service.includes("_ipp") ? 631 : 9100);
        const rp = String(txt.rp || "").replace(/^\/+/, "");
        const ippUrl = service.includes("_ipp")
          ? `ipp://${host}:${port}/${rp || "ipp/print"}`
          : "";
        out.push({
          id: `lan:${host}:${port}`,
          transport: "lan",
          host,
          port,
          lprQueue: txt.rp || (port === 515 ? "RAW" : ""),
          ippUrl,
          name: model || instance,
          vendor,
          model,
          service,
          txt,
          sources: ["mdns"],
        });
      }
      resolve(out);
    }

    try {
      socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    } catch {
      return resolve([]);
    }

    const timer = setTimeout(finish, timeoutMs);
    socket.on("error", () => {
      clearTimeout(timer);
      finish();
    });
    socket.on("message", (msg) => {
      const parsed = parseDnsPacket(msg);
      for (const r of parsed.ptr) {
        if (serviceNames.includes(r.name)) ptrs.set(r.target, r.name);
      }
      for (const r of parsed.srv) srvs.set(r.name, r);
      for (const r of parsed.txt) {
        txts.set(r.name, { ...(txts.get(r.name) || {}), ...r.txt });
      }
      for (const r of parsed.a) addrs.set(r.name, r.ip);
    });

    socket.bind(0, () => {
      try {
        const query = encodeDnsQuery(serviceNames);
        socket.send(query, 5353, "224.0.0.251", () => {});
      } catch {
        clearTimeout(timer);
        finish();
      }
    });
  });
}

// --- Read-Only SNMPv1 GetRequest (RFC 1157) ---
function berLen(len) {
  if (len < 128) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function berTlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), berLen(content.length), content]);
}

function berInt(val) {
  let n = val | 0;
  const bytes = [n & 0xff];
  while ((n > 0 && (bytes[0] & 0x80)) || n > 127) {
    n >>= 8;
    bytes.unshift(n & 0xff);
  }
  return berTlv(0x02, Buffer.from(bytes));
}

function berOid(oid) {
  const parts = oid.split(".").map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let n = parts[i];
    if (n === 0) {
      out.push(0);
      continue;
    }
    const enc = [];
    while (n > 0) {
      enc.unshift(n & 0x7f);
      n >>= 7;
    }
    for (let j = 0; j < enc.length - 1; j++) enc[j] |= 0x80;
    out.push(...enc);
  }
  return berTlv(0x06, Buffer.from(out));
}

function encodeSnmpGet(
  oids = Object.values(SNMP_OIDS),
  community = "public",
  requestId = 1,
) {
  const varbinds = oids.map((oid) =>
    berTlv(0x30, Buffer.concat([berOid(oid), Buffer.from([0x05, 0x00])])),
  );
  const pduBody = Buffer.concat([
    berInt(requestId),
    berInt(0), // error-status
    berInt(0), // error-index
    berTlv(0x30, Buffer.concat(varbinds)),
  ]);
  const msgBody = Buffer.concat([
    berInt(0), // SNMPv1
    berTlv(0x04, Buffer.from(community, "ascii")),
    berTlv(0xa0, pduBody), // GetRequest-PDU
  ]);
  return berTlv(0x30, msgBody);
}

function readBerTlv(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const tag = buf[offset];
  let lenByte = buf[offset + 1];
  let len = 0;
  let valStart = offset + 2;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    const count = lenByte & 0x7f;
    if (count === 0 || count > 4 || offset + 2 + count > buf.length) return null;
    for (let i = 0; i < count; i++) {
      len = (len << 8) | buf[offset + 2 + i];
    }
    valStart = offset + 2 + count;
  }
  const valEnd = valStart + len;
  if (valEnd > buf.length) return null;
  return { tag, valStart, valEnd, nextOffset: valEnd };
}

function decodeOid(buf, start, end) {
  if (start >= end) return "";
  const first = buf[start];
  const parts = [Math.floor(first / 40), first % 40];
  let i = start + 1;
  while (i < end) {
    let val = 0;
    let cont = true;
    while (cont && i < end) {
      const b = buf[i++];
      val = (val << 7) | (b & 0x7f);
      cont = (b & 0x80) !== 0;
    }
    parts.push(val);
  }
  return parts.join(".");
}

function parseSnmpResponse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 10) return null;
  const outer = readBerTlv(buf, 0);
  if (!outer || outer.tag !== 0x30) return null;
  const ver = readBerTlv(buf, outer.valStart);
  if (!ver || ver.tag !== 0x02) return null;
  const comm = readBerTlv(buf, ver.nextOffset);
  if (!comm || comm.tag !== 0x04) return null;
  const pdu = readBerTlv(buf, comm.nextOffset);
  if (!pdu || pdu.tag !== 0xa2) return null; // GetResponse-PDU
  const reqId = readBerTlv(buf, pdu.valStart);
  if (!reqId) return null;
  const errStatus = readBerTlv(buf, reqId.nextOffset);
  if (!errStatus) return null;
  const errIndex = readBerTlv(buf, errStatus.nextOffset);
  if (!errIndex) return null;
  const vbl = readBerTlv(buf, errIndex.nextOffset);
  if (!vbl || vbl.tag !== 0x30) return null;

  const result = { sysDescr: "", hrDeviceDescr: "", printerName: "" };
  let off = vbl.valStart;
  while (off < vbl.valEnd) {
    const vb = readBerTlv(buf, off);
    if (!vb || vb.tag !== 0x30) break;
    const oidTlv = readBerTlv(buf, vb.valStart);
    if (!oidTlv || oidTlv.tag !== 0x06) break;
    const valTlv = readBerTlv(buf, oidTlv.nextOffset);
    if (!valTlv) break;
    const oid = decodeOid(buf, oidTlv.valStart, oidTlv.valEnd);
    const str =
      valTlv.tag === 0x04
        ? buf.subarray(valTlv.valStart, valTlv.valEnd).toString("utf8").replace(/\0/g, "").trim()
        : "";
    if (oid === SNMP_OIDS.sysDescr && str) result.sysDescr = str;
    else if (oid === SNMP_OIDS.hrDeviceDescr && str) result.hrDeviceDescr = str;
    else if (oid === SNMP_OIDS.printerName && str) result.printerName = str;
    off = vb.nextOffset;
  }
  return result;
}

function probeSnmp(
  host,
  { port = 161, community = "public", timeoutMs = 450 } = {},
) {
  return new Promise((resolve) => {
    let done = false;
    let socket;
    function finish(val) {
      if (done) return;
      done = true;
      try {
        socket?.close();
      } catch {}
      resolve(val);
    }
    try {
      socket = dgram.createSocket("udp4");
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("error", () => {
      clearTimeout(timer);
      finish(null);
    });
    socket.on("message", (msg) => {
      clearTimeout(timer);
      finish(parseSnmpResponse(msg));
    });
    try {
      const pkt = encodeSnmpGet(Object.values(SNMP_OIDS), community, 1);
      socket.send(pkt, port, host, (err) => {
        if (err) {
          clearTimeout(timer);
          finish(null);
        }
      });
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

// --- Safe TCP Port Probing (zero bytes written) ---
function isValidIpv4(ip) {
  const parts = String(ip).split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

function parseTargetHosts(target = "") {
  const raw = String(target || "").trim();
  if (!raw) {
    const ifaces = os.networkInterfaces();
    const prefixes = [];
    for (const addrs of Object.values(ifaces)) {
      for (const a of addrs || []) {
        if (a.family !== "IPv4" || a.internal) continue;
        if (a.address.startsWith("127.") || a.address.startsWith("169.254."))
          continue;
        const octets = a.address.split(".");
        const prefix = octets.slice(0, 3).join(".");
        if (!prefixes.includes(prefix)) prefixes.push(prefix);
        if (prefixes.length >= 2) break;
      }
      if (prefixes.length >= 2) break;
    }
    const hosts = [];
    for (const prefix of prefixes) {
      for (let i = 1; i <= 254; i++) hosts.push(`${prefix}.${i}`);
    }
    return hosts;
  }
  if (isValidIpv4(raw)) return [raw];
  const cidr = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.0\/24$/.exec(raw);
  if (cidr && isValidIpv4(cidr[1] + ".0")) {
    return Array.from({ length: 254 }, (_, i) => `${cidr[1]}.${i + 1}`);
  }
  const prefix = /^(\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(raw);
  if (prefix && isValidIpv4(prefix[1] + ".0")) {
    return Array.from({ length: 254 }, (_, i) => `${prefix[1]}.${i + 1}`);
  }
  throw Error(
    "Enter an IPv4 address (192.168.1.50) or /24 subnet (192.168.1.0/24)",
  );
}

function probeTcpPort(host, port, timeoutMs = 300) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    function finish(open) {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    }
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true)); // zero bytes written!
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    try {
      socket.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

async function mapLimit(items, limit, fn) {
  const out = [];
  let idx = 0;
  const workers = Array.from(
    { length: Math.min(limit, Math.max(1, items.length)) },
    async () => {
      while (idx < items.length) {
        const i = idx++;
        out[i] = await fn(items[i]);
      }
    },
  );
  await Promise.all(workers);
  return out;
}

async function scanLan({
  target = "",
  timeoutMs = 300,
  mdnsTimeoutMs = 1200,
  snmpPort = 161,
  snmpTimeoutMs = 450,
  ports = [9100, 515, 631],
  includeLocal9100 = true,
  includeMdns = true,
  concurrency = 32,
} = {}) {
  const trimmed = String(target || "").trim();
  const isSingle = trimmed && isValidIpv4(trimmed);
  const hosts = parseTargetHosts(trimmed);

  const byKey = new Map();
  const merge = (entry) => {
    const key = `lan:${entry.host}:${entry.port}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...entry, id: key });
      return;
    }
    byKey.set(key, {
      ...existing,
      ...entry,
      name: entry.name || existing.name,
      vendor: entry.vendor || existing.vendor,
      model: entry.model || existing.model,
      lprQueue: entry.lprQueue || existing.lprQueue,
      ippUrl: entry.ippUrl || existing.ippUrl || "",
      formats: entry.formats || existing.formats || [],
      ippState: entry.ippState || existing.ippState || "",
      sources: [...new Set([...(existing.sources || []), ...(entry.sources || [])])],
    });
  };

  const jobs = [];
  if (includeLocal9100 && (!trimmed || trimmed === "127.0.0.1")) {
    jobs.push(
      probeTcpPort("127.0.0.1", 9100, timeoutMs).then((open) => {
        if (open) {
          merge({
            transport: "lan",
            host: "127.0.0.1",
            port: 9100,
            lprQueue: "",
            name: "Local OEM RAW Receiver (PrintExp / Port 9100)",
            vendor: "Hoson",
            model: "Local 127.0.0.1:9100 listener",
            sources: ["tcp-local"],
          });
        }
      }),
    );
  }

  if (includeMdns && !isSingle) {
    jobs.push(
      scanMdns({ timeoutMs: mdnsTimeoutMs }).then((found) => {
        for (const item of found) merge(item);
      }),
    );
  }

  const probes = [];
  for (const host of hosts) {
    for (const port of ports) {
      probes.push({ host, port });
    }
  }
  jobs.push(
    mapLimit(probes, concurrency, async ({ host, port }) => {
      const open = await probeTcpPort(host, port, timeoutMs);
      if (!open) return;
      if (port === 631) {
        const ippUrl = `ipp://${host}:631/ipp/print`;
        let attrs = null;
        try {
          attrs = await getPrinterAttributes(ippUrl, { timeoutMs: 1200 });
        } catch {
          attrs = null;
        }
        merge({
          transport: "lan",
          host,
          port,
          lprQueue: "",
          ippUrl: attrs?.ippUrl || ippUrl,
          name:
            attrs?.makeAndModel ||
            attrs?.name ||
            `IPP printer (${host}:631)`,
          vendor: "",
          model: attrs?.makeAndModel || "",
          formats: attrs?.formats || [],
          ippState: attrs?.state || "",
          sources: attrs?.ok ? ["tcp-631", "ipp"] : ["tcp-631"],
        });
        return;
      }
      merge({
        transport: "lan",
        host,
        port,
        lprQueue: port === 515 ? "RAW" : "",
        name: `Network printer (${host}:${port})`,
        vendor: "",
        model: "",
        sources: [port === 515 ? "tcp-515" : "tcp-9100"],
      });
    }),
  );

  await Promise.all(jobs);

  const uniqueHosts = [...new Set([...byKey.values()].map((d) => d.host))].filter(
    (h) => h !== "127.0.0.1" || snmpPort !== 161,
  );
  const snmpResults = new Map();
  await mapLimit(uniqueHosts, 16, async (host) => {
    const info = await probeSnmp(host, { port: snmpPort, timeoutMs: snmpTimeoutMs });
    if (info && (info.sysDescr || info.hrDeviceDescr || info.printerName)) {
      snmpResults.set(host, info);
    }
  });

  for (const entry of byKey.values()) {
    const info = snmpResults.get(entry.host);
    if (!info) continue;
    const desc = [info.printerName, info.hrDeviceDescr, info.sysDescr]
      .filter(Boolean)
      .join(" · ");
    entry.snmp = info;
    if (!entry.model) entry.model = info.hrDeviceDescr || info.printerName || info.sysDescr;
    if (entry.name.startsWith("Network printer (") && (info.printerName || info.hrDeviceDescr || info.sysDescr)) {
      entry.name = info.printerName || info.hrDeviceDescr || info.sysDescr;
    }
    entry.sysDescr = desc;
    if (!entry.sources.includes("snmp")) entry.sources.push("snmp");
  }

  return [...byKey.values()];
}

// --- Catalog Matcher ---
function matchMachine(device, machines = []) {
  const haystack = [
    device.name,
    device.vendor,
    device.model,
    device.sysDescr,
    device.driverName,
    device.queue,
  ]
    .filter(Boolean)
    .join(" ");

  if (device.host) {
    const exactIp = machines.find(
      (m) => m.host && m.host.trim() === device.host && m.custom,
    );
    if (exactIp) {
      return {
        machineId: exactIp.id,
        machineName: exactIp.name,
        mode: exactIp.mode,
        confidence: "high",
        reason: "Matched saved machine IP",
        candidates: [exactIp.id],
      };
    }
  }

  for (const rule of MODEL_RULES) {
    if (rule.re.test(haystack)) {
      const m = machines.find((x) => x.id === rule.id);
      if (m) {
        return {
          machineId: m.id,
          machineName: m.name,
          mode: m.mode,
          confidence: "high",
          reason: "Matched model identifier",
          candidates: [m.id],
        };
      }
    }
  }

  if (device.host === "127.0.0.1" && device.port === 9100) {
    const hoson =
      machines.find((m) => m.id === "hoson-eco-1800") ||
      machines.find((m) => m.controller === "Hoson");
    if (hoson) {
      return {
        machineId: hoson.id,
        machineName: hoson.name,
        mode: hoson.mode,
        confidence: "medium",
        reason: "Local port 9100 listener (PrintExp / OEM receiver)",
        candidates: machines
          .filter((m) => m.controller === "Hoson")
          .map((m) => m.id),
      };
    }
  }

  if (!device.isBridge) {
    for (const rule of BRAND_RULES) {
      if (rule.re.test(haystack)) {
        const candidates = machines.filter(
          (m) => m.controller === rule.controller,
        );
        if (candidates.length) {
          return {
            machineId: candidates[0].id,
            machineName: candidates[0].name,
            mode: candidates[0].mode,
            confidence: "medium",
            reason: `Matched ${rule.controller} brand`,
            candidates: candidates.map((m) => m.id),
          };
        }
      }
    }
  }

  const fallback =
    machines.find((m) => m.id === "generic-eco-1600") ||
    machines.find((m) => m.controller === "Generic") ||
    machines[0] ||
    null;

  return {
    machineId: fallback ? fallback.id : null,
    machineName: fallback ? fallback.name : "Generic",
    mode: fallback ? fallback.mode : "Eco-solvent",
    confidence: "low",
    reason: device.isBridge
      ? "Generic USB bridge chip — verify controller model"
      : "Open network printer port — confirm exact machine profile",
    candidates: fallback ? [fallback.id] : [],
  };
}

const CONF_ORDER = { high: 0, medium: 1, low: 2 };

async function discoverAll({
  usb = true,
  lan = true,
  target = "",
  windowsPrinters = [],
  machines = [],
  lanOptions = {},
  usbOptions = {},
} = {}) {
  const warnings = [];
  const tasks = [];
  if (usb) {
    tasks.push(
      scanUsb({ ...usbOptions, windowsPrinters }).catch((e) => {
        warnings.push("USB scan warning: " + e.message);
        return [];
      }),
    );
  }
  if (lan) {
    tasks.push(
      scanLan({ ...lanOptions, target }).catch((e) => {
        warnings.push("LAN scan warning: " + e.message);
        return [];
      }),
    );
  }
  const results = (await Promise.all(tasks)).flat();
  const devices = results.map((dev) => ({
    ...dev,
    match: matchMachine(dev, machines),
  }));
  devices.sort((a, b) => {
    const ca = CONF_ORDER[a.match.confidence] ?? 3;
    const cb = CONF_ORDER[b.match.confidence] ?? 3;
    if (ca !== cb) return ca - cb;
    return String(a.name).localeCompare(String(b.name));
  });
  return {
    devices,
    scannedAt: new Date().toISOString(),
    warnings,
  };
}

// --- Safe One-Click Machine Provisioning ---
const COMPANION_WIN_PATHS = {
  Roland: ["C:\\Program Files\\Roland VersaWorks", "C:\\Program Files (x86)\\Roland VersaWorks"],
  Mimaki: ["C:\\Program Files\\Mimaki", "C:\\Program Files (x86)\\Mimaki"],
  Mutoh: ["C:\\Program Files\\MUTOH", "C:\\Program Files\\Mutoh"],
  Epson: ["C:\\Program Files\\EPSON\\Epson Edge Print", "C:\\Program Files\\Epson\\Epson Edge Print PRO"],
  HP: ["C:\\Program Files\\ONYX", "C:\\Program Files\\SAi", "C:\\Program Files\\Caldera"],
  Canon: ["C:\\Program Files\\ONYX", "C:\\Program Files\\Canon"],
  Fujifilm: ["C:\\Program Files\\Caldera", "C:\\Program Files\\ColorGATE"],
  Hoson: ["C:\\Program Files\\RIIN", "C:\\PrintExp", "C:\\Hoson"],
  BYHX: ["C:\\PrinterManager", "C:\\BYHX"],
};

function slugifyId(text) {
  const clean = String(text || "device")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return (clean || "device").slice(0, 72);
}

async function detectCompanionSoftware(
  machine,
  {
    device = {},
    windowsPrinters = [],
    platform = process.platform,
    probePaths = null,
  } = {},
) {
  const ctrl = String(machine?.controller || "").trim();
  const queueNeedle = String(device.queue || machine?.windowsQueue || "")
    .trim()
    .toLowerCase();
  const modelNeedle = String(machine?.brand || ctrl || "")
    .trim()
    .toLowerCase();

  let osQueueFound = Boolean(device.queue);
  if (!osQueueFound && Array.isArray(windowsPrinters) && windowsPrinters.length) {
    osQueueFound = windowsPrinters.some((p) => {
      const pname = String(p?.name || p?.Name || "").toLowerCase();
      const drv = String(p?.driverName || p?.DriverName || "").toLowerCase();
      if (queueNeedle && pname === queueNeedle) return true;
      if (modelNeedle && modelNeedle !== "generic" && modelNeedle !== "custom") {
        if (pname.includes(modelNeedle) || drv.includes(modelNeedle)) return true;
      }
      return false;
    });
  }

  const localReceiverActive =
    device.host === "127.0.0.1" && Number(device.port) === 9100;

  let pathsToCheck = [];
  if (Array.isArray(probePaths)) {
    pathsToCheck = probePaths;
  } else if (platform === "win32" && Object.hasOwn(COMPANION_WIN_PATHS, ctrl)) {
    pathsToCheck = COMPANION_WIN_PATHS[ctrl];
  }

  const detectedPaths = [];
  for (const p of pathsToCheck) {
    try {
      await fs.access(p);
      detectedPaths.push(p);
    } catch {
      // Not present or inaccessible
    }
  }

  const companionDetected =
    detectedPaths.length > 0 || localReceiverActive || Boolean(device.isGutenprint);
  const driverPortalUrl =
    typeof machine?.driverUrl === "string" &&
    machine.driverUrl.startsWith("https://")
      ? machine.driverUrl
      : "";
  const sdkPortalUrl =
    typeof machine?.sdkUrl === "string" && machine.sdkUrl.startsWith("https://")
      ? machine.sdkUrl
      : "";
  const ippReachable = Boolean(machine?.ippUrl);
  const gutenprintDetected = Boolean(device.isGutenprint);

  return {
    osQueueFound,
    localReceiverActive,
    companionDetected,
    detectedPaths,
    driverPortalUrl,
    sdkPortalUrl,
    ippReachable,
    gutenprintDetected,
    readyForExport: true,
    readyForDirectRaw: Boolean(
      osQueueFound ||
        localReceiverActive ||
        ippReachable ||
        (device.transport === "lan" && device.host),
    ),
  };
}

async function provisionDetectedMachine(
  device,
  {
    spoolRoot,
    machines = [],
    windowsPrinters = [],
    platform = process.platform,
    probePaths = null,
  } = {},
) {
  if (!device || typeof device !== "object")
    throw Error("Invalid detected device");
  if (!spoolRoot || typeof spoolRoot !== "string")
    throw Error("Spool root directory is required");

  const { builtinMachines, validateMachine } = require("./machines.cjs");
  const pool = [...builtinMachines, ...machines.filter((m) => m?.custom)];
  const matched = matchMachine(device, pool);
  const template =
    pool.find((m) => m.id === matched.machineId) ||
    builtinMachines.find((m) => m.id === "generic-eco-1600") ||
    builtinMachines[0];
  const builtinTemplate = builtinMachines.find(
    (m) => m.id === (template?.templateId || template?.id),
  );

  const suffix = device.host
    ? `${device.host}-${device.port || 9100}`
    : device.vid && device.pid
      ? `${device.vid}-${device.pid}`
      : device.queue || device.name || "device";
  const id = slugifyId(`inst-${template?.id || "generic"}-${suffix}`);

  const baseName = String(device.name || template?.name || "Detected printer").trim();
  const displaySuffix = device.host
    ? ` (${device.host})`
    : device.vid && device.pid
      ? ` (USB ${device.vid}:${device.pid})`
      : "";
  const fullName = (
    baseName.includes(device.host || "\0") ||
    baseName.toLowerCase().includes("usb ")
      ? baseName
      : baseName + displaySuffix
  ).slice(0, 120);

  const machineDir = path.join(spoolRoot, "machines", id);
  const hotFolder = path.join(machineDir, "output");
  await fs.mkdir(hotFolder, { recursive: true });

  const usbId =
    device.vid &&
    device.pid &&
    /^[0-9a-f]{4}$/i.test(device.vid) &&
    /^[0-9a-f]{4}$/i.test(device.pid)
      ? `${device.vid}:${device.pid}`.toLowerCase()
      : "";

  const detectedTransport = ["usb", "lan", "queue"].includes(device.transport)
    ? device.transport
    : "";

  const transports = Array.isArray(template.transports)
    ? [...template.transports]
    : ["hotfolder-tiff", "hotfolder-pdf"];
  if (device.ippUrl && !transports.includes("ipp")) {
    transports.push("ipp");
  }

  const rawProfile = {
    id,
    name: fullName,
    brand: device.vendor || template.brand,
    controller: template.controller,
    mode: template.mode,
    width: template.width,
    bed: template.bed,
    media: template.media,
    dpis: template.dpis,
    defaultDpi: template.defaultDpi,
    inkConfig: template.inkConfig,
    white: template.white,
    gloss: template.gloss,
    mirror: template.mirror,
    passes: template.passes,
    defaultOrder: template.defaultOrder,
    spotNames: template.spotNames,
    spotPolarity: template.spotPolarity,
    transports,
    ripSoftware: template.ripSoftware,
    notes: template.notes,
    // Strictly pull driverUrl and sdkUrl from verified built-in template, never untrusted device fields.
    driverUrl: builtinTemplate ? builtinTemplate.driverUrl || "" : "",
    sdkUrl: builtinTemplate ? builtinTemplate.sdkUrl || "" : "",
    verificationStatus: builtinTemplate
      ? builtinTemplate.verificationStatus || "vendor-supplied"
      : "custom",
    host: device.host || "",
    port: device.port || template.port || 9100,
    lprQueue: device.lprQueue || template.lprQueue || "",
    ippUrl: device.ippUrl || "",
    hotFolder,
    windowsQueue: device.queue || "",
    detectedTransport,
    usbId,
    templateId: builtinTemplate?.id || template?.id || "",
    custom: true,
  };

  const machine = validateMachine(rawProfile);
  const readiness = await detectCompanionSoftware(machine, {
    device,
    windowsPrinters,
    platform,
    probePaths,
  });

  const installedAt = new Date().toISOString();
  const setupFile = path.join(machineDir, "machine-setup.json");
  const setupDoc = {
    installedAt,
    machine,
    detectedDevice: {
      transport: detectedTransport,
      name: device.name || "",
      host: device.host || "",
      port: device.port || null,
      lprQueue: device.lprQueue || "",
      ippUrl: device.ippUrl || "",
      queue: device.queue || "",
      vid: device.vid || "",
      pid: device.pid || "",
      model: device.model || "",
      isGutenprint: Boolean(device.isGutenprint),
    },
    match: matched,
    readiness,
  };
  await fs.writeFile(setupFile, JSON.stringify(setupDoc, null, 2) + "\n", "utf8");

  const readmeLines = [
    "Omega RIP & Print Pro — Installed Machine Summary",
    "=================================================",
    `Machine: ${machine.name}`,
    `Profile ID: ${machine.id}`,
    `Workflow: ${machine.mode} (${machine.width}mm${machine.bed ? " × " + machine.bed + "mm bed" : " roll"})`,
    `Spot channels: White="${machine.spotNames.White}", Varnish="${machine.spotNames.Varnish}" (${machine.spotPolarity})`,
    `Companion RIP: ${machine.ripSoftware}`,
    `Output / Hot Folder: ${hotFolder}`,
    machine.ippUrl ? `IPP / CUPS URL: ${machine.ippUrl}` : "",
    readiness.driverPortalUrl
      ? `Official driver portal: ${readiness.driverPortalUrl}`
      : "Official driver portal: Vendor-supplied (contact machine supplier)",
    readiness.sdkPortalUrl ? `Official SDK / adapter portal: ${readiness.sdkPortalUrl}` : "",
    "",
    "Next Steps:",
    "1. Point your OEM RIP hot folder (e.g. VersaWorks, RasterLink, RIIN, ONYX) at the Output folder above, OR use Send to RIP (Hot folder or IPP/CUPS).",
    "2. Keep Windows driver signature enforcement ON and install only signed vendor drivers.",
    "3. Test a 100 mm calibration print and verify spot channels before production.",
  ].filter(Boolean);
  await fs.writeFile(
    path.join(machineDir, "README-SETUP.txt"),
    readmeLines.join("\n") + "\n",
    "utf8",
  );

  const steps = [
    { ok: true, label: `Saved machine profile "${machine.name}"` },
    { ok: true, label: `Created hot folder: ${hotFolder}` },
    { ok: true, label: `Wrote machine-setup.json & README-SETUP.txt` },
    readiness.osQueueFound
      ? { ok: true, label: "Matched installed OS printer queue" }
      : { ok: false, label: "No matching OS printer queue found (export ready)" },
    readiness.ippReachable
      ? { ok: true, label: `Configured IPP endpoint: ${machine.ippUrl}` }
      : null,
    readiness.companionDetected
      ? {
          ok: true,
          label: readiness.gutenprintDetected
            ? "Detected CUPS / Gutenprint open-source driver queue"
            : readiness.localReceiverActive
              ? "Detected active local 127.0.0.1:9100 receiver"
              : "Detected companion OEM RIP installation",
        }
      : {
          ok: false,
          label: readiness.driverPortalUrl
            ? "Companion OEM RIP not detected — use Official driver link to install signed vendor software"
            : "Companion OEM software not detected — obtain signed driver from machine supplier",
        },
  ].filter(Boolean);

  return { machine, hotFolder, setupFile, readiness, steps };
}

module.exports = {
  USB_VENDORS,
  parseWindowsUsbJson,
  scanLinuxSysfsUsb,
  parseCupsLpstat,
  scanCupsQueues,
  scanUsb,
  encodeDnsQuery,
  parseDnsPacket,
  scanMdns,
  encodeSnmpGet,
  parseSnmpResponse,
  probeSnmp,
  parseTargetHosts,
  probeTcpPort,
  scanLan,
  matchMachine,
  discoverAll,
  slugifyId,
  detectCompanionSoftware,
  provisionDetectedMachine,
};
