// Compare the reference header and every packed byte without submitting a job.
const { shape, packRow } = require("./raster.cjs");
const assert = require("node:assert/strict");
const format = shape(7370, 18073, 720, 1440, 6, 8);
async function check() {
  let left = Buffer.alloc(0),
    row = -1;
  const unpacked = Buffer.alloc(7370),
    packed = Buffer.alloc(format.stride);
  for await (const chunk of process.stdin) {
    const data = Buffer.concat([left, chunk]);
    let i = 0;
    if (row < 0 && data.length >= 48) {
      assert.deepEqual(data.subarray(0, 48), format.header);
      row = 0;
      i = 48;
    }
    if (row >= 0)
      while (i + format.stride <= data.length) {
        const line = data.subarray(i, i + format.stride);
        for (let x = 0; x < 7370; x++)
          unpacked[x] = 85 * ((line[x >> 2] >> (6 - 2 * (x & 3))) & 3);
        packed.fill(0);
        packRow(packed, 0, unpacked, 0, 7370, Math.floor(row / 6), row % 6);
        assert.ok(line.equals(packed), "Mismatch at plane row " + row);
        row++;
        i += format.stride;
      }
    left = data.subarray(i);
  }
  assert.equal(row, 18073 * 6);
  assert.equal(left.length, 0);
  console.log("Matched", format.bytes, "bytes including header and padding");
}
check().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
