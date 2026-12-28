const fs = require("node:fs"),
  path = require("node:path"),
  sharp = require("sharp"),
  canvas = require("@napi-rs/canvas");
const { layout } = require("./layout.js");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
sharp.cache(false);
async function source(file, page = 1) {
  let pdf,
    image,
    width,
    height,
    pages = 1;
  if (/\.eps$/i.test(file)) {
    const out = file + ".pdf";
    if (!fs.existsSync(out)) {
      const tmp = out + ".tmp";
      execFileSync(
        process.platform === "win32" ? "gswin64c" : "gs",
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
        { timeout: 60000 },
      );
      fs.renameSync(tmp, out);
    }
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
  } else {
    const input = sharp(file, {
      limitInputPixels: 64000000,
      page: page - 1,
    }).autoOrient();
    const meta = await input.metadata();
    pages = meta.pages || 1;
    image = await canvas.loadImage(await input.png().toBuffer());
    ({ width, height } = image);
  }
  async function draw(ctx, x, y, w, h, s) {
    ctx.save();
    ctx.translate(x + (s.mirror ? w : 0), y);
    if (s.mirror) ctx.scale(-1, 1);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    if (s.turn) {
      ctx.translate(w, 0);
      ctx.rotate(Math.PI / 2);
      [w, h] = [h, w];
    }
    const fraction = s.crop / 100;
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
  return { width, height, pages, draw };
}
async function inspect(file, page) {
  const { width, height, pages, draw } = await source(file, page);
  const k = 900 / Math.max(width, height),
    c = canvas.createCanvas(
      Math.max(1, Math.round(width * k)),
      Math.max(1, Math.round(height * k)),
    );
  await draw(c.getContext("2d"), 0, 0, c.width, c.height, { crop: 0 });
  return { aspect: height / width, pages, thumb: c.toDataURL("image/png") };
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
const matrix = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
async function rip(file, s, dir, progress = () => {}) {
  const art = await source(file, s.page),
    pages = layout(s, art.height / art.width);
  const names = ["C", "M", "Y", "K"];
  if (s.mode.startsWith("UV")) {
    if (s.white) names.push("White");
    if (s.gloss) names.push("Varnish");
  }
  const scale = s.dpi / 25.4,
    px = (n) => Math.round(n * scale);
  const bytes = pages.reduce(
    (n, p) => n + px(p.width) * px(p.height) * names.length,
    0,
  );
  const rgb = s.driver && names.length === 4;
  const spool = path.join(dir, "driver.rgb");
  if (rgb)
    fs.writeFileSync(
      spool,
      Buffer.from(
        new Uint32Array([0x31474d4f, s.dpi, px(s.width), pages.length]).buffer,
      ),
    );
  const disk = fs.statfsSync(dir);
  if (bytes * (rgb ? 2 : 1) + 5e7 > disk.bavail * disk.bsize)
    throw Error("Insufficient disk space for plates");
  const raster = [];
  const sums = names.map(() => 0),
    lut = Array.from(
      { length: 256 },
      (_, i) => 255 * Math.pow(i / 255, s.gamma),
    );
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
      fs.appendFileSync(spool, Buffer.from(new Uint32Array([height]).buffer));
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
    files.forEach((f) => fs.writeFileSync(f, header(width, height, s.dpi)));
    for (let y = 0; y < height; y += step) {
      const rows = Math.min(height - y, step),
        c = canvas.createCanvas(width, rows),
        ctx = c.getContext("2d");
      ctx.beginPath();
      ctx.rect(px(s.left), 0, width - px(s.left), rows);
      ctx.clip();
      for (const item of p.items) {
        const top = px(item.y) - y;
        if (top >= rows || top + px(p.h) <= 0) continue;
        await art.draw(ctx, px(item.x), top, px(p.w), px(p.h), s);
        if (s.marks) {
          ctx.strokeStyle = "black";
          ctx.lineWidth = Math.max(1, scale * 0.25);
          for (const x of [
            Math.max(px(s.left), px(item.x)),
            Math.min(width, px(item.x + p.w)),
          ])
            for (const yy of [top, top + px(p.h)]) {
              ctx.beginPath();
              ctx.moveTo(x - scale * 4, yy);
              ctx.lineTo(x + scale * 4, yy);
              ctx.moveTo(x, yy - scale * 4);
              ctx.lineTo(x, yy + scale * 4);
              ctx.stroke();
            }
        }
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
        fs.appendFileSync(spool, band);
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
      const planes = names.map(() => Buffer.alloc(width * rows));
      for (let i = 0; i < width * rows; i++) {
        const a = rgba[i * 4 + 3] / 255;
        if (!a) continue;
        let total = 0;
        for (let n = 0; n < 4; n++) total += lut[ink[i * 4 + n]];
        const limit = Math.min(1, (s.limit * 2.55) / (total || 1));
        for (let n = 0; n < planes.length; n++) {
          let value = a * (n < 4 ? lut[ink[i * 4 + n]] * limit : 255);
          if (s.screen)
            value =
              value >
              ((matrix[
                ((y + Math.floor(i / width) + n) % 4) * 4 +
                  (((i % width) + n) % 4)
              ] +
                0.5) *
                255) /
                16
                ? 255
                : 0;
          sums[n] += planes[n][i] = Math.round(value);
        }
      }
      files.forEach((f, n) => {
        fs.appendFileSync(f, planes[n]);
        checksums[n].update(planes[n]);
      });
      done += width * rows * planes.length;
      progress(Math.floor((done / bytes) * 100));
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
      'mm}</style><section style="page:p' +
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
  };
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(report, null, 2));
  return report.coverageM2;
}
module.exports = { inspect, rip, header };
