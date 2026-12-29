const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const dgram = require("node:dgram");
const { once } = require("node:events");
const {
  parseWindowsUsbJson,
  scanLinuxSysfsUsb,
  encodeDnsQuery,
  parseDnsPacket,
  encodeSnmpGet,
  parseSnmpResponse,
  probeSnmp,
  parseTargetHosts,
  scanLan,
  matchMachine,
  discoverAll,
} = require("./discover.cjs");
const { builtinMachines } = require("./machines.cjs");

function writeSysfsDev(root, name, { vid, pid, manufacturer = "", product = "", devClass = "00", ifaceClass = "" }) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "idVendor"), vid + "\n");
  fs.writeFileSync(path.join(dir, "idProduct"), pid + "\n");
  if (manufacturer) fs.writeFileSync(path.join(dir, "manufacturer"), manufacturer + "\n");
  if (product) fs.writeFileSync(path.join(dir, "product"), product + "\n");
  fs.writeFileSync(path.join(dir, "bDeviceClass"), devClass + "\n");
  if (ifaceClass) {
    const idir = path.join(root, `${name}:1.0`);
    fs.mkdirSync(idir, { recursive: true });
    fs.writeFileSync(path.join(idir, "bInterfaceClass"), ifaceClass + "\n");
  }
}

test("scanLinuxSysfsUsb detects known printers and ignores non-printer USB devices", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "omega-usb-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeSysfsDev(root, "1-1", { vid: "0b08", pid: "0042", manufacturer: "Roland", product: "TrueVIS VG3-640", ifaceClass: "07" });
  writeSysfsDev(root, "1-2", { vid: "04b8", pid: "0e01", manufacturer: "EPSON", product: "SC-S80600", ifaceClass: "07" });
  writeSysfsDev(root, "1-3", { vid: "0e1b", pid: "1234", manufacturer: "Mimaki", product: "JFX200-2513 EX", ifaceClass: "07" });
  writeSysfsDev(root, "1-4", { vid: "04b4", pid: "8613", manufacturer: "Cypress", product: "Generic USB Hub", ifaceClass: "09" });
  writeSysfsDev(root, "1-5", { vid: "1d6b", pid: "0002", manufacturer: "Linux", product: "xHCI Host Controller", devClass: "09" });

  const found = await scanLinuxSysfsUsb(root);
  assert.equal(found.length, 3);
  const roland = found.find((d) => d.vid === "0b08");
  assert.ok(roland);
  assert.equal(roland.vendor, "Roland");
  assert.equal(matchMachine(roland, builtinMachines).machineId, "roland-truevis-vg3-640");
  assert.equal(matchMachine(roland, builtinMachines).confidence, "high");
});

test("parseWindowsUsbJson extracts USB VID/PID printers and OS printer queues", () => {
  const sample = JSON.stringify([
    {
      PNPDeviceID: "USB\\VID_04B8&PID_0E15\\123456",
      Name: "EPSON SureColor F9470",
      Manufacturer: "EPSON",
      PNPClass: "USBPrint",
    },
    {
      PNPDeviceID: "USB\\VID_046D&PID_C52B\\0001",
      Name: "Logitech USB Receiver",
      Manufacturer: "Logitech",
      PNPClass: "HIDClass",
    },
    {
      Name: "Roland VersaWorks VG3-640",
      DriverName: "Roland VersaWorks",
      PortName: "TCP_192.168.1.55",
      Comment: "Shop roll printer",
    },
  ]);
  const found = parseWindowsUsbJson(sample);
  assert.equal(found.length, 2);
  const usb = found.find((d) => d.transport === "usb");
  assert.equal(usb.vid, "04b8");
  assert.equal(usb.pid, "0e15");
  assert.equal(matchMachine(usb, builtinMachines).machineId, "epson-surecolor-f9470-f10070");
  const queue = found.find((d) => d.transport === "queue");
  assert.equal(queue.queue, "Roland VersaWorks VG3-640");
  assert.equal(matchMachine(queue, builtinMachines).machineId, "roland-truevis-vg3-640");
});

test("encodeDnsQuery and parseDnsPacket decode compressed PTR/SRV/TXT/A records", () => {
  const q = encodeDnsQuery(["_pdl-datastream._tcp.local"]);
  assert.equal(q.readUInt16BE(4), 1);

  function encName(name) {
    return Buffer.concat([
      ...name.split(".").map((s) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s)])),
      Buffer.from([0]),
    ]);
  }
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8400, 2); // response
  header.writeUInt16BE(1, 6); // 1 answer
  header.writeUInt16BE(3, 10); // 3 additional

  const serviceName = encName("_pdl-datastream._tcp.local");
  const instName = encName("Mimaki JFX200._pdl-datastream._tcp.local");
  const hostName = encName("jfx200.local");

  const ptrRr = Buffer.concat([
    serviceName,
    Buffer.from([0, 12, 0, 1, 0, 0, 0, 120]),
    Buffer.from([(instName.length >> 8) & 0xff, instName.length & 0xff]),
    instName,
  ]);
  const srvRdata = Buffer.concat([Buffer.from([0, 0, 0, 0, 0x23, 0x8c]), hostName]); // port 9100
  const srvRr = Buffer.concat([
    instName,
    Buffer.from([0, 33, 0, 1, 0, 0, 0, 120]),
    Buffer.from([(srvRdata.length >> 8) & 0xff, srvRdata.length & 0xff]),
    srvRdata,
  ]);
  const txtParts = ["ty=Mimaki JFX200-2513 EX", "rp=RAW"].map((s) =>
    Buffer.concat([Buffer.from([s.length]), Buffer.from(s)]),
  );
  const txtRdata = Buffer.concat(txtParts);
  const txtRr = Buffer.concat([
    instName,
    Buffer.from([0, 16, 0, 1, 0, 0, 0, 120]),
    Buffer.from([(txtRdata.length >> 8) & 0xff, txtRdata.length & 0xff]),
    txtRdata,
  ]);
  const aRr = Buffer.concat([
    hostName,
    Buffer.from([0, 1, 0, 1, 0, 0, 0, 120, 0, 4, 192, 168, 1, 77]),
  ]);

  const parsed = parseDnsPacket(Buffer.concat([header, ptrRr, srvRr, txtRr, aRr]));
  assert.equal(parsed.ptr[0].target, "Mimaki JFX200._pdl-datastream._tcp.local");
  assert.equal(parsed.srv[0].port, 9100);
  assert.equal(parsed.txt[0].txt.ty, "Mimaki JFX200-2513 EX");
  assert.equal(parsed.txt[0].txt.rp, "RAW");
  assert.equal(parsed.a[0].ip, "192.168.1.77");
});

function buildMockSnmpResponse(sysDescr) {
  function len(n) {
    return Buffer.from([n]);
  }
  function tlv(tag, body) {
    return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
  }
  // OID 1.3.6.1.2.1.1.1.0 -> 2b 06 01 02 01 01 01 00
  const oid = tlv(0x06, Buffer.from([0x2b, 0x06, 0x01, 0x02, 0x01, 0x01, 0x01, 0x00]));
  const val = tlv(0x04, Buffer.from(sysDescr, "utf8"));
  const vb = tlv(0x30, Buffer.concat([oid, val]));
  const vbl = tlv(0x30, vb);
  const pdu = tlv(
    0xa2,
    Buffer.concat([
      tlv(0x02, Buffer.from([1])),
      tlv(0x02, Buffer.from([0])),
      tlv(0x02, Buffer.from([0])),
      vbl,
    ]),
  );
  return tlv(
    0x30,
    Buffer.concat([
      tlv(0x02, Buffer.from([0])),
      tlv(0x04, Buffer.from("public", "ascii")),
      pdu,
    ]),
  );
}

test("SNMPv1 encode/decode and live scanLan writes ZERO bytes to raw TCP port", async (t) => {
  const req = encodeSnmpGet();
  assert.equal(req[0], 0x30);
  const mockResp = buildMockSnmpResponse("EPSON SC-S80600");
  assert.equal(parseSnmpResponse(mockResp).sysDescr, "EPSON SC-S80600");

  let receivedBytes = 0;
  const tcpServer = net.createServer((sock) => {
    sock.on("data", (chunk) => {
      receivedBytes += chunk.length;
    });
  });
  const udpServer = dgram.createSocket("udp4");
  udpServer.on("message", (_msg, rinfo) => {
    udpServer.send(mockResp, rinfo.port, rinfo.address);
  });

  t.after(() => {
    tcpServer.close();
    udpServer.close();
  });

  tcpServer.listen(0, "127.0.0.1");
  await once(tcpServer, "listening");
  udpServer.bind(0, "127.0.0.1");
  await once(udpServer, "listening");

  const snmpInfo = await probeSnmp("127.0.0.1", {
    port: udpServer.address().port,
    timeoutMs: 500,
  });
  assert.equal(snmpInfo.sysDescr, "EPSON SC-S80600");

  const devices = await scanLan({
    target: "127.0.0.1",
    ports: [tcpServer.address().port],
    snmpPort: udpServer.address().port,
    includeLocal9100: false,
    includeMdns: false,
    timeoutMs: 300,
  });
  assert.equal(receivedBytes, 0, "TCP probe must NEVER send bytes to raw print port");
  assert.equal(devices.length, 1);
  assert.equal(devices[0].host, "127.0.0.1");
  const matched = matchMachine(devices[0], builtinMachines);
  assert.equal(matched.machineId, "epson-surecolor-s80600");
  assert.equal(matched.confidence, "high");
});

test("parseTargetHosts validates IPv4, /24 CIDR, 3-octet prefix, and rejects invalid inputs", () => {
  assert.deepEqual(parseTargetHosts("192.168.1.50"), ["192.168.1.50"]);
  const cidr = parseTargetHosts("192.168.1.0/24");
  assert.equal(cidr.length, 254);
  assert.equal(cidr[0], "192.168.1.1");
  assert.equal(cidr[253], "192.168.1.254");
  assert.equal(parseTargetHosts("10.0.0").length, 254);
  assert.throws(() => parseTargetHosts("999.1.1.1"));
  assert.throws(() => parseTargetHosts("not-an-ip"));
  assert.throws(() => parseTargetHosts("192.168.0.0/16"));
});

test("matchMachine handles custom IP match, local 9100, and unknown host fallback", async () => {
  const custom = [
    {
      id: "shop-uv-1",
      name: "Shop Flatbed",
      controller: "Canon",
      mode: "UV",
      host: "192.168.1.88",
      custom: true,
    },
    ...builtinMachines,
  ];
  const ipMatch = matchMachine({ transport: "lan", host: "192.168.1.88", port: 9100, name: "Printer" }, custom);
  assert.equal(ipMatch.machineId, "shop-uv-1");
  assert.equal(ipMatch.confidence, "high");

  const localMatch = matchMachine({ transport: "lan", host: "127.0.0.1", port: 9100, name: "Local" }, custom);
  assert.equal(localMatch.confidence, "medium");

  const unknownMatch = matchMachine({ transport: "lan", host: "10.0.0.42", port: 9100, name: "Unknown" }, custom);
  assert.equal(unknownMatch.confidence, "low");

  const res = await discoverAll({
    usb: false,
    lan: false,
    machines: builtinMachines,
  });
  assert.deepEqual(res.devices, []);
  assert.ok(res.scannedAt);
});

test("provisionDetectedMachine is idempotent, creates hot folder/docs, and verifies readiness", async (t) => {
  const { provisionDetectedMachine } = require("./discover.cjs");
  const { validateMachine, BUILTIN_DRIVER_URLS } = require("./machines.cjs");
  const spool = fs.mkdtempSync(path.join(os.tmpdir(), "omega-inst-"));
  t.after(() => fs.rmSync(spool, { recursive: true, force: true }));

  const lanEpson = {
    transport: "lan",
    host: "192.168.1.50",
    port: 9100,
    name: "EPSON SC-S80600",
    vendor: "Epson",
    model: "SC-S80600",
    driverUrl: "https://evil.example.com/fake-driver.exe",
  };
  const first = await provisionDetectedMachine(lanEpson, {
    spoolRoot: spool,
    machines: builtinMachines,
    windowsPrinters: [],
    probePaths: [],
  });
  const second = await provisionDetectedMachine(lanEpson, {
    spoolRoot: spool,
    machines: builtinMachines,
    windowsPrinters: [],
    probePaths: [],
  });

  assert.equal(first.machine.id, second.machine.id, "Repeated install must be idempotent");
  assert.match(first.machine.id, /^inst-/);
  assert.ok(fs.existsSync(first.hotFolder));
  assert.ok(fs.existsSync(first.setupFile));
  assert.ok(fs.existsSync(path.join(path.dirname(first.hotFolder), "README-SETUP.txt")));
  assert.equal(first.readiness.readyForExport, true);
  assert.equal(first.readiness.readyForDirectRaw, true);
  assert.equal(first.readiness.companionDetected, false);
  assert.ok(
    BUILTIN_DRIVER_URLS.has(first.readiness.driverPortalUrl),
    "Must use verified built-in driverUrl, ignoring untrusted device driverUrl",
  );
  assert.ok(!first.machine.driverUrl.includes("evil.example.com"));

  // USB Roland with companion path present vs absent
  const fakeRipDir = path.join(spool, "fake-versaworks");
  fs.mkdirSync(fakeRipDir);
  const usbRoland = {
    transport: "usb",
    vid: "0b08",
    pid: "0042",
    name: "Roland VersaUV LEF2-300",
    vendor: "Roland",
    model: "LEF2-300",
  };
  const rolandPresent = await provisionDetectedMachine(usbRoland, {
    spoolRoot: spool,
    machines: builtinMachines,
    probePaths: [fakeRipDir],
  });
  assert.equal(rolandPresent.machine.usbId, "0b08:0042");
  assert.equal(rolandPresent.machine.spotNames.White, "RDG_WHITE");
  assert.equal(rolandPresent.machine.spotNames.Varnish, "RDG_GLOSS");
  assert.equal(rolandPresent.readiness.companionDetected, true);

  const rolandAbsent = await provisionDetectedMachine(usbRoland, {
    spoolRoot: spool,
    machines: builtinMachines,
    probePaths: [path.join(spool, "missing-dir")],
  });
  assert.equal(rolandAbsent.readiness.companionDetected, false);

  // Canon Arizona 1300 preserves Spot1/Spot2 in machine-setup.json
  const canonRes = await provisionDetectedMachine(
    {
      transport: "lan",
      host: "192.168.1.90",
      port: 515,
      lprQueue: "RAW",
      name: "Canon Arizona 1300",
      vendor: "Canon",
      model: "Arizona 1360",
    },
    { spoolRoot: spool, machines: builtinMachines, probePaths: [] },
  );
  const doc = JSON.parse(fs.readFileSync(canonRes.setupFile, "utf8"));
  assert.equal(doc.machine.spotNames.White, "Spot1");
  assert.equal(doc.machine.spotNames.Varnish, "Spot2");
  assert.equal(doc.machine.lprQueue, "RAW");

  // Validate usbId rules
  assert.equal(
    validateMachine({
      id: "usb-ok-1",
      name: "USB Test",
      mode: "Flex",
      width: 1000,
      usbId: "0B08:0042",
    }).usbId,
    "0b08:0042",
  );
  assert.throws(() =>
    validateMachine({
      id: "usb-bad-1",
      name: "USB Bad",
      mode: "Flex",
      width: 1000,
      usbId: "invalid-usb",
    }),
  );
});

test("parseCupsLpstat detects Gutenprint queues and provisionDetectedMachine propagates ippUrl and sdkUrl", async (t) => {
  const { parseCupsLpstat, provisionDetectedMachine } = require("./discover.cjs");
  const { BUILTIN_SDK_URLS } = require("./machines.cjs");
  const spool = fs.mkdtempSync(path.join(os.tmpdir(), "omega-cups-"));
  t.after(() => fs.rmSync(spool, { recursive: true, force: true }));

  const lpstatV = [
    "device for Epson_7900: usb://EPSON/Stylus%20Pro%207900",
    "device for Office_Jet: ipp://192.168.1.25/ipp/print",
  ].join("\n");
  const lpstatP = "printer Epson_7900 is idle. enabled since Mon Dec 28\n";
  const ppdMap = {
    Epson_7900: '*ModelName: "Epson Stylus Pro 7900"\n*NickName: "Epson Stylus Pro 7900 - CUPS+Gutenprint v5.3.4"\n',
  };

  const queues = parseCupsLpstat(lpstatV, lpstatP, ppdMap);
  assert.equal(queues.length, 2);
  const epsonQ = queues.find((q) => q.queue === "Epson_7900");
  assert.equal(epsonQ.isGutenprint, true);
  assert.equal(epsonQ.ippUrl, "ipp://127.0.0.1:631/printers/Epson_7900");
  assert.equal(epsonQ.vendor, "Epson");
  assert.match(epsonQ.printerState, /idle/);

  const officeQ = queues.find((q) => q.queue === "Office_Jet");
  assert.equal(officeQ.isGutenprint, false);

  const provisioned = await provisionDetectedMachine(epsonQ, {
    spoolRoot: spool,
    machines: builtinMachines,
    probePaths: [],
  });
  assert.equal(provisioned.machine.ippUrl, "ipp://127.0.0.1:631/printers/Epson_7900");
  assert.ok(provisioned.machine.transports.includes("ipp"));
  assert.equal(provisioned.readiness.gutenprintDetected, true);
  assert.equal(provisioned.readiness.ippReachable, true);
  assert.ok(BUILTIN_SDK_URLS.has(provisioned.readiness.sdkPortalUrl));
});

