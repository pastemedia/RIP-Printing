const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { readBands } = require("./controller.cjs");
const { modes } = require("./layout.js");

const SPOT_NAME_RE = /^[A-Za-z0-9._-]{1,32}$/;

function resolveSpotName(baseName, spotNames) {
  const candidate = spotNames?.[baseName];
  if (typeof candidate === "string" && SPOT_NAME_RE.test(candidate.trim())) {
    return candidate.trim();
  }
  return baseName;
}

// Classic separated TIFF. Four process samples, followed by named spot samples.
// Photoshop alpha names and display info mark the extra samples as spot channels.
function resources(spotEntries) {
  const chunks = [];
  function resource(id, data) {
    const h = Buffer.alloc(12);
    h.write("8BIM");
    h.writeUInt16BE(id, 4);
    h.writeUInt32BE(data.length, 8);
    chunks.push(h, data, Buffer.alloc(data.length % 2));
  }
  if (spotEntries.length) {
    resource(
      1006,
      Buffer.concat(
        spotEntries.map(({ exportName }) =>
          Buffer.concat([
            Buffer.from([exportName.length]),
            Buffer.from(exportName, "ascii"),
          ]),
        ),
      ),
    );
    const display = Buffer.alloc(4 + 13 * spotEntries.length);
    display.writeUInt32BE(1);
    spotEntries.forEach(({ baseName }, i) => {
      const offset = 4 + 13 * i;
      const rgb =
        baseName === "White" ? [65535, 65535, 65535] : [45000, 60000, 65535];
      rgb.forEach((v, j) => display.writeUInt16BE(v, offset + 2 + 2 * j));
      display.writeUInt16BE(100, offset + 10);
      display[offset + 12] = 2;
    });
    resource(1077, display);
  }
  return Buffer.concat(chunks);
}

function tiff(w, h, dpi, spotEntries, iccData = null) {
  const extra = resources(spotEntries),
    n = 4 + spotEntries.length,
    size = w * h * n;
  const iccOffset = 256 + extra.length;
  const iccLen = iccData ? iccData.length : 0;
  const offset = iccOffset + iccLen;
  if (!Number.isSafeInteger(size) || size + offset >= 2 ** 32)
    throw Error(
      "Panel exceeds classic TIFF. Reduce resolution or split the job.",
    );
  const tags = [
    [256, 4, 1, w],
    [257, 4, 1, h],
    [258, 3, n, 224],
    [259, 3, 1, 1],
    [262, 3, 1, 5],
    [273, 4, 1, offset],
    [277, 3, 1, n],
    [278, 4, 1, h],
    [279, 4, 1, size],
    [282, 5, 1, 240],
    [283, 5, 1, 240],
    [284, 3, 1, 1],
    [296, 3, 1, 2],
    [332, 3, 1, 1],
    [334, 3, 1, 4],
  ];
  if (extra.length)
    tags.push([338, 3, spotEntries.length, 0], [34377, 1, extra.length, 256]);
  if (iccLen > 0) tags.push([34675, 7, iccLen, iccOffset]);
  // IFD tags must be in strictly ascending numeric order.
  tags.sort((a, b) => a[0] - b[0]);

  const b = Buffer.alloc(offset);
  b.write("II");
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(tags.length, 8);
  tags.forEach(([key, type, count, v], i) => {
    const o = 10 + 12 * i;
    b.writeUInt16LE(key, o);
    b.writeUInt16LE(type, o + 2);
    b.writeUInt32LE(count, o + 4);
    b.writeUInt32LE(v, o + 8);
  });
  for (let i = 0; i < n; i++) b.writeUInt16LE(8, 224 + i * 2);
  b.writeUInt32LE(dpi, 240);
  b.writeUInt32LE(1, 244);
  extra.copy(b, 256);
  if (iccData) iccData.copy(b, iccOffset);
  return b;
}

async function exportPanels(source, target, expected, options = {}) {
  const {
    settings: s,
    raster,
    panels,
  } = JSON.parse(await fs.readFile(path.join(source, "job.json"), "utf8"));
  if (
    !raster?.length ||
    raster.length !== panels?.length ||
    raster.length > 500 ||
    !Object.hasOwn(modes, s.mode) ||
    s.mode !== expected.mode ||
    s.dpi !== expected.dpi ||
    s.white !== expected.white ||
    s.gloss !== expected.gloss
  )
    throw Error("Re-RIP to generate matching verified plates");
  if (s.screen || (s.halftone && s.halftone !== "none"))
    throw Error("Disable binary screening before sending to a second RIP");
  const spots = [];
  if (s.mode.startsWith("UV")) {
    if (s.white) spots.push("White");
    if (s.gloss) spots.push("Varnish");
  }
  const spotEntries = spots.map((baseName) => ({
    baseName,
    exportName: resolveSpotName(baseName, options.spotNames),
  }));
  const blackIsZero = options.spotPolarity === "blackIsZero";
  let iccData = null;
  if (options.iccPath) {
    const raw = await fs.readFile(options.iccPath);
    if (
      raw.toString("ascii", 16, 20) !== "CMYK" ||
      raw.toString("ascii", 36, 40) !== "acsp"
    )
      throw Error("Invalid CMYK ICC profile for TIFF embedding");
    iccData = raw;
  }

  const channels = ["C", "M", "Y", "K", ...spots];
  const id = randomUUID(),
    temps = [],
    published = [];
  try {
    for (const [i, panel] of raster.entries()) {
      const { width: w, height: h } = panel;
      if (
        !(
          Number.isInteger(w) &&
          Number.isInteger(h) &&
          w > 0 &&
          w <= 150000 &&
          h > 0 &&
          w === Math.round(panels[i].width * (s.dpi / 25.4)) &&
          h === Math.round(panels[i].height * (s.dpi / 25.4))
        ) ||
        Object.keys(panel.sha256).length !== channels.length
      )
        throw Error("Panel mismatch");
      const name = "Omega-" + id + "-" + String(i + 1).padStart(3, "0");
      const temp = path.join(target, "." + name + ".partial");
      const fd = await fs.open(temp, "wx");
      temps.push({ temp, file: path.join(target, name + ".tif") });
      try {
        await fd.writeFile(tiff(w, h, s.dpi, spotEntries, iccData));
        for await (const { planes, rows } of readBands(source, panel, i + 1, {
          channels,
          dpi: s.dpi,
        })) {
          const data = Buffer.alloc(w * rows * channels.length);
          for (let j = 0; j < planes.length; j++) {
            const plane = planes[j];
            for (
              let k = 0, pos = j;
              k < plane.length;
              k++, pos += planes.length
            )
              data[pos] =
                j < 4 ? plane[k] : blackIsZero ? plane[k] : 255 - plane[k];
          }
          await fd.writeFile(data);
        }
        await fd.sync();
      } finally {
        await fd.close();
      }
    }
    // Only publish after ALL checksums pass. A watcher may consume each rename immediately.
    for (const { temp, file } of temps) {
      await fs.rename(temp, file);
      published.push(path.basename(file));
    }
    return published;
  } catch (e) {
    if (published.length)
      throw Error(
        "Partial delivery: " +
          published.join(", ") +
          ". Check printer before retrying. " +
          e.message,
      );
    throw e;
  } finally {
    await Promise.allSettled(temps.map(({ temp }) => fs.unlink(temp)));
  }
}

module.exports = { exportPanels, resolveSpotName, tiff };
