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
if (typeof module !== "undefined") module.exports = { layout, modes };
