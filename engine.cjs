const fs = require("node:fs"),
  path = require("node:path"),
  sharp = require("sharp"),
  canvas = require("@napi-rs/canvas");
const { layout, nestLayout } = require("./layout.js");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
sharp.cache(false);

const activeChildren = new Set();
process.on("exit", () => {
  for (const child of activeChildren) {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
});

function runGhostscript(file, out) {
  const tmp = out + ".tmp";
  const bin = process.platform === "win32" ? "gswin64c" : "gs";
  return new Promise((resolve, reject) => {
    const child = spawn(
      bin,
      [
        "-dSAFER",
        "-dBATCH",
        "-dNOPAUSE",
        "-dEPSCrop",
        "-sDEVICE=pdfwrite",
        "-sOutputFile=" + tmp,
        "-f",
        file,
      ],
      { stdio: "ignore", windowsHide: true },
    );
    activeChildren.add(child);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      fs.rmSync(tmp, { force: true });
      reject(Error("EPS conversion timed out"));
    }, 60000);
    const done = (err) => {
      clearTimeout(timer);
      activeChildren.delete(child);
      if (settled) return;
      settled = true;
      if (err) {
        fs.rmSync(tmp, { force: true });
        reject(err);
      } else {
        try {
          fs.renameSync(tmp, out);
          resolve(out);
        } catch (renameErr) {
          fs.rmSync(tmp, { force: true });
          reject(renameErr);
        }
      }
    };
    child.on("error", (err) => done(err));
    child.on("exit", (code, signal) => {
      if (code === 0) done();
      else done(Error("Ghostscript failed (" + (signal || code) + ")"));
    });
  });
}

async function source(file, page = 1) {
  let pdf,
    image,
    width,
    height,
    pages = 1,
    sourceDpi = null,
    physicalWidthMm = null,
    physicalHeightMm = null,
    hasAlpha = false,
    colorSpace = "srgb";
  if (/\.eps$/i.test(file)) {
    const out = file + ".pdf";
    if (!fs.existsSync(out)) await runGhostscript(file, out);
    file = out;
  }
  if (/\.pdf$/i.test(file)) {
    const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
    const doc = await lib.getDocument({
      data: new Uint8Array(fs.readFileSync(file)),
      isEvalSupported: false,
      standardFontDataUrl: root + "/standard_fonts/",
      cMapUrl: root + "/cmaps/",
      cMapPacked: true,
      wasmUrl: root + "/wasm/",
    }).promise;
    pages = doc.numPages;
    pdf = await doc.getPage(page);
    ({ width, height } = pdf.getViewport({ scale: 1 }));
    sourceDpi = 72;
    physicalWidthMm = +((width * 25.4) / 72).toFixed(2);
    physicalHeightMm = +((height * 25.4) / 72).toFixed(2);
    hasAlpha = true;
    colorSpace = "pdf";
  } else {
    const input = sharp(file, {
      limitInputPixels: 64000000,
      page: page - 1,
    }).autoOrient();
    const meta = await input.metadata();
    pages = meta.pages || 1;
    hasAlpha = Boolean(meta.hasAlpha);
    colorSpace = meta.space || "srgb";
    if (meta.density && Number.isFinite(meta.density) && meta.density > 0) {
      sourceDpi = meta.density;
    }
    image = await canvas.loadImage(await input.png().toBuffer());
    ({ width, height } = image);
    if (sourceDpi) {
      physicalWidthMm = +((width * 25.4) / sourceDpi).toFixed(2);
      physicalHeightMm = +((height * 25.4) / sourceDpi).toFixed(2);
    }
  }
  async function draw(ctx, x, y, w, h, s, forceRotate = null) {
    const turn = forceRotate !== null ? Boolean(forceRotate) : Boolean(s.turn);
    ctx.save();
    ctx.translate(x + (s.mirror ? w : 0), y);
    if (s.mirror) ctx.scale(-1, 1);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    if (turn) {
      ctx.translate(w, 0);
      ctx.rotate(Math.PI / 2);
      [w, h] = [h, w];
    }
    const fraction = (s.crop || 0) / 100;
    ctx.scale(w / width / (1 - 2 * fraction), h / height / (1 - 2 * fraction));
    ctx.translate(-fraction * width, -fraction * height);
    if (pdf)
      await pdf.render({
        canvas: null,
        canvasContext: ctx,
        viewport: pdf.getViewport({ scale: 1 }),
        background: "rgba(0,0,0,0)",
      }).promise;
    else ctx.drawImage(image, 0, 0);
    ctx.restore();
  }
  return {
    width,
    height,
    pages,
    pixelWidth: width,
    pixelHeight: height,
    physicalWidthMm,
    physicalHeightMm,
    sourceDpi,
    hasAlpha,
    colorSpace,
    isPdf: Boolean(pdf),
    draw,
  };
}

async function inspect(file, page) {
  const art = await source(file, page);
  const k = 900 / Math.max(art.width, art.height),
    c = canvas.createCanvas(
      Math.max(1, Math.round(art.width * k)),
      Math.max(1, Math.round(art.height * k)),
    );
  await art.draw(c.getContext("2d"), 0, 0, c.width, c.height, { crop: 0 });
  return {
    aspect: art.height / art.width,
    pages: art.pages,
    thumb: c.toDataURL("image/png"),
    pixelWidth: art.pixelWidth,
    pixelHeight: art.pixelHeight,
    physicalWidthMm: art.physicalWidthMm,
    physicalHeightMm: art.physicalHeightMm,
    sourceDpi: art.sourceDpi,
    hasAlpha: art.hasAlpha,
    colorSpace: art.colorSpace,
  };
}

// Classic TIFF, little endian, single uncompressed strip streamed in bands.
// PhotometricInterpretation WhiteIsZero means 255 is full ink.
function header(w, h, dpi) {
  const b = Buffer.alloc(160);
  b.write("II");
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(8, 4);
  const tags = [
    [256, 4, w],
    [257, 4, h],
    [258, 3, 8],
    [259, 3, 1],
    [262, 3, 0],
    [273, 4, 160],
    [277, 3, 1],
    [278, 4, h],
    [279, 4, w * h],
    [282, 5, 152],
    [283, 5, 152],
    [296, 3, 2],
  ];
  b.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, type, v], i) => {
    const j = 10 + i * 12;
    b.writeUInt16LE(tag, j);
    b.writeUInt16LE(type, j + 2);
    b.writeUInt32LE(1, j + 4);
    b.writeUInt32LE(v, j + 8);
  });
  b.writeUInt32LE(dpi, 152);
  b.writeUInt32LE(1, 156);
  return b;
}

const bayer4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function makeBayer8() {
  const m = new Array(64);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      m[y * 8 + x] =
        4 * bayer4[(y & 3) * 4 + (x & 3)] +
        bayer4[((y >> 2) & 1) * 8 + ((x >> 2) & 1) * 2];
    }
  }
  return m;
}
const bayer8 = makeBayer8();

function writeFull(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    offset += fs.writeSync(fd, buf, offset, buf.length - offset);
  }
}

function buildLuts(names, s) {
  return names.map((name) => {
    const g = Number.isFinite(s.channelGammas?.[name])
      ? Math.max(0.1, Math.min(5, s.channelGammas[name]))
      : s.gamma;
    const rawLimit = s.channelLimits?.[name];
    const chLimit =
      rawLimit !== undefined && Number.isFinite(Number(rawLimit))
        ? Math.max(0, Math.min(100, Number(rawLimit))) / 100
        : 1;
    return Float64Array.from(
      { length: 256 },
      (_, i) => 255 * Math.pow(i / 255, g) * chLimit,
    );
  });
}

function resolveHalftone(s) {
  if (typeof s.halftone === "string") {
    if (["none", "bayer4", "bayer8", "floyd"].includes(s.halftone))
      return s.halftone;
  }
  return s.screen ? "bayer4" : "none";
}

function horizontalMin(src, width, radius, padValue) {
  if (radius <= 0) return src;
  const out = new Uint8Array(width);
  for (let x = 0; x < width; x++) {
    const lo = x - radius;
    const hi = x + radius;
    let minVal = 255;
    if (lo < 0 || hi >= width) {
      if (padValue < minVal) minVal = padValue;
    }
    const start = Math.max(0, lo);
    const end = Math.min(width - 1, hi);
    for (let j = start; j <= end; j++) {
      const v = src[j];
      if (v < minVal) minVal = v;
      if (minVal === 0) break;
    }
    out[x] = minVal;
  }
  return out;
}

function drawMarksOnContext(ctx, itemX, itemY, itemW, itemH, leftBound, rightBound, scale, style) {
  ctx.save();
  ctx.strokeStyle = "black";
  ctx.lineWidth = Math.max(1, scale * 0.25);
  const len = scale * 4;
  const x0 = Math.max(leftBound, itemX);
  const x1 = Math.min(rightBound, itemX + itemW);
  const y0 = itemY;
  const y1 = itemY + itemH;
  if (style === "inside") {
    const lx = Math.min(len, itemW / 2);
    const ly = Math.min(len, itemH / 2);
    ctx.beginPath();
    // Top-left
    ctx.moveTo(x0, y0 + ly);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0 + lx, y0);
    // Top-right
    ctx.moveTo(x1 - lx, y0);
    ctx.lineTo(x1, y0);
    ctx.lineTo(x1, y0 + ly);
    // Bottom-left
    ctx.moveTo(x0, y1 - ly);
    ctx.lineTo(x0, y1);
    ctx.lineTo(x0 + lx, y1);
    // Bottom-right
    ctx.moveTo(x1 - lx, y1);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x1, y1 - ly);
    ctx.stroke();
  } else if (style === "outside") {
    const gap = scale * 1.5;
    ctx.beginPath();
    ctx.moveTo(x0 - gap - len, y0);
    ctx.lineTo(x0 - gap, y0);
    ctx.moveTo(x0, y0 - gap - len);
    ctx.lineTo(x0, y0 - gap);
    ctx.moveTo(x1 + gap, y0);
    ctx.lineTo(x1 + gap + len, y0);
    ctx.moveTo(x1, y0 - gap - len);
    ctx.lineTo(x1, y0 - gap);
    ctx.moveTo(x0 - gap - len, y1);
    ctx.lineTo(x0 - gap, y1);
    ctx.moveTo(x0, y1 + gap);
    ctx.lineTo(x0, y1 + gap + len);
    ctx.moveTo(x1 + gap, y1);
    ctx.lineTo(x1 + gap + len, y1);
    ctx.moveTo(x1, y1 + gap);
    ctx.lineTo(x1, y1 + gap + len);
    ctx.stroke();
  } else {
    // Legacy centered crosshair (backward compatible)
    for (const x of [x0, x1])
      for (const yy of [y0, y1]) {
        ctx.beginPath();
        ctx.moveTo(x - len, yy);
        ctx.lineTo(x + len, yy);
        ctx.moveTo(x, yy - len);
        ctx.lineTo(x, yy + len);
        ctx.stroke();
      }
  }
  ctx.restore();
}

async function renderPipeline(pages, drawItem, s, dir, progress = () => {}, extraMeta = {}) {
  const names = ["C", "M", "Y", "K"];
  if (s.mode.startsWith("UV")) {
    if (s.white) names.push("White");
    if (s.gloss) names.push("Varnish");
  }
  const whiteIdx = names.indexOf("White");
  const glossIdx = names.indexOf("Varnish");
  const whiteMode = ["opacity", "nonwhite", "flood", "inverse"].includes(s.whiteMode)
    ? s.whiteMode
    : "opacity";
  const glossMode = ["opacity", "nonwhite", "flood"].includes(s.glossMode)
    ? s.glossMode
    : "opacity";
  const whiteChoke =
    whiteIdx >= 0 && Number.isInteger(s.whiteChoke)
      ? Math.max(0, Math.min(10, s.whiteChoke))
      : 0;
  const halftone = resolveHalftone(s);
  const preserveBlack = Boolean(s.preserveBlack);
  const markStyle = ["inside", "outside", "crosshair"].includes(s.markStyle)
    ? s.markStyle
    : "crosshair";
  const colorBar = Boolean(s.colorBar);
  const tileMarks = Boolean(s.tileMarks);

  const scale = s.dpi / 25.4,
    px = (n) => Math.round(n * scale);
  const bytes = pages.reduce(
    (n, p) => n + px(p.width) * px(p.height) * names.length,
    0,
  );
  const rgb = s.driver && names.length === 4;
  const spool = path.join(dir, "driver.rgb");
  let spoolFd = null;
  if (rgb) {
    spoolFd = fs.openSync(spool, "w");
    writeFull(
      spoolFd,
      Buffer.from(
        new Uint32Array([0x31474d4f, s.dpi, px(s.width), pages.length]).buffer,
      ),
    );
  }
  try {
    const disk = fs.statfsSync(dir);
    if (bytes * (rgb ? 2 : 1) + 5e7 > disk.bavail * disk.bsize)
      throw Error("Insufficient disk space for plates");
    const raster = [];
    const sums = names.map(() => 0);
    const luts = buildLuts(names, s);
    let html =
      "<!doctype html><style>@page{margin:0}body{margin:0}section{break-after:page}img{display:block;width:100%;height:100%}</style>";
    let done = 0;
    if (s.profile) {
      const icc = fs.readFileSync(s.profile);
      if (
        icc.toString("ascii", 16, 20) !== "CMYK" ||
        icc.toString("ascii", 36, 40) !== "acsp"
      )
        throw Error("Choose a CMYK ICC profile");
    }

    for (const [index, p] of pages.entries()) {
      const width = px(p.width),
        height = px(p.height),
        step = Math.max(1, Math.floor(1500000 / width));
      if (rgb)
        writeFull(spoolFd, Buffer.from(new Uint32Array([height]).buffer));
      const ratio = Math.min(1, 4096 / Math.max(width, height));
      const preview = canvas.createCanvas(
        Math.max(1, Math.round(width * ratio)),
        Math.max(1, Math.round(height * ratio)),
      );
      const proof = preview.getContext("2d");
      proof.fillStyle = "white";
      proof.fillRect(0, 0, preview.width, preview.height);

      const files = names.map((n) =>
        path.join(dir, index + 1 + "-" + n + ".tif"),
      );
      const checksums = files.map(() => createHash("sha256"));
      const fds = files.map((f) => {
        const fd = fs.openSync(f, "w");
        writeFull(fd, header(width, height, s.dpi));
        return fd;
      });

      const barWidthPx = colorBar ? Math.min(width, Math.max(4, px(6))) : 0;
      const barStartX = width - barWidthPx;
      const barPatchH = colorBar ? Math.max(8, px(12)) : 1;

      const padValue = whiteMode === "flood" ? 255 : 0;
      const whiteHorizRows = [];
      const pendingRows = [];
      const errCurr =
        halftone === "floyd"
          ? names.map(() => new Float32Array(width + 2))
          : null;
      const errNext =
        halftone === "floyd"
          ? names.map(() => new Float32Array(width + 2))
          : null;

      function emitRow(gy, chVals, alphaRow, outPlanes, localIdx) {
        if (colorBar && barWidthPx > 0) {
          const patchCh = Math.floor(gy / barPatchH) % (names.length + 1);
          for (let x = barStartX; x < width; x++) {
            for (let n = 0; n < names.length; n++) {
              chVals[n][x] = patchCh === n ? 255 : 0;
            }
            alphaRow[x] = 1;
          }
        }
        const rowOffset = localIdx * width;
        if (halftone === "floyd") {
          const dirRight = (gy & 1) === 0;
          for (let n = 0; n < names.length; n++) {
            const cur = errCurr[n];
            const nxt = errNext[n];
            nxt.fill(0);
            const srcRow = chVals[n];
            const dst = outPlanes[n];
            if (dirRight) {
              for (let x = 0; x < width; x++) {
                if (alphaRow[x] === 0 && whiteMode !== "inverse" && whiteMode !== "flood") {
                  dst[rowOffset + x] = 0;
                  continue;
                }
                const oldVal = srcRow[x] + cur[x + 1];
                const newVal = oldVal >= 127.5 ? 255 : 0;
                const err = oldVal - newVal;
                dst[rowOffset + x] = newVal;
                sums[n] += newVal;
                cur[x + 2] += err * (7 / 16);
                nxt[x] += err * (3 / 16);
                nxt[x + 1] += err * (5 / 16);
                nxt[x + 2] += err * (1 / 16);
              }
            } else {
              for (let x = width - 1; x >= 0; x--) {
                if (alphaRow[x] === 0 && whiteMode !== "inverse" && whiteMode !== "flood") {
                  dst[rowOffset + x] = 0;
                  continue;
                }
                const oldVal = srcRow[x] + cur[x + 1];
                const newVal = oldVal >= 127.5 ? 255 : 0;
                const err = oldVal - newVal;
                dst[rowOffset + x] = newVal;
                sums[n] += newVal;
                cur[x] += err * (7 / 16);
                nxt[x + 2] += err * (3 / 16);
                nxt[x + 1] += err * (5 / 16);
                nxt[x] += err * (1 / 16);
              }
            }
            errCurr[n] = nxt;
            errNext[n] = cur;
          }
        } else if (halftone === "bayer8") {
          for (let n = 0; n < names.length; n++) {
            const srcRow = chVals[n];
            const dst = outPlanes[n];
            const my = ((gy + n) & 7) * 8;
            for (let x = 0; x < width; x++) {
              const t = ((bayer8[my + ((x + n) & 7)] + 0.5) * 255) / 64;
              const v = srcRow[x] > t ? 255 : 0;
              dst[rowOffset + x] = v;
              sums[n] += v;
            }
          }
        } else if (halftone === "bayer4") {
          for (let n = 0; n < names.length; n++) {
            const srcRow = chVals[n];
            const dst = outPlanes[n];
            const my = ((gy + n) & 3) * 4;
            for (let x = 0; x < width; x++) {
              const t = ((bayer4[my + ((x + n) & 3)] + 0.5) * 255) / 16;
              const v = srcRow[x] > t ? 255 : 0;
              dst[rowOffset + x] = v;
              sums[n] += v;
            }
          }
        } else {
          for (let n = 0; n < names.length; n++) {
            const srcRow = chVals[n];
            const dst = outPlanes[n];
            for (let x = 0; x < width; x++) {
              const v = Math.round(Math.max(0, Math.min(255, srcRow[x])));
              dst[rowOffset + x] = v;
              sums[n] += v;
            }
          }
        }
      }

      function computeChokedWhiteRow(targetGy) {
        const radius = whiteChoke;
        const out = new Uint8Array(width);
        const startGy = targetGy - radius;
        const endGy = targetGy + radius;
        for (let x = 0; x < width; x++) {
          let minVal = 255;
          if (startGy < 0 || endGy >= height) {
            if (padValue < minVal) minVal = padValue;
          }
          if (minVal > 0) {
            for (let k = 0; k < whiteHorizRows.length; k++) {
              const entry = whiteHorizRows[k];
              if (entry.gy >= startGy && entry.gy <= endGy) {
                const v = entry.row[x];
                if (v < minVal) minVal = v;
                if (minVal === 0) break;
              }
            }
          }
          out[x] = minVal;
        }
        return out;
      }

      function flushRows(all = false) {
        const ready = [];
        while (pendingRows.length > 0) {
          const head = pendingRows[0];
          const neededMaxGy = head.gy + whiteChoke;
          const lastAvailableGy = whiteHorizRows.length
            ? whiteHorizRows[whiteHorizRows.length - 1].gy
            : -1;
          if (!all && neededMaxGy > lastAvailableGy && neededMaxGy < height)
            break;
          pendingRows.shift();
          if (whiteIdx >= 0 && whiteChoke > 0) {
            const eroded = computeChokedWhiteRow(head.gy);
            const limit =
              luts[whiteIdx][255] / 255;
            for (let x = 0; x < width; x++) {
              head.chVals[whiteIdx][x] = eroded[x] * limit;
            }
          }
          ready.push(head);
          const minKeepGy = pendingRows.length
            ? pendingRows[0].gy - whiteChoke
            : height;
          while (
            whiteHorizRows.length &&
            whiteHorizRows[0].gy < minKeepGy
          ) {
            whiteHorizRows.shift();
          }
        }
        if (!ready.length) return;
        const outPlanes = names.map(() => Buffer.alloc(width * ready.length));
        for (let i = 0; i < ready.length; i++) {
          emitRow(
            ready[i].gy,
            ready[i].chVals,
            ready[i].alphaRow,
            outPlanes,
            i,
          );
        }
        fds.forEach((fd, n) => {
          writeFull(fd, outPlanes[n]);
          checksums[n].update(outPlanes[n]);
        });
        done += width * ready.length * names.length;
        progress(Math.floor((done / bytes) * 100));
      }

      try {
        for (let y = 0; y < height; y += step) {
          const rows = Math.min(height - y, step),
            c = canvas.createCanvas(width, rows),
            ctx = c.getContext("2d");
          ctx.beginPath();
          ctx.rect(px(s.left), 0, width - px(s.left), rows);
          ctx.clip();
          for (const item of p.items) {
            const itemW = item.w !== undefined ? item.w : p.w;
            const itemH = item.h !== undefined ? item.h : p.h;
            const top = px(item.y) - y;
            if (top >= rows || top + px(itemH) <= 0) continue;
            await drawItem(ctx, item, px(item.x), top, px(itemW), px(itemH));
            if (s.marks) {
              drawMarksOnContext(
                ctx,
                px(item.x),
                top,
                px(itemW),
                px(itemH),
                px(s.left),
                width,
                scale,
                markStyle,
              );
            }
          }
          if (tileMarks && pages.length > 1 && p.w > s.width - s.left) {
            ctx.save();
            ctx.strokeStyle = "#000";
            ctx.lineWidth = Math.max(1, scale * 0.2);
            if (p.offset > 0) {
              const tickX = px(s.left + s.overlap);
              ctx.beginPath();
              ctx.moveTo(tickX, 0);
              ctx.lineTo(tickX, Math.min(rows, scale * 6));
              ctx.stroke();
            }
            if (y === 0) {
              ctx.fillStyle = "#000";
              ctx.font = Math.max(10, Math.round(scale * 3)) + "px sans-serif";
              ctx.fillText(
                "Panel " + (index + 1) + "/" + pages.length + " · Overlap " + s.overlap + "mm",
                px(s.left) + Math.round(scale * 2),
                Math.min(rows - 2, Math.round(scale * 4)),
              );
            }
            ctx.restore();
          }
          proof.drawImage(
            c,
            0,
            (y * preview.height) / height,
            preview.width,
            (rows * preview.height) / height,
          );
          const rgba = ctx.getImageData(0, 0, width, rows).data;
          if (rgb) {
            const band = Buffer.alloc(rgba.length, 255);
            for (let i = 0; i < rgba.length; i += 4) {
              const a = rgba[i + 3] / 255;
              for (let j = 0; j < 3; j++)
                band[i + j] = Math.round(255 + (rgba[i + 2 - j] - 255) * a);
            }
            writeFull(spoolFd, band);
          }
          const pipe = sharp(Buffer.from(rgba.buffer), {
            raw: { width, height: rows, channels: 4 },
          })
            .removeAlpha()
            .withIccProfile(s.profile || "cmyk")
            .toColourspace("cmyk");
          pipe.on("warning", (msg) => {
            pipe.failure = msg;
          });
          const ink = await pipe.raw().toBuffer();
          if (pipe.failure || ink.length !== width * rows * 4)
            throw Error(pipe.failure || "CMYK transform failed");

          if (whiteChoke === 0) {
            const outPlanes = names.map(() => Buffer.alloc(width * rows));
            const chVals = names.map(() => new Float64Array(width));
            const alphaRow = new Uint8Array(width);
            for (let r = 0; r < rows; r++) {
              const rowStart = r * width;
              for (let x = 0; x < width; x++) {
                const i = rowStart + x;
                const p4 = i * 4;
                const rv = rgba[p4],
                  gv = rgba[p4 + 1],
                  bv = rgba[p4 + 2],
                  a = rgba[p4 + 3] / 255;
                alphaRow[x] = rgba[p4 + 3];
                if (a === 0 && whiteMode !== "inverse" && whiteMode !== "flood" && glossMode !== "flood") {
                  for (let n = 0; n < names.length; n++) chVals[n][x] = 0;
                  continue;
                }
                let rawC = ink[p4],
                  rawM = ink[p4 + 1],
                  rawY = ink[p4 + 2],
                  rawK = ink[p4 + 3];
                if (preserveBlack && a > 0 && rv <= 2 && gv <= 2 && bv <= 2) {
                  rawC = 0;
                  rawM = 0;
                  rawY = 0;
                  rawK = 255;
                }
                const c0 = luts[0][rawC],
                  m0 = luts[1][rawM],
                  y0 = luts[2][rawY],
                  k0 = luts[3][rawK];
                const total = c0 + m0 + y0 + k0;
                const limit = Math.min(1, (s.limit * 2.55) / (total || 1));
                chVals[0][x] = a * c0 * limit;
                chVals[1][x] = a * m0 * limit;
                chVals[2][x] = a * y0 * limit;
                chVals[3][x] = a * k0 * limit;
                if (whiteIdx >= 0) {
                  let wVal = 0;
                  if (whiteMode === "nonwhite") {
                    wVal = a * Math.min(1, (255 - Math.min(rv, gv, bv)) / 24) * 255;
                  } else if (whiteMode === "flood") {
                    wVal = 255;
                  } else if (whiteMode === "inverse") {
                    wVal = (1 - a) * 255;
                  } else {
                    wVal = a * 255;
                  }
                  chVals[whiteIdx][x] = wVal * (luts[whiteIdx][255] / 255);
                }
                if (glossIdx >= 0) {
                  let gVal = 0;
                  if (glossMode === "nonwhite") {
                    gVal = a * Math.min(1, (255 - Math.min(rv, gv, bv)) / 24) * 255;
                  } else if (glossMode === "flood") {
                    gVal = 255;
                  } else {
                    gVal = a * 255;
                  }
                  chVals[glossIdx][x] = gVal * (luts[glossIdx][255] / 255);
                }
              }
              emitRow(y + r, chVals, alphaRow, outPlanes, r);
            }
            fds.forEach((fd, n) => {
              writeFull(fd, outPlanes[n]);
              checksums[n].update(outPlanes[n]);
            });
            done += width * rows * names.length;
            progress(Math.floor((done / bytes) * 100));
          } else {
            for (let r = 0; r < rows; r++) {
              const rowStart = r * width;
              const chVals = names.map(() => new Float64Array(width));
              const alphaRow = new Uint8Array(width);
              const rawWhite = new Uint8Array(width);
              for (let x = 0; x < width; x++) {
                const i = rowStart + x;
                const p4 = i * 4;
                const rv = rgba[p4],
                  gv = rgba[p4 + 1],
                  bv = rgba[p4 + 2],
                  a = rgba[p4 + 3] / 255;
                alphaRow[x] = rgba[p4 + 3];
                if (a > 0) {
                  let rawC = ink[p4],
                    rawM = ink[p4 + 1],
                    rawY = ink[p4 + 2],
                    rawK = ink[p4 + 3];
                  if (preserveBlack && rv <= 2 && gv <= 2 && bv <= 2) {
                    rawC = 0;
                    rawM = 0;
                    rawY = 0;
                    rawK = 255;
                  }
                  const c0 = luts[0][rawC],
                    m0 = luts[1][rawM],
                    y0 = luts[2][rawY],
                    k0 = luts[3][rawK];
                  const total = c0 + m0 + y0 + k0;
                  const limit = Math.min(1, (s.limit * 2.55) / (total || 1));
                  chVals[0][x] = a * c0 * limit;
                  chVals[1][x] = a * m0 * limit;
                  chVals[2][x] = a * y0 * limit;
                  chVals[3][x] = a * k0 * limit;
                }
                if (whiteIdx >= 0) {
                  if (whiteMode === "nonwhite") {
                    rawWhite[x] = Math.round(
                      a * Math.min(1, (255 - Math.min(rv, gv, bv)) / 24) * 255,
                    );
                  } else if (whiteMode === "flood") {
                    rawWhite[x] = 255;
                  } else if (whiteMode === "inverse") {
                    rawWhite[x] = Math.round((1 - a) * 255);
                  } else {
                    rawWhite[x] = Math.round(a * 255);
                  }
                }
                if (glossIdx >= 0) {
                  let gVal = 0;
                  if (glossMode === "nonwhite") {
                    gVal = a * Math.min(1, (255 - Math.min(rv, gv, bv)) / 24) * 255;
                  } else if (glossMode === "flood") {
                    gVal = 255;
                  } else {
                    gVal = a * 255;
                  }
                  chVals[glossIdx][x] = gVal * (luts[glossIdx][255] / 255);
                }
              }
              whiteHorizRows.push({
                gy: y + r,
                row: horizontalMin(rawWhite, width, whiteChoke, padValue),
              });
              pendingRows.push({ gy: y + r, chVals, alphaRow });
            }
            flushRows(false);
          }
        }
        if (whiteChoke > 0) flushRows(true);
      } finally {
        fds.forEach((fd) => {
          try {
            fs.closeSync(fd);
          } catch {}
        });
      }

      raster.push({
        width,
        height,
        sha256: Object.fromEntries(
          names.map((name, i) => [name, checksums[i].digest("hex")]),
        ),
      });
      fs.writeFileSync(
        path.join(dir, index + ".png"),
        preview.toBuffer("image/png"),
      );
      html +=
        "<style>@page p" +
        index +
        "{size:" +
        p.width +
        "mm " +
        p.height +
        "mm}</style><section style=\"page:p" +
        index +
        ";width:" +
        p.width +
        "mm;height:" +
        p.height +
        'mm"><img src="' +
        index +
        '.png"></section>';
    }
    fs.writeFileSync(path.join(dir, "proof.html"), html);
    const report = {
      raster,
      settings: s,
      panels: pages,
      mediaM2: pages.reduce((a, p) => a + (p.width * p.height) / 1e6, 0),
      coverageM2: Object.fromEntries(
        names.map((n, i) => [n, sums[i] / 255 / scale ** 2 / 1e6]),
      ),
      ...extraMeta,
    };
    fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(report, null, 2));
    return report.coverageM2;
  } finally {
    if (spoolFd !== null) {
      try {
        fs.closeSync(spoolFd);
      } catch {}
    }
  }
}

async function rip(file, s, dir, progress = () => {}) {
  const art = await source(file, s.page),
    pages = layout(s, art.height / art.width);
  const scale = s.dpi / 25.4,
    px = (n) => Math.round(n * scale);
  let cachedPdfCanvas = null;
  let cachedKey = null;

  async function drawItem(ctx, _item, x, y, w, h) {
    if (art.isPdf && w > 0 && h > 0 && w * h <= 16000000) {
      const key = w + "x" + h + ":" + Boolean(s.turn) + ":" + Boolean(s.mirror) + ":" + (s.crop || 0);
      if (cachedKey !== key) {
        cachedPdfCanvas = canvas.createCanvas(w, h);
        await art.draw(cachedPdfCanvas.getContext("2d"), 0, 0, w, h, s);
        cachedKey = key;
      }
      ctx.drawImage(cachedPdfCanvas, x, y);
    } else {
      await art.draw(ctx, x, y, w, h, s);
    }
  }

  return renderPipeline(pages, drawItem, s, dir, progress);
}

async function ripNest(nestItems, s, dir, progress = () => {}) {
  if (!Array.isArray(nestItems) || !nestItems.length)
    throw Error("Add at least one artwork to nest");
  const sources = [];
  for (const item of nestItems) {
    const art = await source(item.file, item.page || 1);
    sources.push({ art, item });
  }
  const layoutInput = sources.map(({ art, item }) => ({
    ...item,
    aspect: art.height / art.width,
  }));
  const { pages, utilization } = nestLayout(s, layoutInput);
  const pdfCache = new Map();

  async function drawItem(ctx, placed, x, y, w, h) {
    const { art, item } = sources[placed.itemIndex];
    if (art.isPdf && w > 0 && h > 0 && w * h <= 16000000) {
      const key =
        placed.itemIndex +
        ":" +
        w +
        "x" +
        h +
        ":" +
        Boolean(placed.rotated) +
        ":" +
        Boolean(s.mirror) +
        ":" +
        (s.crop || 0);
      if (!pdfCache.has(key)) {
        const off = canvas.createCanvas(w, h);
        await art.draw(
          off.getContext("2d"),
          0,
          0,
          w,
          h,
          s,
          Boolean(placed.rotated),
        );
        pdfCache.set(key, off);
      }
      ctx.drawImage(pdfCache.get(key), x, y);
    } else {
      await art.draw(ctx, x, y, w, h, s, Boolean(placed.rotated));
    }
  }

  return renderPipeline(pages, drawItem, s, dir, progress, {
    nested: true,
    utilization,
    nestItems: nestItems.map(({ name, size, copies, page }) => ({
      name,
      size,
      copies,
      page: page || 1,
    })),
  });
}

module.exports = { inspect, rip, ripNest, header, bayer8 };
