const fs = require("node:fs/promises");
const path = require("node:path");
const zlib = require("node:zlib");
const { randomUUID } = require("node:crypto");
const { readBands } = require("./controller.cjs");
const { modes } = require("./layout.js");
const { resolveSpotName } = require("./output.cjs");

// Escape special characters per PDF 1.4 Name object rules (#XX hex encoding).
function encodePdfName(name) {
  let out = "";
  for (let i = 0; i < name.length; i++) {
    const ch = name.charCodeAt(i);
    if (
      ch < 0x21 ||
      ch > 0x7e ||
      "#/%()<>[]{}\\".includes(name[i])
    ) {
      out += "#" + ch.toString(16).toUpperCase().padStart(2, "0");
    } else {
      out += name[i];
    }
  }
  return out;
}

function fmt(n) {
  return Number(n.toFixed(4)).toString();
}

// Stream panels into a spec-compliant Print-Ready PDF 1.4 with CMYK process
// bands and overprinted named /Separation spot Image XObjects (White/Varnish).
async function exportPdf(source, target, expected, options = {}) {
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
    throw Error("Disable binary screening before exporting print-ready PDF");

  const spots = [];
  if (s.mode.startsWith("UV")) {
    if (s.white) spots.push("White");
    if (s.gloss) spots.push("Varnish");
  }
  const spotEntries = spots.map((baseName) => ({
    baseName,
    exportName: resolveSpotName(baseName, options.spotNames),
  }));
  const channels = ["C", "M", "Y", "K", ...spots];

  let iccData = null;
  if (options.iccPath) {
    const raw = await fs.readFile(options.iccPath);
    if (
      raw.toString("ascii", 16, 20) !== "CMYK" ||
      raw.toString("ascii", 36, 40) !== "acsp"
    )
      throw Error("Invalid CMYK ICC profile for PDF embedding");
    iccData = raw;
  }

  const id = randomUUID();
  const baseName = "Omega-" + id + ".pdf";
  const temp = path.join(target, "." + baseName + ".partial");
  const finalPath = path.join(target, baseName);
  const fd = await fs.open(temp, "wx");

  let offset = 0;
  const xref = [0]; // object 0 is free

  async function writeBuf(buf) {
    await fd.writeFile(buf);
    offset += buf.length;
  }

  async function writeStr(str) {
    await writeBuf(Buffer.from(str, "ascii"));
  }

  let nextObj = 1;
  function allocObj() {
    return nextObj++;
  }

  async function writeObj(num, body) {
    xref[num] = offset;
    await writeStr(num + " 0 obj\n");
    if (Buffer.isBuffer(body)) await writeBuf(body);
    else await writeStr(body);
    await writeStr("\nendobj\n");
  }

  async function writeStreamObj(num, dictEntries, dataBuf) {
    xref[num] = offset;
    const head =
      num +
      " 0 obj\n<< " +
      dictEntries +
      " /Length " +
      dataBuf.length +
      " >>\nstream\n";
    await writeStr(head);
    await writeBuf(dataBuf);
    await writeStr("\nendstream\nendobj\n");
  }

  try {
    // Binary comment marks PDF as containing binary streams per PDF 1.4 spec.
    await writeBuf(Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "binary"));

    const catalogObj = allocObj();
    const pagesObj = allocObj();
    const overprintObj = allocObj();

    await writeObj(
      overprintObj,
      "<< /Type /ExtGState /OP true /op true /OPM 1 >>",
    );

    let cmykColorSpaceRef = "/DeviceCMYK";
    if (iccData) {
      const iccStreamObj = allocObj();
      const csArrayObj = allocObj();
      const compressedIcc = zlib.deflateSync(iccData);
      await writeStreamObj(
        iccStreamObj,
        "/N 4 /Alternate /DeviceCMYK /Filter /FlateDecode",
        compressedIcc,
      );
      await writeObj(csArrayObj, "[ /ICCBased " + iccStreamObj + " 0 R ]");
      cmykColorSpaceRef = csArrayObj + " 0 R";
    }

    const spotCsObjs = {};
    for (const sp of spotEntries) {
      const tintFnObj = allocObj();
      const csObj = allocObj();
      // Subtle preview tint so spot coverage is visible in viewers without altering RIP plate name.
      const c1 = sp.baseName === "White" ? "0.18 0 0 0" : "0 0.18 0.05 0";
      await writeObj(
        tintFnObj,
        "<< /FunctionType 2 /Domain [0 1] /Range [0 1 0 1 0 1 0 1] /C0 [0 0 0 0] /C1 [" +
          c1 +
          "] /N 1 >>",
      );
      await writeObj(
        csObj,
        "[ /Separation /" +
          encodePdfName(sp.exportName) +
          " /DeviceCMYK " +
          tintFnObj +
          " 0 R ]",
      );
      spotCsObjs[sp.baseName] = csObj;
    }

    const pageObjs = [];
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

      const widthPt = (panels[i].width * 72) / 25.4;
      const heightPt = (panels[i].height * 72) / 25.4;
      const xObjRefs = [];
      const cmykDraw = [];
      const spotDraw = spotEntries.map(() => []);

      let bandIdx = 0;
      for await (const { planes, y, rows } of readBands(source, panel, i + 1, {
        channels,
        dpi: s.dpi,
      })) {
        const yPt = ((h - y - rows) / h) * heightPt;
        const bandHPt = (rows / h) * heightPt;
        const cmykBuf = Buffer.allocUnsafe(w * rows * 4);
        for (let k = 0, p = 0; k < w * rows; k++, p += 4) {
          cmykBuf[p] = planes[0][k];
          cmykBuf[p + 1] = planes[1][k];
          cmykBuf[p + 2] = planes[2][k];
          cmykBuf[p + 3] = planes[3][k];
        }
        const imgName = "Img" + bandIdx + "C";
        const imgObj = allocObj();
        await writeStreamObj(
          imgObj,
          "/Type /XObject /Subtype /Image /Width " +
            w +
            " /Height " +
            rows +
            " /ColorSpace " +
            cmykColorSpaceRef +
            " /BitsPerComponent 8 /Filter /FlateDecode",
          zlib.deflateSync(cmykBuf),
        );
        xObjRefs.push("/" + imgName + " " + imgObj + " 0 R");
        cmykDraw.push(
          "q " +
            fmt(widthPt) +
            " 0 0 " +
            fmt(bandHPt) +
            " 0 " +
            fmt(yPt) +
            " cm /" +
            imgName +
            " Do Q",
        );

        for (let sIdx = 0; sIdx < spotEntries.length; sIdx++) {
          const sp = spotEntries[sIdx];
          const spName = "Img" + bandIdx + "S" + sIdx;
          const spObj = allocObj();
          await writeStreamObj(
            spObj,
            "/Type /XObject /Subtype /Image /Width " +
              w +
              " /Height " +
              rows +
              " /ColorSpace " +
              spotCsObjs[sp.baseName] +
              " 0 R /BitsPerComponent 8 /Filter /FlateDecode",
            zlib.deflateSync(planes[4 + sIdx]),
          );
          xObjRefs.push("/" + spName + " " + spObj + " 0 R");
          spotDraw[sIdx].push(
            "q /GSop gs " +
              fmt(widthPt) +
              " 0 0 " +
              fmt(bandHPt) +
              " 0 " +
              fmt(yPt) +
              " cm /" +
              spName +
              " Do Q",
          );
        }
        bandIdx++;
      }

      const contentParts = [...cmykDraw];
      for (const draws of spotDraw) contentParts.push(...draws);
      const contentBuf = zlib.deflateSync(
        Buffer.from(contentParts.join("\n") + "\n", "ascii"),
      );
      const contentObj = allocObj();
      await writeStreamObj(
        contentObj,
        "/Filter /FlateDecode",
        contentBuf,
      );

      const pageObj = allocObj();
      pageObjs.push(pageObj);
      await writeObj(
        pageObj,
        "<< /Type /Page /Parent " +
          pagesObj +
          " 0 R /MediaBox [0 0 " +
          fmt(widthPt) +
          " " +
          fmt(heightPt) +
          "] /Resources << /ExtGState << /GSop " +
          overprintObj +
          " 0 R >> /XObject << " +
          xObjRefs.join(" ") +
          " >> >> /Contents " +
          contentObj +
          " 0 R >>",
      );
    }

    await writeObj(
      pagesObj,
      "<< /Type /Pages /Count " +
        pageObjs.length +
        " /Kids [" +
        pageObjs.map((n) => n + " 0 R").join(" ") +
        "] >>",
    );
    await writeObj(
      catalogObj,
      "<< /Type /Catalog /Pages " + pagesObj + " 0 R >>",
    );

    const xrefStart = offset;
    await writeStr("xref\n0 " + nextObj + "\n");
    await writeStr("0000000000 65535 f \n");
    for (let i = 1; i < nextObj; i++) {
      await writeStr(String(xref[i]).padStart(10, "0") + " 00000 n \n");
    }
    await writeStr(
      "trailer\n<< /Size " +
        nextObj +
        " /Root " +
        catalogObj +
        " 0 R >>\nstartxref\n" +
        xrefStart +
        "\n%%EOF\n",
    );
    await fd.sync();
    await fd.close();
    await fs.rename(temp, finalPath);
    return [baseName];
  } catch (e) {
    await fd.close().catch(() => {});
    await fs.unlink(temp).catch(() => {});
    throw e;
  }
}

module.exports = { exportPdf, encodePdfName };
