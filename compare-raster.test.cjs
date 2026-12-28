const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { shape } = require("./raster.cjs");
const { compare } = require("./compare-raster.cjs");
test("compare full files and locate plane, drop, padding and header differences", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "compare-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const a = path.join(dir, "a"),
    b = path.join(dir, "b");
  const fmt = shape(5, 22000, 720, 1440, 6, 8);
  const data = Buffer.alloc(fmt.bytes);
  fmt.header.copy(data);
  await fs.writeFile(a, data);
  async function check(buffer = data) {
    await fs.writeFile(b, buffer);
    return compare(a, b);
  }
  assert.equal((await check()).equal, true);
  const byte = data.length - 16;
  data[byte] = 0x0c;
  assert.deepEqual((await check()).firstDifference, {
    byte,
    row: 21999,
    plane: 4,
    x: 2,
    padding: false,
    omega: 0,
    reference: 3,
  });
  data[byte] = 0;
  data[byte + 1] = 1;
  assert.equal((await check()).firstDifference.padding, true);
  data[36] = 4;
  assert.deepEqual((await check()).differences.passes, {
    omega: 8,
    reference: 4,
  });
  assert.equal(
    (await check(data.subarray(0, 48))).differences.bytes.reference,
    48,
  );
  await assert.rejects(check(data.subarray(0, 47)), /EOF/);
  await assert.rejects(compare(b, a), /EOF/);
});
