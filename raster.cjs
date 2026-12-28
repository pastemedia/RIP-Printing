// Offline 0x5555 raster research format. Contains no motion or head control.
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { readBands } = require("./controller.cjs");
const { modes } = require("./layout.js");
const threshold = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
function shape(width, height, xDpi, yDpi, channels, passes) {
  for (const n of [width, height, xDpi, yDpi, channels, passes])
    if (!Number.isSafeInteger(n) || n < 1 || n > 0xffffffff)
      throw Error("Invalid raster dimensions");
  if (
    width > 150000 ||
    channels < 4 ||
    channels > 6 ||
    passes > 32 ||
    xDpi > 3600 ||
    yDpi > 3600
  )
    throw Error("Unsupported raster dimensions");
  const stride = Math.ceil(width / 32) * 8;
  const bytes = 48 + stride * channels * height;
  if (!Number.isSafeInteger(bytes)) throw Error("Raster exceeds file limit");
  const header = Buffer.alloc(48);
  [
    0x5555,
    xDpi,
    yDpi,
    stride,
    height,
    width,
    0,
    channels,
    2,
    passes,
    0,
    0,
  ].forEach((v, i) => header.writeUInt32LE(v, i * 4));
  return { header, stride, bytes };
}
// Four 2-bit drops per byte, high bits first. Leave the end of each row zero.
function packRow(dst, base, src, start, width, y, channel) {
  const phase = ((y + channel) & 3) * 4;
  for (let x = 0; x < width; x++) {
    const value = src[start + x] * 3;
    const floor = Math.floor(value / 255);
    const level =
      floor +
      (value - 255 * floor >
      ((threshold[phase + ((x + channel) & 3)] + 0.5) * 255) / 16
        ? 1
        : 0);
    dst[base + (x >> 2)] |= level << (6 - 2 * (x & 3));
  }
}
function orderFor(s, order) {
  const inks = ["C", "M", "Y", "K"];
  if (s.mode.startsWith("UV")) {
    if (s.white) inks.push("White");
    if (s.gloss) inks.push("Varnish");
  }
  if (
    !Array.isArray(order) ||
    order.length !== inks.length ||
    !inks.every((ink) => order.includes(ink))
  )
    throw Error("Choose each active ink exactly once");
  return inks;
}
async function encode(source, expected, options) {
  const {
    settings: s,
    raster,
    panels,
  } = JSON.parse(await fs.readFile(path.join(source, "job.json"), "utf8"));
  if (
    !s ||
    !Object.hasOwn(modes, s.mode) ||
    !Array.isArray(raster) ||
    !raster.length ||
    raster.length > 500 ||
    raster.length !== panels?.length ||
    !["mode", "passes", "dpi", "white", "gloss", "screen"].every(
      (k) => s[k] === expected[k],
    )
  )
    throw Error("Re-RIP to generate verified source plates");
  if (s.screen)
    throw Error("Disable binary screening and re-RIP before 2-bit encoding");
  const { order, vertical } = options;
  if (![1, 2].includes(vertical)) throw Error("Invalid vertical sampling");
  const inks = orderFor(s, order);
  const index = order.map((ink) => inks.indexOf(ink));
  const sizes = raster.map(({ width, height, sha256 }, i) => {
    const panel = panels[i],
      scale = s.dpi / 25.4;
    if (
      width !== Math.round(panel.width * scale) ||
      height !== Math.round(panel.height * scale) ||
      width * height > 4e9 ||
      Object.keys(sha256).length !== inks.length
    )
      throw Error("Panel geometry or ink count changed");
    return shape(
      width,
      height * vertical,
      s.dpi,
      s.dpi * vertical,
      order.length,
      s.passes,
    );
  });
  const disk = await fs.statfs(source);
  if (
    sizes.reduce((total, x) => total + x.bytes, 0) + 1048576 >
    disk.bavail * disk.bsize
  )
    throw Error("Insufficient space for raster data");
  const output = "raster-" + randomUUID(),
    temp = path.join(source, "." + output + ".partial");
  await fs.mkdir(temp);
  try {
    const files = [];
    for (const [i, meta] of raster.entries()) {
      const { width, height } = meta;
      const { header, stride, bytes } = sizes[i];
      const name = "panel-" + String(i + 1).padStart(3, "0") + ".raster";
      const handle = await fs.open(path.join(temp, name), "wx");
      const hash = createHash("sha256");
      try {
        await handle.writeFile(header);
        hash.update(header);
        for await (const { planes, y, rows } of readBands(source, meta, i + 1, {
          channels: inks,
          dpi: s.dpi,
        })) {
          // Keep output buffers bounded even for very narrow panels.
          const step = Math.max(
            1,
            Math.floor(4194304 / (stride * order.length * vertical)),
          );
          for (let start = 0; start < rows; start += step) {
            const end = Math.min(start + step, rows);
            const block = Buffer.alloc(
              (end - start) * vertical * order.length * stride,
            );
            let base = 0;
            for (let row = start; row < end; row++)
              for (let sub = 0; sub < vertical; sub++) {
                for (let c = 0; c < order.length; c++) {
                  packRow(
                    block,
                    base,
                    planes[index[c]],
                    row * width,
                    width,
                    (y + row) * vertical + sub,
                    index[c],
                  );
                  base += stride;
                }
              }
            await handle.writeFile(block);
            hash.update(block);
          }
        }
        await handle.sync();
        if ((await handle.stat()).size !== bytes)
          throw Error("Incomplete raster");
        files.push({
          name,
          width,
          height: height * vertical,
          stride,
          bytes,
          sha256: hash.digest("hex"),
        });
      } finally {
        await handle.close();
      }
    }
    const manifest = {
      status: "Offline validation only. No board compatibility established.",
      mode: s.mode,
      media: s.media,
      xDpi: s.dpi,
      yDpi: s.dpi * vertical,
      passes: s.passes,
      order,
      files,
    };
    await fs.writeFile(
      path.join(temp, "manifest.json"),
      JSON.stringify(manifest, null, 2),
    );
    await fs.rename(temp, path.join(source, output));
    return output;
  } catch (e) {
    await fs.rm(temp, { recursive: true, force: true });
    throw e;
  }
}
module.exports = { encode, shape, packRow };
