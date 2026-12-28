// Offline differential test for the experimental 0x5555 layout.
const fs = require("node:fs/promises");
const { shape } = require("./raster.cjs");
const fields = [
  "signature",
  "xDpi",
  "yDpi",
  "stride",
  "height",
  "width",
  "reserved24",
  "planes",
  "bits",
  "passes",
  "reserved40",
  "reserved44",
];

async function read(handle, buffer, offset) {
  let n = 0;
  while (n < buffer.length) {
    const { bytesRead } = await handle.read(
      buffer,
      n,
      buffer.length - n,
      offset + n,
    );
    if (!bytesRead) throw Error("Unexpected EOF at byte " + (offset + n));
    n += bytesRead;
  }
  return buffer;
}

async function compare(nativePath, referencePath) {
  const handles = [];
  try {
    for (const file of [nativePath, referencePath]) {
      if (!(await fs.stat(file)).isFile())
        throw Error("Expected regular files");
      handles.push(await fs.open(file, "r"));
    }
    const [a, b] = await Promise.all(
      handles.map((h) => read(h, Buffer.alloc(48), 0)),
    );
    const header = Object.fromEntries(
      fields.map((key, i) => [key, a.readUInt32LE(i * 4)]),
    );
    const { width, height, xDpi, yDpi, planes, passes, stride } = header;
    const format = shape(width, height, xDpi, yDpi, planes, passes);
    if (!format.header.equals(a))
      throw Error("First file must use Omega's 0x5555 layout");
    const lengths = await Promise.all(
      handles.map(async (h) => (await h.stat()).size),
    );
    if (lengths[0] !== format.bytes) throw Error("Invalid Omega file length");
    const differences = {};
    fields.forEach((key, i) => {
      const reference = b.readUInt32LE(i * 4);
      if (header[key] !== reference)
        differences[key] = { omega: header[key], reference };
    });
    if (lengths[1] !== format.bytes)
      differences.bytes = { omega: format.bytes, reference: lengths[1] };
    if (Object.keys(differences).length) return { equal: false, differences };
    const buffers = handles.map(() => Buffer.alloc(1024 * 1024));
    for (let pos = 48; pos < format.bytes; pos += buffers[0].length) {
      const [left, right] = await Promise.all(
        handles.map((h, i) =>
          read(h, buffers[i].subarray(0, format.bytes - pos), pos),
        ),
      );
      if (left.equals(right)) continue;
      let i = 0;
      while (left[i] === right[i]) i++;
      const byte = pos + i,
        offset = byte - 48,
        line = Math.floor(offset / stride);
      const pair = Math.floor((Math.clz32(left[i] ^ right[i]) - 24) / 2);
      const x = (offset % stride) * 4 + pair;
      const level = (v) => (v >> (6 - 2 * pair)) & 3;
      return {
        equal: false,
        firstDifference: {
          byte,
          row: Math.floor(line / planes),
          plane: line % planes,
          x,
          padding: x >= width,
          omega: level(left[i]),
          reference: level(right[i]),
        },
      };
    }
    return { equal: true, bytes: format.bytes, header };
  } finally {
    await Promise.all(handles.map((h) => h.close()));
  }
}
module.exports = { compare };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    console.error("Usage: node compare-raster.cjs panel.raster reference.prt");
    process.exitCode = 2;
  } else
    compare(...args)
      .then((result) => {
        console.log(JSON.stringify(result, null, 2));
        if (!result.equal) process.exitCode = 1;
      })
      .catch((e) => {
        console.error(e.message);
        process.exitCode = 2;
      });
}
