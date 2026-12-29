const modes = {
  Flex: [3200, 0, "Frontlit banner"],
  "Eco-solvent": [1600, 0, "Adhesive vinyl"],
  UV: [2440, 1220, "Rigid board"],
  "UV DTF": [600, 0, "Transfer film"],
  Sublimation: [1620, 0, "Transfer paper"],
};
function layout(s, aspect) {
  if (
    !Object.hasOwn(modes, s.mode) ||
    ![72, 150, 300, 360, 600, 720, 1200].includes(s.dpi)
  )
    throw Error("Invalid printer settings");
  for (const key of [
    "width",
    "bed",
    "size",
    "copies",
    "gap",
    "overlap",
    "left",
    "top",
    "limit",
    "gamma",
    "crop",
    "passes",
  ]) {
    if (!Number.isFinite(s[key]) || s[key] < 0 || s[key] > 50000)
      throw Error("Check " + key);
  }
  if (
    s.size < 1 ||
    s.copies < 1 ||
    s.copies > 1000 ||
    !Number.isInteger(s.copies) ||
    s.crop >= 50 ||
    s.gamma < 0.1 ||
    s.gamma > 5 ||
    s.limit < 1 ||
    s.limit > 400 ||
    !Number.isInteger(s.passes) ||
    s.passes < 1 ||
    s.passes > 32 ||
    (s.mode === "UV" && !s.bed)
  )
    throw Error("Check size, bed, copies and ink settings");
  const w = s.size,
    h = w * (s.turn ? 1 / aspect : aspect),
    avail = s.width - s.left,
    gap = s.gap;
  if (
    avail < 1 ||
    !Number.isFinite(h) ||
    h < 0.1 ||
    h > 50000 ||
    (s.bed && h + s.top > s.bed)
  )
    throw Error("Artwork exceeds printable height or origin");
  const cols = Math.max(1, Math.floor((avail + gap) / (w + gap))),
    rows = Math.ceil(s.copies / cols);
  const per = s.bed ? Math.floor((s.bed - s.top + gap) / (h + gap)) : rows;
  if (w > avail && s.overlap >= avail)
    throw Error("Overlap must be smaller than printable width");
  const tiles =
    w <= avail ? 1 : 1 + Math.ceil((w - avail) / (avail - s.overlap));
  if (tiles * Math.ceil(rows / per) > 500) throw Error("More than 500 panels");
  const pages = [];
  for (let row = 0; row < rows; row += per) {
    for (let t = 0; t < tiles; t++) {
      const offset = t * (avail - s.overlap),
        items = [];
      for (let i = row * cols; i < Math.min(s.copies, (row + per) * cols); i++)
        items.push({
          x: s.left + (i % cols) * (w + gap) - offset,
          y: s.top + (Math.floor(i / cols) - row) * (h + gap),
        });
      const height =
        s.bed || s.top + Math.min(per, rows - row) * (h + gap) - gap;
      const px = (n) => Math.round((n * s.dpi) / 25.4);
      if (
        px(s.width) < 1 ||
        px(height) < 1 ||
        px(s.width) > 150000 ||
        px(height) * px(s.width) > 4e9
      )
        throw Error("Panel too large for TIFF. Reduce DPI or copies.");
      pages.push({ items, height, width: s.width, w, h, offset, cols });
    }
  }
  return pages;
}
function validateCommon(s) {
  if (
    !Object.hasOwn(modes, s.mode) ||
    ![72, 150, 300, 360, 600, 720, 1200].includes(s.dpi)
  )
    throw Error("Invalid printer settings");
  for (const key of [
    "width",
    "bed",
    "gap",
    "left",
    "top",
    "limit",
    "gamma",
    "crop",
    "passes",
  ]) {
    if (!Number.isFinite(s[key]) || s[key] < 0 || s[key] > 50000)
      throw Error("Check " + key);
  }
  if (
    s.crop >= 50 ||
    s.gamma < 0.1 ||
    s.gamma > 5 ||
    s.limit < 1 ||
    s.limit > 400 ||
    !Number.isInteger(s.passes) ||
    s.passes < 1 ||
    s.passes > 32 ||
    (s.mode === "UV" && !s.bed)
  )
    throw Error("Check size, bed, copies and ink settings");
  if (s.width - s.left < 1)
    throw Error("Artwork exceeds printable height or origin");
}

function nestLayout(s, items) {
  validateCommon(s);
  if (!Array.isArray(items) || !items.length)
    throw Error("Add at least one artwork to nest");
  const avail = s.width - s.left;
  const gap = s.gap;
  const px = (n) => Math.round((n * s.dpi) / 25.4);
  const maxRollHeight = Math.min(
    50000,
    Math.floor((4e9 / Math.max(1, px(s.width))) * (25.4 / s.dpi)),
  );
  const binH = s.bed ? s.bed - s.top : maxRollHeight - s.top;
  if (binH < 1) throw Error("Printable height is too small");

  const rects = [];
  items.forEach((it, itemIndex) => {
    const copies = Number(it.copies ?? 1);
    const size = Number(it.size);
    const aspect = Number(it.aspect);
    const turn = Boolean(it.turn);
    const allowRotate = Boolean(it.allowRotate);
    if (!Number.isInteger(copies) || copies < 1 || copies > 1000)
      throw Error("Invalid copies for " + (it.name || "item " + (itemIndex + 1)));
    if (!Number.isFinite(size) || size < 1 || size > 50000)
      throw Error("Invalid size for " + (it.name || "item " + (itemIndex + 1)));
    if (!Number.isFinite(aspect) || aspect <= 0)
      throw Error("Invalid aspect for " + (it.name || "item " + (itemIndex + 1)));
    const w = size;
    const h = size * (turn ? 1 / aspect : aspect);
    if (!Number.isFinite(h) || h < 0.1 || h > 50000)
      throw Error("Artwork height out of range");
    const fitsNormal = w <= avail && h <= binH;
    const fitsRotated = allowRotate && h <= avail && w <= binH;
    if (!fitsNormal && !fitsRotated)
      throw Error(
        (it.name || "Artwork") + " exceeds printable media dimensions",
      );
    for (let c = 0; c < copies; c++) {
      rects.push({ itemIndex, w, h, rotated: turn, allowRotate });
      if (rects.length > 1000)
        throw Error("Nested sheet exceeds 1000 total copies");
    }
  });

  // Sort tallest/largest area first for deterministic packing efficiency.
  rects.sort((a, b) => {
    const ma = Math.max(a.w, a.h),
      mb = Math.max(b.w, b.h);
    if (Math.abs(mb - ma) > 0.01) return mb - ma;
    return b.w * b.h - a.w * a.h;
  });

  function createBin() {
    return {
      placed: [],
      free: [{ x: 0, y: 0, w: avail + gap, h: binH + gap }],
      usedBottom: 0,
    };
  }

  function findBest(bin, rw, rh, allowRotate) {
    let best = null;
    for (let i = 0; i < bin.free.length; i++) {
      const f = bin.free[i];
      const orientations = allowRotate
        ? [
            { w: rw, h: rh, rot: false },
            { w: rh, h: rw, rot: true },
          ]
        : [{ w: rw, h: rh, rot: false }];
      for (const o of orientations) {
        const fw = o.w + gap;
        const fh = o.h + gap;
        if (fw <= f.w + 1e-9 && fh <= f.h + 1e-9) {
          const leftW = f.w - fw;
          const leftH = f.h - fh;
          const shortSide = Math.min(leftW, leftH);
          const longSide = Math.max(leftW, leftH);
          const scoreY = f.y;
          if (
            !best ||
            scoreY < best.scoreY - 1e-6 ||
            (Math.abs(scoreY - best.scoreY) <= 1e-6 &&
              (shortSide < best.shortSide - 1e-6 ||
                (Math.abs(shortSide - best.shortSide) <= 1e-6 &&
                  longSide < best.longSide)))
          ) {
            best = {
              freeIndex: i,
              x: f.x,
              y: f.y,
              w: o.w,
              h: o.h,
              fw,
              fh,
              rot: o.rot,
              shortSide,
              longSide,
              scoreY,
            };
          }
        }
      }
    }
    return best;
  }

  function splitFree(bin, best) {
    const f = bin.free.splice(best.freeIndex, 1)[0];
    const rightW = f.w - best.fw;
    const bottomH = f.h - best.fh;
    // Guillotine split along the shorter leftover axis to keep larger usable regions.
    if (rightW < bottomH) {
      if (rightW > 0.01)
        bin.free.push({ x: f.x + best.fw, y: f.y, w: rightW, h: best.fh });
      if (bottomH > 0.01)
        bin.free.push({ x: f.x, y: f.y + best.fh, w: f.w, h: bottomH });
    } else {
      if (rightW > 0.01)
        bin.free.push({ x: f.x + best.fw, y: f.y, w: rightW, h: f.h });
      if (bottomH > 0.01)
        bin.free.push({ x: f.x, y: f.y + best.fh, w: best.fw, h: bottomH });
    }
  }

  const bins = [createBin()];
  for (const r of rects) {
    let chosenBin = null;
    let chosenFit = null;
    for (const bin of bins) {
      const fit = findBest(bin, r.w, r.h, r.allowRotate);
      if (fit) {
        chosenBin = bin;
        chosenFit = fit;
        break;
      }
    }
    if (!chosenBin) {
      if (bins.length >= 500) throw Error("More than 500 panels");
      chosenBin = createBin();
      bins.push(chosenBin);
      chosenFit = findBest(chosenBin, r.w, r.h, r.allowRotate);
      if (!chosenFit) throw Error("Artwork cannot fit on media panel");
    }
    chosenBin.placed.push({
      x: s.left + chosenFit.x,
      y: s.top + chosenFit.y,
      w: chosenFit.w,
      h: chosenFit.h,
      rotated: chosenFit.rot ? !r.rotated : r.rotated,
      itemIndex: r.itemIndex,
    });
    if (chosenFit.y + chosenFit.h > chosenBin.usedBottom)
      chosenBin.usedBottom = chosenFit.y + chosenFit.h;
    splitFree(chosenBin, chosenFit);
  }

  let usedArea = 0;
  let totalArea = 0;
  const pages = bins.map((bin) => {
    const height = s.bed ? s.bed : Math.max(1, s.top + bin.usedBottom);
    if (
      px(s.width) < 1 ||
      px(height) < 1 ||
      px(s.width) > 150000 ||
      px(height) * px(s.width) > 4e9
    )
      throw Error("Panel too large for TIFF. Reduce DPI or copies.");
    totalArea += s.width * height;
    for (const p of bin.placed) usedArea += p.w * p.h;
    return {
      items: bin.placed,
      width: s.width,
      height,
      w: s.width,
      h: height,
      offset: 0,
      cols: 1,
    };
  });

  return {
    pages,
    utilization: totalArea > 0 ? Math.min(1, usedArea / totalArea) : 0,
  };
}

if (typeof module !== "undefined")
  module.exports = { layout, nestLayout, modes };
