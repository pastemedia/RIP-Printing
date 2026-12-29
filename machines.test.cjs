const test = require("node:test");
const assert = require("node:assert/strict");
const {
  builtinMachines,
  validateMachine,
  listMachines,
  getMachine,
} = require("./machines.cjs");
const { modes } = require("./layout.js");

test("every built-in machine profile validates and all 5 modes are covered", () => {
  assert.ok(builtinMachines.length >= 25);
  const seenIds = new Set();
  const seenModes = new Set();
  for (const raw of builtinMachines) {
    assert.ok(!seenIds.has(raw.id), "Duplicate machine ID: " + raw.id);
    seenIds.add(raw.id);
    const valid = validateMachine(raw);
    seenModes.add(valid.mode);
    if (valid.mode === "UV") assert.ok(valid.bed > 0);
    if (valid.mode === "Sublimation") assert.equal(valid.mirror, true);
  }
  for (const mode of Object.keys(modes)) {
    assert.ok(seenModes.has(mode), "Missing machines for mode: " + mode);
    const filtered = listMachines([], mode);
    assert.ok(filtered.length >= 3, "Expected >=3 machines for " + mode);
  }
  const roland = getMachine("roland-versauv-lef2-300");
  assert.equal(roland.spotNames.White, "RDG_WHITE");
  assert.equal(roland.spotNames.Varnish, "RDG_GLOSS");

  const canon = getMachine("canon-arizona-1300");
  assert.equal(canon.spotNames.White, "Spot1");
  assert.equal(canon.spotNames.Varnish, "Spot2");
  assert.ok(canon.driverUrl.startsWith("https://"));

  const verifiedControllers = new Set([
    "Roland",
    "Mimaki",
    "Mutoh",
    "Epson",
    "HP",
    "Canon",
    "Fujifilm",
    "Hoson",
    "BYHX",
  ]);
  for (const m of builtinMachines) {
    if (verifiedControllers.has(m.controller)) {
      assert.equal(
        m.verificationStatus,
        "verified-rip-bridge",
        "Expected verified-rip-bridge for " + m.id,
      );
      assert.ok(
        m.driverUrl.startsWith("https://"),
        "Expected HTTPS driverUrl for " + m.id,
      );
    } else {
      assert.equal(
        m.verificationStatus,
        "vendor-supplied",
        "Expected vendor-supplied for " + m.id,
      );
      assert.equal(m.driverUrl, "");
    }
  }
});

test("custom machine validation fails closed on invalid inputs", () => {
  const valid = validateMachine({
    id: "custom-test-1",
    name: "Shop UV 6090",
    mode: "UV",
    width: 600,
    bed: 900,
    defaultDpi: 600,
    white: true,
    gloss: true,
    spotNames: { White: "Spot_W", Varnish: "Spot_V" },
    host: "192.168.1.50",
    port: 9100,
    lprQueue: "RAW",
  });
  assert.equal(valid.white, true);
  assert.equal(valid.spotNames.White, "Spot_W");
  assert.equal(listMachines([valid], "UV").some((m) => m.id === "custom-test-1"), true);

  for (const bad of [
    { id: "bad id!", name: "X", mode: "Flex", width: 1000 },
    { id: "ok-1", name: "", mode: "Flex", width: 1000 },
    { id: "ok-2", name: "X", mode: "Laser", width: 1000 },
    { id: "ok-3", name: "X", mode: "UV", width: 1000, bed: 0 },
    { id: "ok-4", name: "X", mode: "Flex", width: 5 },
    { id: "ok-5", name: "X", mode: "Flex", width: 1000, port: 70000 },
    { id: "ok-6", name: "X", mode: "Flex", width: 1000, spotNames: { White: "bad name/x" } },
    { id: "ok-7", name: "X", mode: "Flex", width: 1000, host: "1.2.3.4;rm" },
    { id: "ok-8", name: "X", mode: "Flex", width: 1000, driverUrl: "http://example.com/driver" },
    { id: "ok-9", name: "X", mode: "Flex", width: 1000, driverUrl: "javascript:alert(1)" },
    { id: "ok-10", name: "X", mode: "Flex", width: 1000, verificationStatus: "unknown" },
    { id: "ok-11", name: "X", mode: "Flex", width: 1000, ippUrl: "ftp://bad/ipp" },
    { id: "ok-12", name: "X", mode: "Flex", width: 1000, sdkUrl: "http://insecure.example/sdk" },
  ]) {
    assert.throws(() => validateMachine(bad));
  }
});

test("Gutenprint profile, IPP transport, and BUILTIN_SDK_URLS validate cleanly", () => {
  const { BUILTIN_SDK_URLS } = require("./machines.cjs");
  const gp = getMachine("epson-gutenprint-escp2-wide");
  assert.ok(gp);
  assert.equal(gp.controller, "Epson");
  assert.equal(gp.mode, "Sublimation");
  assert.equal(gp.mirror, true);
  assert.ok(gp.transports.includes("ipp"));
  assert.equal(gp.driverUrl, "https://gimp-print.sourceforge.io/");
  assert.ok(BUILTIN_SDK_URLS.has("https://mimaki.com/download/sdk/"));
  assert.ok(BUILTIN_SDK_URLS.has("https://gimp-print.sourceforge.io/"));
  assert.ok(BUILTIN_SDK_URLS.has("https://en.hosonsoft.com/service/"));
  assert.ok(BUILTIN_SDK_URLS.has("https://en.byhx-china.com/down/class/"));
  assert.ok(
    BUILTIN_SDK_URLS.has(
      "https://www.meteorinkjet.com/products-services/software/scanengine-sdk/",
    ),
  );

  const v = validateMachine({
    id: "ipp-ok-1",
    name: "IPP Machine",
    mode: "Sublimation",
    width: 1118,
    mirror: true,
    transports: ["ipp"],
    ippUrl: "ipp://192.168.1.50/printers/Pro",
    sdkUrl: "https://mimaki.com/download/sdk/",
  });
  assert.equal(v.ippUrl, "ipp://192.168.1.50:631/printers/Pro");
  assert.equal(v.sdkUrl, "https://mimaki.com/download/sdk/");
});

