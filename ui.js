const $ = (id) => document.getElementById(id),
  f = $("setup").elements,
  { call, listen } = window.press;
let art,
  img,
  icc,
  zoom = 1,
  valid = false,
  version = 0,
  machines = [],
  activeMachine = null,
  detectedEndpoint = null,
  nestItems = [],
  loadedAdapters = [];
const note = (text) => ($("note").textContent = text);
window.onunhandledrejection = (e) => note(e.reason?.message || String(e.reason));

function settings() {
  const s = {
    profile: icc?.file,
    profileName: icc?.name,
    machineId: activeMachine?.id || null,
    page: Number($("page").value) || 1,
  };
  for (const el of f)
    if (el.name)
      s[el.name] =
        el.type === "checkbox"
          ? el.checked
          : el.type === "number" || el.name === "dpi"
            ? Number(el.value || NaN)
            : el.value;
  s.whiteChoke = Math.max(0, Math.min(10, Math.round(Number(s.whiteChoke) || 0)));
  s.channelLimits = {
    C: Number.isFinite(s.limitC) ? s.limitC : 100,
    M: Number.isFinite(s.limitM) ? s.limitM : 100,
    Y: Number.isFinite(s.limitY) ? s.limitY : 100,
    K: Number.isFinite(s.limitK) ? s.limitK : 100,
    White: Number.isFinite(s.limitWhite) ? s.limitWhite : 100,
    Varnish: Number.isFinite(s.limitVarnish) ? s.limitVarnish : 100,
  };
  return s;
}

function options(el, n, label) {
  if (el.length === n) return;
  el.replaceChildren();
  for (let i = 1; i <= n; i++) el.add(new Option(label + " " + i, i));
  el.hidden = n < 2;
}

function applyChannelPreview(ctx, width, height, viewMode, s) {
  if (viewMode === "rgb" || width <= 0 || height <= 0) return;
  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;
  const whiteMode = s.whiteMode || "opacity";
  const glossMode = s.glossMode || "opacity";
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i],
      g = d[i + 1],
      b = d[i + 2],
      a = d[i + 3] / 255;
    if (a === 0 && viewMode !== "White") continue;
    const rn = r / 255,
      gn = g / 255,
      bn = b / 255;
    const k = 1 - Math.max(rn, gn, bn);
    const inv = k < 1 ? 1 / (1 - k) : 0;
    const c = (1 - rn - k) * inv;
    const m = (1 - gn - k) * inv;
    const y = (1 - bn - k) * inv;
    if (viewMode === "C") {
      const ink = Math.round(c * a * 255);
      d[i] = 255 - ink;
      d[i + 1] = 255;
      d[i + 2] = 255;
      d[i + 3] = 255;
    } else if (viewMode === "M") {
      const ink = Math.round(m * a * 255);
      d[i] = 255;
      d[i + 1] = 255 - ink;
      d[i + 2] = 255;
      d[i + 3] = 255;
    } else if (viewMode === "Y") {
      const ink = Math.round(y * a * 255);
      d[i] = 255;
      d[i + 1] = 255;
      d[i + 2] = 255 - ink;
      d[i + 3] = 255;
    } else if (viewMode === "K") {
      const v = Math.round(255 - k * a * 255);
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    } else if (viewMode === "White") {
      let w = 0;
      if (whiteMode === "nonwhite")
        w = a * Math.min(1, (255 - Math.min(r, g, b)) / 24);
      else if (whiteMode === "flood") w = 1;
      else if (whiteMode === "inverse") w = 1 - a;
      else w = a;
      const v = Math.round(255 - w * 200);
      d[i] = v;
      d[i + 1] = Math.round(255 - w * 110);
      d[i + 2] = 255;
      d[i + 3] = 255;
    } else if (viewMode === "Varnish") {
      let gv = 0;
      if (glossMode === "nonwhite")
        gv = a * Math.min(1, (255 - Math.min(r, g, b)) / 24);
      else if (glossMode === "flood") gv = 1;
      else gv = a;
      d[i] = Math.round(255 - gv * 40);
      d[i + 1] = Math.round(255 - gv * 120);
      d[i + 2] = Math.round(255 - gv * 220);
      d[i + 3] = 255;
    } else if (viewMode === "limit") {
      const tac = (c + m + y + k) * a * 100;
      if (tac > s.limit) {
        d[i] = 225;
        d[i + 1] = 45;
        d[i + 2] = 45;
      } else if (tac > s.limit * 0.85) {
        d[i] = 245;
        d[i + 1] = 190;
        d[i + 2] = 40;
      } else {
        const gVal = Math.round(240 - Math.min(200, tac * 0.6));
        d[i] = gVal;
        d[i + 1] = gVal;
        d[i + 2] = gVal;
      }
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

function preview() {
  const s = settings();
  f.white.disabled = f.gloss.disabled = !s.mode.startsWith("UV");
  f.whiteMode.disabled = f.whiteChoke.disabled = f.white.disabled || !s.white;
  f.glossMode.disabled = f.gloss.disabled || !s.gloss;
  $("warning").hidden = f.white.disabled;
  f.driver.disabled =
    !navigator.userAgent.includes("Windows") ||
    (!f.white.disabled && (s.white || s.gloss));
  if (f.driver.disabled) f.driver.checked = false;
  $("profile").textContent = icc?.name || "Generic CMYK · Load ICC";
  $("clear").hidden = !icc;
  valid = false;
  $("queue").disabled = true;
  if (!img && !nestItems.length) return;
  const c = document.querySelector("canvas");
  try {
    if (!img) return;
    const pages = layout(s, art.aspect);
    options($("panel"), pages.length, "Panel");
    const p = pages[Number($("panel").value) - 1] || pages[0];
    const stage = $("stage"),
      scale =
        Math.min(
          (stage.clientWidth - 74) / p.width,
          (stage.clientHeight - 74) / p.height,
        ) * zoom;
    const k = Math.min(scale * 2, 4096 / Math.max(p.width, p.height));
    c.width = Math.max(1, Math.round(p.width * k));
    c.height = Math.max(1, Math.round(p.height * k));
    c.style.width = p.width * scale + "px";
    c.style.height = p.height * scale + "px";
    const ctx = c.getContext("2d");
    ctx.scale(k, k);
    ctx.beginPath();
    ctx.rect(s.left, 0, p.width - s.left, p.height);
    ctx.clip();
    for (const { x, y } of p.items) {
      ctx.save();
      ctx.translate(x + (s.mirror ? p.w : 0), y);
      if (s.mirror) ctx.scale(-1, 1);
      if (s.turn) {
        ctx.translate(p.w, 0);
        ctx.rotate(Math.PI / 2);
      }
      const a = s.crop / 100,
        w = img.width,
        h = img.height;
      ctx.drawImage(
        img,
        w * a,
        h * a,
        w * (1 - 2 * a),
        h * (1 - 2 * a),
        0,
        0,
        s.turn ? p.h : p.w,
        s.turn ? p.w : p.h,
      );
      ctx.restore();
      if (s.marks) {
        ctx.lineWidth = 0.25;
        ctx.strokeStyle = "#000";
        const x0 = Math.max(s.left, x),
          x1 = Math.min(p.width, x + p.w);
        if (s.markStyle === "inside") {
          const lx = Math.min(4, p.w / 2),
            ly = Math.min(4, p.h / 2);
          ctx.beginPath();
          ctx.moveTo(x0, y + ly); ctx.lineTo(x0, y); ctx.lineTo(x0 + lx, y);
          ctx.moveTo(x1 - lx, y); ctx.lineTo(x1, y); ctx.lineTo(x1, y + ly);
          ctx.moveTo(x0, y + p.h - ly); ctx.lineTo(x0, y + p.h); ctx.lineTo(x0 + lx, y + p.h);
          ctx.moveTo(x1 - lx, y + p.h); ctx.lineTo(x1, y + p.h); ctx.lineTo(x1, y + p.h - ly);
          ctx.stroke();
        } else {
          for (const xx of [x0, x1])
            for (const yy of [y, y + p.h]) {
              ctx.beginPath();
              ctx.moveTo(xx - 4, yy);
              ctx.lineTo(xx + 4, yy);
              ctx.moveTo(xx, yy - 4);
              ctx.lineTo(xx, yy + 4);
              ctx.stroke();
            }
        }
      }
    }
    const viewMode = $("viewChannel").value;
    if (viewMode !== "rgb") {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      applyChannelPreview(ctx, c.width, c.height, viewMode, s);
    }
    const area = pages.reduce((n, p) => n + (p.width * p.height) / 1e6, 0);
    $("measure").textContent =
      p.width +
      " × " +
      Number(p.height.toFixed(2)) +
      " mm  ·  " +
      pages.length +
      " panel(s)  ·  " +
      area.toFixed(3) +
      " m²";
    $("percent").textContent =
      zoom === 1 ? "100%" : Math.round(zoom * 100) + "%";
    let ppiNote = "";
    if (art.pixelWidth && !String(art.colorSpace || "").includes("pdf")) {
      const effPpi = Math.round(art.pixelWidth / (p.w / 25.4));
      ppiNote =
        " · ~" + effPpi + " ppi" + (effPpi < 100 ? " (low res)" : "");
    }
    note(
      "Artwork " +
        p.w +
        " × " +
        Number(p.h.toFixed(2)) +
        " mm · " +
        s.dpi +
        " dpi" +
        ppiNote,
    );
    $("queue").disabled = false;
    valid = true;
  } catch (e) {
    note(e.message);
    c.removeAttribute("width");
    $("measure").textContent = "Check layout";
  }
}

for (const m of Object.keys(modes)) {
  f.mode.add(new Option(m, m));
  $("machineForm").elements.mode.add(new Option(m, m));
}

async function loadMachines() {
  const mode = f.mode.value;
  machines = await call("listMachines");
  const filtered = machines.filter((m) => m.mode === mode);
  const sel = $("machine");
  const prev = sel.value;
  sel.replaceChildren();
  for (const m of filtered) sel.add(new Option(m.name, m.id));
  if (filtered.some((m) => m.id === prev)) sel.value = prev;
  activeMachine = filtered.find((m) => m.id === sel.value) || filtered[0] || null;
  updateMachineNotes();
}

function renderTelemetry(tel) {
  const box = $("telemetryBox");
  box.hidden = false;
  box.replaceChildren();
  const head = document.createElement("div");
  head.className = "tel-head";
  const pill = document.createElement("span");
  pill.className = "pill " + (tel.reachable ? (tel.state === "stopped" ? "low" : "high") : "low");
  pill.textContent = tel.reachable ? tel.state : "unreachable";
  const src = document.createElement("strong");
  src.textContent = tel.model || (tel.sources?.length ? tel.sources.join(" + ").toUpperCase() : "No response");
  head.append(pill, src);
  box.append(head);

  if (tel.consoleMessage) {
    const cm = document.createElement("div");
    cm.className = "detect-meta";
    cm.textContent = tel.consoleMessage;
    box.append(cm);
  }
  if (tel.sources?.length) {
    const srcLine = document.createElement("div");
    srcLine.className = "detect-meta";
    srcLine.textContent = "Sources: " + tel.sources.join(", ").toUpperCase();
    box.append(srcLine);
  }
  for (const s of tel.supplies || []) {
    const row = document.createElement("div");
    row.className = "ink-row";
    const lbl = document.createElement("span");
    lbl.textContent = s.name;
    const track = document.createElement("div");
    track.className = "ink-track";
    const fill = document.createElement("div");
    fill.className = "ink-fill" + (s.percent !== null && s.percent <= 15 ? " low" : "");
    fill.style.width = (s.percent !== null ? s.percent : 0) + "%";
    track.append(fill);
    const val = document.createElement("span");
    val.textContent = s.status || (s.percent !== null ? s.percent + "%" : "—");
    row.append(lbl, track, val);
    box.append(row);
  }
  for (const a of tel.alerts || []) {
    const al = document.createElement("div");
    al.className = "detect-meta";
    al.textContent = (a.severity === "critical" ? "⚠ " : "ℹ ") + a.message;
    box.append(al);
  }
}

function updateMachineNotes() {
  const m = activeMachine;
  $("telemetryBox").hidden = true;
  if (!m) {
    $("machineNotes").textContent = "";
    $("openDriver").hidden = true;
    $("openSdk").hidden = true;
    $("openHotFolder").hidden = true;
    $("checkStatus").hidden = true;
    return;
  }
  const badge =
    m.verificationStatus === "verified-rip-bridge"
      ? "[Verified RIP spec] "
      : m.verificationStatus === "custom"
        ? "[Custom] "
        : "[Vendor-supplied] ";
  $("machineNotes").textContent =
    badge + (m.ripSoftware ? m.ripSoftware + " · " : "") + (m.notes || "");
  $("openDriver").hidden = !m.driverUrl;
  $("openSdk").hidden = !m.sdkUrl;
  $("openHotFolder").hidden = !m.hotFolder;
  $("checkStatus").hidden = !(m.host || m.ippUrl);
}
$("openDriver").onclick = () => {
  if (activeMachine?.id && activeMachine?.driverUrl)
    call("openDriverUrl", activeMachine.id);
};
$("openSdk").onclick = () => {
  if (activeMachine?.id && activeMachine?.sdkUrl)
    call("openSdkUrl", activeMachine.id);
};
$("openHotFolder").onclick = () => {
  if (activeMachine?.id && activeMachine?.hotFolder)
    call("openMachineFolder", activeMachine.id);
};
$("checkStatus").onclick = async () => {
  if (!activeMachine || !(activeMachine.host || activeMachine.ippUrl)) return;
  const btn = $("checkStatus");
  btn.disabled = true;
  btn.textContent = "Checking…";
  try {
    const tel = await call("queryTelemetry", { machineId: activeMachine.id });
    renderTelemetry(tel);
  } catch (e) {
    note(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Check live status (SNMP / IPP)";
  }
};

function applyMachine(m) {
  if (!m) return;
  activeMachine = m;
  f.width.value = m.width;
  f.bed.value = m.bed;
  f.media.value = m.media;
  f.dpi.value = m.defaultDpi;
  f.white.checked = Boolean(m.white) && m.mode.startsWith("UV");
  f.gloss.checked = Boolean(m.gloss) && m.mode.startsWith("UV");
  f.mirror.checked = Boolean(m.mirror);
  f.passes.value = m.passes || 4;
  updateMachineNotes();
  preview();
}

$("machine").onchange = () => {
  const m = machines.find((x) => x.id === $("machine").value);
  if (m) applyMachine(m);
};

async function listProfiles() {
  const mode = f.mode.value;
  const entries = await call("profileList", mode);
  if (mode !== f.mode.value) return;
  const lib = $("library");
  lib.replaceChildren(
    new Option(
      entries.length
        ? "Choose machine and pass count"
        : "No verified flex profile",
      "",
    ),
  );
  const groups = new Map();
  for (const item of entries) {
    if (!groups.has(item.source)) {
      const group = document.createElement("optgroup");
      group.label = item.source.slice(0, -4);
      lib.append(group);
      groups.set(item.source, group);
    }
    groups.get(item.source).append(new Option(item.file, item.file));
  }
  lib.disabled = !entries.length;
  $("applyPack").disabled = !entries.length;
}

$("applyPack").onclick = async () => {
  const mode = f.mode.value,
    file = $("library").value;
  if (!file) return note("Choose an OEM profile first");
  const p = await call("profilePack", { mode, file });
  if (!p || mode !== f.mode.value) return;
  icc = p;
  if (p.passes) f.passes.value = p.passes;
  preview();
  note("ICC loaded. Confirm media and print mode in the OEM software.");
};

function resetMode() {
  listProfiles();
  loadMachines();
  const m = f.mode.value;
  [f.width.value, f.bed.value, f.media.value] = modes[m];
  f.white.checked = m.startsWith("UV");
  f.gloss.checked = m === "UV DTF";
  f.mirror.checked = m === "Sublimation";
  icc = null;
  preview();
}
resetMode();
f.mode.onchange = resetMode;
f.screen.onchange = () => {
  f.halftone.value = f.screen.checked ? "bayer4" : "none";
  preview();
};
f.halftone.onchange = () => {
  f.screen.checked = f.halftone.value === "bayer4";
  preview();
};
$("setup").oninput = preview;
$("setup").onsubmit = (e) => e.preventDefault();
$("viewChannel").onchange = preview;
$("profile").onclick = async () => {
  icc = (await call("profile")) || icc;
  preview();
};
$("clear").onclick = () => {
  icc = null;
  preview();
};
$("save").onclick = async () => {
  await call("savePreset", settings());
  note("Saved preset for " + f.mode.value);
};

function restore(s) {
  for (const el of f)
    if (el.name && Object.hasOwn(s, el.name))
      el[el.type === "checkbox" ? "checked" : "value"] = s[el.name];
  if (s.channelLimits) {
    for (const [k, v] of Object.entries(s.channelLimits)) {
      const inp = f["limit" + k];
      if (inp) inp.value = v;
    }
  }
  listProfiles();
  loadMachines();
  icc = s.profile ? { file: s.profile, name: s.profileName } : null;
  preview();
}

$("load").onclick = async () => {
  const s = await call("loadPreset", f.mode.value);
  if (s) restore(s);
  else note("No saved preset for this workflow");
};

$("nativeSize").onclick = () => {
  if (art?.physicalWidthMm) {
    f.size.value = art.physicalWidthMm;
    preview();
  }
};

async function load(file, page = 1, s) {
  const token = ++version;
  img = null;
  valid = false;
  $("queue").disabled = true;
  note("Reading artwork…");
  document.querySelector("canvas").removeAttribute("width");
  const info = await call("inspect", { file: file.file, page });
  const image = new Image();
  image.src = info.thumb;
  await image.decode();
  if (token !== version) return;
  art = { ...file, ...info };
  img = image;
  zoom = 1;
  $("name").textContent = file.name;
  $("empty").hidden = true;
  options($("page"), info.pages, "Page");
  $("page").value = page;
  $("queuePages").hidden = info.pages < 2;
  $("nativeSize").hidden = !info.physicalWidthMm;
  $("panel").replaceChildren();
  if (s) restore(s);
  preview();
}

$("queuePages").onclick = async () => {
  if (!art || art.pages < 2) return;
  const count = await call("queuePages", {
    file: art.file,
    name: art.name,
    from: 1,
    to: Math.min(art.pages, 100),
    settings: settings(),
  });
  note("Queued " + count + " page(s)");
};

$("browse").onclick = $("add").onclick = async () => {
  const file = await call("import");
  if (file) await load(file);
};
$("page").onchange = () => load(art, Number($("page").value));
$("panel").onchange = preview;
$("minus").onclick = () => {
  zoom = Math.max(0.25, zoom / 1.5);
  preview();
};
$("plus").onclick = () => {
  zoom = Math.min(16, zoom * 1.5);
  preview();
};
$("fit").onclick = () => {
  zoom = 1;
  preview();
};
window.onresize = preview;
$("queue").onclick = async () => {
  if (!valid) return;
  await call("queue", { name: art.name, file: art.file, settings: settings() });
  note("Added to queue");
};

// Gang-sheet / Nesting tray
function renderNest() {
  $("nestCount").textContent = nestItems.length;
  $("nestQueue").disabled = !nestItems.length;
  const list = $("nestList");
  list.replaceChildren();
  nestItems.forEach((it, idx) => {
    const row = document.createElement("div");
    row.className = "nest-item";
    const span = document.createElement("span");
    span.textContent =
      it.name + " · " + it.size + "mm ×" + it.copies;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "tiny";
    rm.textContent = "×";
    rm.onclick = () => {
      nestItems.splice(idx, 1);
      renderNest();
    };
    row.append(span, rm);
    list.append(row);
  });
  if (!nestItems.length) {
    $("nestStats").textContent = "";
    return;
  }
  try {
    const res = nestLayout(settings(), nestItems);
    $("nestStats").textContent =
      res.pages.length +
      " sheet(s) · " +
      (res.utilization * 100).toFixed(1) +
      "% media utilization";
  } catch (e) {
    $("nestStats").textContent = e.message;
  }
}

$("nestAdd").onclick = () => {
  if (!art) return note("Import artwork first");
  const s = settings();
  nestItems.push({
    file: art.file,
    name: art.name,
    page: s.page,
    aspect: art.aspect,
    size: s.size,
    copies: s.copies,
    turn: s.turn,
    allowRotate: true,
  });
  renderNest();
};
$("nestClear").onclick = () => {
  nestItems = [];
  renderNest();
};
$("nestQueue").onclick = async () => {
  if (!nestItems.length) return;
  await call("queueNest", {
    name: "Gang Sheet (" + nestItems.length + " artworks)",
    items: nestItems.map(({ file, name, page, size, copies, turn, allowRotate }) => ({
      file,
      name,
      page,
      size,
      copies,
      turn,
      allowRotate,
    })),
    settings: settings(),
  });
  note("Nested gang sheet added to queue");
};

$("cleanSpool").onclick = async () => {
  const res = await call("cleanupSpool");
  note(
    "Cleaned " +
      res.removedFiles +
      " file(s) (" +
      (res.freedBytes / 1048576).toFixed(1) +
      " MB freed)",
  );
};

// Custom Machine Manager dialog
function renderCustomMachines() {
  const list = $("customMachineList");
  list.replaceChildren();
  const customs = machines.filter((m) => m.custom);
  if (!customs.length) {
    const p = document.createElement("p");
    p.textContent = "No custom machines saved yet.";
    list.append(p);
    return;
  }
  for (const m of customs) {
    const row = document.createElement("div");
    row.className = "custom-m";
    const span = document.createElement("span");
    span.textContent = m.name + " (" + m.mode + " · " + m.width + "mm)";
    const del = document.createElement("button");
    del.type = "button";
    del.className = "tiny";
    del.textContent = "Delete";
    del.onclick = async () => {
      machines = await call("deleteMachine", m.id);
      renderCustomMachines();
      loadMachines();
    };
    row.append(span, del);
    list.append(row);
  }
}

$("manageMachines").onclick = () => {
  $("machineMsg").textContent = "";
  renderCustomMachines();
  $("machineDialog").showModal();
};
$("machineClose").onclick = () => $("machineDialog").close();
$("machineForm").onsubmit = async (e) => {
  e.preventDefault();
  const mf = $("machineForm").elements;
  try {
    const payload = {
      id: mf.id.value || "custom-" + Date.now(),
      name: mf.name.value,
      brand: mf.brand.value,
      mode: mf.mode.value,
      controller: mf.controller.value,
      width: Number(mf.width.value),
      bed: Number(mf.bed.value),
      defaultDpi: Number(mf.defaultDpi.value),
      white: mf.white.checked,
      gloss: mf.gloss.checked,
      mirror: mf.mirror.checked,
      spotNames: {
        White: mf.spotWhite.value || "White",
        Varnish: mf.spotVarnish.value || "Varnish",
      },
      host: mf.host.value,
      port: Number(mf.port.value) || 9100,
      lprQueue: mf.lprQueue.value,
      transports: ["hotfolder-tiff", "hotfolder-pdf", "tcp-9100", "lpr"],
    };
    machines = await call("saveMachine", payload);
    $("machineMsg").textContent = "Saved machine profile.";
    mf.name.value = "";
    renderCustomMachines();
    loadMachines();
  } catch (err) {
    $("machineMsg").textContent = err.message;
  }
};

function render({ jobs, held }) {
  $("hold").textContent = held ? "▶  Start queue" : "Ⅱ  Hold after current job";
  $("hold").onclick = () => call("hold", !held);
  $("count").textContent = jobs.length;
  $("jobs").replaceChildren();
  function node(parent, tag, text, cls = "") {
    const n = document.createElement(tag);
    n.className = cls;
    n.textContent = text;
    parent.append(n);
    return n;
  }
  if (!jobs.length)
    node(
      $("jobs"),
      "div",
      "Queued jobs and completed plates will appear here.",
      "info actions",
    );
  for (const j of jobs) {
    const box = node($("jobs"), "div", "", "job");
    node(box, "strong", j.name);
    node(
      box,
      "div",
      [
        j.settings.mode,
        j.settings.media,
        j.nestItems ? j.nestItems.length + " artworks" : "p. " + j.settings.page,
        j.nestItems ? "nested" : j.settings.copies + " copies",
      ].join(" · "),
      "info",
    );
    node(
      box,
      "strong",
      j.status + (j.status === "Ripping" ? " " + j.progress + "%" : ""),
    );
    if (j.error) node(box, "div", j.error, "info");
    if (j.coverage)
      node(
        box,
        "div",
        "Ink area (m²) · " +
          Object.entries(j.coverage)
            .map(([n, v]) => n + " " + v.toFixed(3))
            .join("  "),
        "info",
      );
    const button = (text, cmd) =>
      (node(box, "button", text).onclick = async () => {
        const err = await call(cmd, j.id);
        if (err) note(err);
      });
    if (["Queued", "Ripping"].includes(j.status)) button("Cancel", "cancel");
    else {
      if (j.status === "Ready") {
        if (j.outputStatus) node(box, "div", j.outputStatus, "info");
        if (!j.printing)
          node(box, "button", "Send to RIP").onclick = () => outputDialog(j);
        else node(box, "div", "Processing output…", "info");
        if (!j.printing)
          node(box, "button", "Native raster").onclick = () => nativeDialog(j);
        if (!j.printing && loadedAdapters.length > 0)
          node(box, "button", "Run adapter").onclick = async () => {
            try {
              const target = loadedAdapters[0];
              const msg = await call("runAdapter", {
                id: j.id,
                file: target.file,
              });
              note(msg);
            } catch (e) {
              note(e.message);
            }
          };
        if (j.rasterDir) button("Raster folder", "rasterFolder");
        button("Plates", "open");
        button("Print RGB proof", "proof");
        if (j.settings.driver) {
          if (!j.printing) button("Print via Windows", "driver");
          if (j.driverStatus) node(box, "div", j.driverStatus, "info");
        }
      }
      button("Requeue", "repeat");
      if (!j.printing) button("Delete", "delete");
      if (!j.nestItems) {
        node(box, "button", "Load").onclick = () =>
          load({ name: j.name, file: j.file }, j.settings.page, j.settings);
      }
    }
  }
}
listen(render);
call("state").then(render);
$("rawOpen").onclick = () => outputDialog(null);
$("dismiss").onclick = () => $("outputDialog").close();

async function outputDialog(job) {
  const mode = job ? job.settings.mode : f.mode.value;
  const modal = $("outputDialog"),
    submit = $("publish"),
    feedback = $("feedback");
  const key = "output-" + mode;
  const m =
    (job?.settings?.machineId &&
      machines.find((x) => x.id === job.settings.machineId)) ||
    activeMachine;
  $("vendor").value = m?.controller || localStorage.getItem(key) || "Hoson";
  $("outputTitle").textContent = job ? "Send to RIP" : "Print OEM file";
  $("outputInfo").textContent =
    mode + " · " + (job ? job.name : "Separate OEM-encoded PRN / PRT file");
  $("routeLabel").hidden = !!job;
  $("formatLabel").hidden = !job;
  $("deliverDestLabel").hidden = !job;
  $("spotOptions").hidden = !job;
  $("spotWhiteName").value = m?.spotNames?.White || "White";
  $("spotVarnishName").value = m?.spotNames?.Varnish || "Varnish";
  $("spotPolarity").value = m?.spotPolarity || "whiteIsZero";
  $("netHost").value = m?.host || detectedEndpoint?.host || "";
  $("netPort").value = m?.port || detectedEndpoint?.port || 9100;
  $("lprQueue").value = m?.lprQueue || detectedEndpoint?.lprQueue || "RAW";
  const savedIppUrl = m?.ippUrl || detectedEndpoint?.ippUrl || "";
  $("deliverIppUrl").value = savedIppUrl;
  $("rawIppUrl").value = savedIppUrl;
  $("deliverDest").value = savedIppUrl && m?.transports?.[0] === "ipp" ? "ipp" : "folder";
  let defaultRoute = "manager";
  if (!job) {
    if (m?.windowsQueue && navigator.userAgent.includes("Windows")) {
      defaultRoute = "windows";
    } else if (savedIppUrl && (m?.port === 631 || detectedEndpoint?.route === "ipp")) {
      defaultRoute = "ipp";
    } else if (m?.host) {
      defaultRoute =
        m.port === 515 ? "lpr" : m.host === "127.0.0.1" ? "manager" : "tcp";
    } else if (detectedEndpoint?.route) {
      defaultRoute = detectedEndpoint.route;
    }
  }
  $("route").value = defaultRoute;

  const update = () => {
    const route = $("route").value;
    const windows = route === "windows";
    const isNet = route === "tcp" || route === "lpr";
    const isLpr = route === "lpr";
    const isRawIpp = route === "ipp";
    const isDeliverIpp = job && $("deliverDest").value === "ipp";
    const vendor = $("vendor").value;
    const fmt = $("exportFormat").value;
    $("queueLabel").hidden = !!job || !windows;
    $("netFields").hidden = !!job || !isNet;
    $("lprQueueLabel").hidden = !isLpr;
    $("ippUrlField").hidden = !!job || !isRawIpp;
    $("deliverIppField").hidden = !isDeliverIpp;
    $("polarityLabel").hidden = !job || fmt !== "tiff";
    if (isLpr && $("netPort").value === "9100") $("netPort").value = "515";
    if (route === "tcp" && $("netPort").value === "515") $("netPort").value = "9100";

    $("outputHelp").textContent = job
      ? isDeliverIpp
        ? "Pre-flights supported formats via IPP Get-Printer-Attributes and submits verified " +
          fmt.toUpperCase() +
          " directly to CUPS / Gutenprint or an IPP-capable printer."
        : fmt === "pdf"
          ? "Exports Print-Ready PDF 1.4 with CMYK process bands and overprinted named Separation spot layers (e.g. RIIN, VersaWorks, RasterLink, ONYX, Caldera)."
          : "Use a TIFF-capable RIP folder such as RIIN Tools → Hot Folder. Export to a test folder first. Check CMYK, spot names and scale. A watched folder may start a print."
      : windows
        ? "Only use an installed queue approved for this exact RAW format."
        : route === "tcp"
          ? "Streams a pre-encoded PRN/PRT directly to a TCP/IP RAW port (default 9100)."
          : route === "lpr"
            ? "Submits a pre-encoded PRN/PRT via RFC 1179 LPR/LPD protocol with ACK verification."
            : route === "ipp"
              ? "Submits a pre-encoded PRN/PRT/PS/PCL via RFC 8010/8011 IPP Print-Job (port 631)."
              : vendor === "BYHX"
                ? "Select a BYHX PRN and the hot folder configured in Printer Manager. No file conversion."
                : vendor === "Hoson"
                  ? "Start PrintExp and verify it is listening on this PC at 127.0.0.1:9100. Only use files encoded for that exact printer."
                  : vendor === "Senyang"
                    ? "Armyjet SY documents a local receiver on 127.0.0.1:9100. SY identity is unconfirmed. Only proceed if your Senyang supplier confirms this configuration."
                    : "Verify the local OEM receiver on 127.0.0.1:9100 before sending pre-encoded files.";
    submit.textContent = job
      ? isDeliverIpp
        ? "Send via IPP"
        : "Choose folder"
      : !windows && !isNet && !isRawIpp && vendor === "BYHX"
        ? "Select PRN"
        : "Select PRN / PRT";
    feedback.textContent = "";
  };
  $("route").onchange =
    $("vendor").onchange =
    $("exportFormat").onchange =
    $("deliverDest").onchange =
      update;
  update();
  modal.showModal();
  if (!job) {
    $("printer").replaceChildren();
    $("route").options[1].disabled = !navigator.userAgent.includes("Windows");
    if (navigator.userAgent.includes("Windows"))
      call("printers")
        .then((printers) => {
          $("printer").replaceChildren(
            ...printers.map((n) => new Option(n, n)),
          );
          $("printer").selectedIndex = -1;
        })
        .catch(() => {
          $("route").options[1].disabled = true;
        });
  }
  submit.disabled = false;
  submit.onclick = async () => {
    const vendor = $("vendor").value;
    localStorage.setItem(key, vendor);
    submit.disabled = true;
    $("dismiss").disabled = true;
    modal.oncancel = (e) => e.preventDefault();
    feedback.textContent = "Waiting for output…";
    try {
      if (job) {
        const destination = $("deliverDest").value;
        if (destination === "ipp" && !$("deliverIppUrl").value.trim())
          throw Error("Enter an IPP printer URL first.");
        await call("deliver", {
          id: job.id,
          vendor,
          destination,
          ippUrl: $("deliverIppUrl").value.trim(),
          format: $("exportFormat").value,
          spotNames: {
            White: $("spotWhiteName").value.trim() || "White",
            Varnish: $("spotVarnishName").value.trim() || "Varnish",
          },
          spotPolarity: $("spotPolarity").value,
          embedIcc: $("embedIcc").checked,
        });
        modal.close();
      } else {
        const route = $("route").value;
        if (route === "windows" && !$("printer").value)
          throw Error("Choose a Windows queue first.");
        if (route === "ipp" && !$("rawIppUrl").value.trim())
          throw Error("Enter an IPP URL first.");
        feedback.textContent =
          (await call("raw", {
            mode,
            vendor,
            route,
            queue: $("printer").value,
            host: $("netHost").value.trim(),
            port: Number($("netPort").value),
            lprQueue: $("lprQueue").value.trim(),
            ippUrl: $("rawIppUrl").value.trim(),
          })) || "Cancelled";
      }
    } catch (e) {
      feedback.textContent = e.message;
    } finally {
      submit.disabled = false;
      $("dismiss").disabled = false;
      modal.oncancel = null;
    }
  };
}

const DROP_PRESETS = {
  uniform: [0, 85, 170, 255],
  light: [0, 64, 150, 255],
  dense: [0, 96, 185, 255],
};

function nativeDialog(job) {
  const dialog = $("rasterDialog"),
    msg = $("rasterMessage"),
    submit = $("encode");
  const s = job.settings;
  $("rasterName").textContent =
    job.name + " · " + s.mode + " · " + s.passes + " passes";
  $("vertical").replaceChildren(
    ...[1, 2, 3, 4].map((n) => new Option(s.dpi + " × " + s.dpi * n + " dpi", n)),
  );
  $("inkOrder").value = Object.keys(job.coverage).join(", ");
  const isScreened = Boolean(s.screen || (s.halftone && s.halftone !== "none"));
  submit.disabled = isScreened;
  msg.textContent = isScreened
    ? "Disable binary screening and re-RIP this job first."
    : "";
  $("rasterClose").onclick = () => dialog.close();
  submit.onclick = async () => {
    submit.disabled = true;
    $("rasterClose").disabled = true;
    dialog.oncancel = (e) => e.preventDefault();
    msg.textContent = "Verifying plates and packing rows…";
    try {
      const dir = await call("encode", {
        id: job.id,
        vertical: Number($("vertical").value),
        screening: $("rasterScreening").value,
        drops: DROP_PRESETS[$("rasterDrops").value] || DROP_PRESETS.uniform,
        order: $("inkOrder")
          .value.split(",")
          .map((x) => x.trim()),
      });
      msg.textContent =
        "Saved " + dir + ". Close and select Raster folder to inspect.";
    } catch (e) {
      msg.textContent = e.message;
      submit.disabled = false;
    } finally {
      dialog.oncancel = null;
      $("rasterClose").disabled = false;
    }
  };
  dialog.showModal();
}

// USB & LAN machine auto-detection dialog (read-only discovery)
function renderDetectedDevices(res) {
  const box = $("detectResults");
  box.replaceChildren();
  const status = $("detectStatus");
  const warn = res.warnings?.length ? " (" + res.warnings.join("; ") + ")" : "";
  status.textContent =
    (res.devices?.length || 0) + " device(s) found." + warn;
  if (!res.devices?.length) {
    const empty = document.createElement("p");
    empty.className = "info";
    empty.textContent =
      "No printers detected. Check USB cable, power, firewall rules, or enter an explicit IP / subnet above.";
    box.append(empty);
    return;
  }
  for (const dev of res.devices) {
    const card = document.createElement("div");
    card.className = "detect-card";

    const top = document.createElement("div");
    top.className = "detect-top";
    const tPill = document.createElement("span");
    tPill.className = "pill";
    tPill.textContent = dev.transport === "queue" ? "OS QUEUE" : dev.transport.toUpperCase();
    const cPill = document.createElement("span");
    const conf = dev.match?.confidence || "low";
    cPill.className = "pill " + conf;
    cPill.textContent = conf;
    const title = document.createElement("strong");
    title.textContent = dev.name || dev.host || "Unknown device";
    top.append(tPill, cPill, title);
    card.append(top);

    const endpointText =
      dev.transport === "lan"
        ? dev.ippUrl ||
          dev.host + ":" + dev.port + (dev.lprQueue ? " / " + dev.lprQueue : "")
        : dev.transport === "usb"
          ? "USB " + (dev.vid || "????") + ":" + (dev.pid || "????")
          : dev.ippUrl || "Queue: " + (dev.queue || dev.name);
    const meta1 = document.createElement("div");
    meta1.className = "detect-meta";
    meta1.textContent = [endpointText, dev.model || dev.sysDescr]
      .filter(Boolean)
      .join(" · ");
    card.append(meta1);

    const meta2 = document.createElement("div");
    meta2.className = "detect-meta";
    meta2.textContent =
      "Suggested profile: " +
      (dev.match?.machineName || "Generic") +
      " — " +
      (dev.match?.reason || "");
    card.append(meta2);

    const actions = document.createElement("div");
    actions.className = "detect-actions";

    const installBtn = document.createElement("button");
    installBtn.type = "button";
    installBtn.className = "tiny primary";
    installBtn.textContent = "1-Click Install";
    installBtn.onclick = async () => {
      installBtn.disabled = true;
      const prevLabel = installBtn.textContent;
      installBtn.textContent = "Installing…";
      try {
        const installed = await call("installDetectedMachine", dev);
        machines = installed.machines || machines;
        f.mode.value = installed.machine.mode;
        await loadMachines();
        $("machine").value = installed.machine.id;
        applyMachine(installed.machine);
        const isWin = navigator.userAgent.includes("Windows");
        if (installed.machine.ippUrl && (installed.machine.port === 631 || !isWin)) {
          detectedEndpoint = {
            host: installed.machine.host || "",
            port: installed.machine.port || 631,
            lprQueue: installed.machine.lprQueue || "",
            ippUrl: installed.machine.ippUrl,
            route: "ipp",
          };
        } else if (installed.machine.windowsQueue) {
          detectedEndpoint = {
            host: "",
            port: 9100,
            lprQueue: "",
            ippUrl: installed.machine.ippUrl || "",
            queue: installed.machine.windowsQueue,
            route: "windows",
          };
        } else if (installed.machine.host) {
          detectedEndpoint = {
            host: installed.machine.host,
            port: installed.machine.port || 9100,
            lprQueue: installed.machine.lprQueue || "",
            ippUrl: installed.machine.ippUrl || "",
            route:
              installed.machine.port === 515
                ? "lpr"
                : installed.machine.host === "127.0.0.1"
                  ? "manager"
                  : "tcp",
          };
        } else {
          detectedEndpoint = null;
        }
        renderInstallSummary(installed);
        $("detectStatus").textContent = "Installed " + installed.machine.name;
        note("Installed " + installed.machine.name + " · Hot folder ready");
      } catch (e) {
        $("detectStatus").textContent = e.message;
        installBtn.disabled = false;
        installBtn.textContent = prevLabel;
      }
    };

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "tiny";
    applyBtn.textContent = "Apply only";
    applyBtn.onclick = async () => {
      const targetMachine = machines.find((x) => x.id === dev.match?.machineId);
      if (targetMachine) {
        f.mode.value = targetMachine.mode;
        await loadMachines();
        $("machine").value = targetMachine.id;
        applyMachine(targetMachine);
      }
      const isWin = navigator.userAgent.includes("Windows");
      if (dev.ippUrl && (dev.port === 631 || (dev.transport === "queue" && !isWin))) {
        detectedEndpoint = {
          host: dev.host || "",
          port: dev.port || 631,
          lprQueue: dev.lprQueue || "",
          ippUrl: dev.ippUrl,
          route: "ipp",
        };
      } else if (dev.transport === "lan") {
        detectedEndpoint = {
          host: dev.host,
          port: dev.port,
          lprQueue: dev.lprQueue || "",
          ippUrl: dev.ippUrl || "",
          route: dev.port === 515 ? "lpr" : dev.host === "127.0.0.1" ? "manager" : "tcp",
        };
      } else if (dev.transport === "queue") {
        detectedEndpoint = {
          host: "",
          port: 9100,
          lprQueue: "",
          ippUrl: dev.ippUrl || "",
          queue: dev.queue || dev.name,
          route: "windows",
        };
      } else {
        detectedEndpoint = null;
      }
      $("detectDialog").close();
      note("Applied " + (targetMachine?.name || dev.name) + " from " + endpointText);
    };

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "tiny";
    saveBtn.textContent = "Customize…";
    saveBtn.onclick = () => {
      const matched = machines.find((x) => x.id === dev.match?.machineId);
      const mf = $("machineForm").elements;
      mf.id.value = "";
      mf.name.value = dev.name || matched?.name || "Detected printer";
      mf.brand.value = dev.vendor || matched?.brand || "Custom";
      mf.controller.value = matched?.controller || "Generic";
      mf.mode.value = matched?.mode || f.mode.value;
      mf.width.value = matched?.width || 1600;
      mf.bed.value = matched?.bed || 0;
      mf.defaultDpi.value = matched?.defaultDpi || 360;
      mf.spotWhite.value = matched?.spotNames?.White || "White";
      mf.spotVarnish.value = matched?.spotNames?.Varnish || "Varnish";
      mf.host.value = dev.host || "";
      mf.port.value = dev.port || 9100;
      mf.lprQueue.value = dev.lprQueue || "";
      mf.mirror.checked = Boolean(matched?.mirror);
      mf.white.checked = Boolean(matched?.white);
      mf.gloss.checked = Boolean(matched?.gloss);
      $("detectDialog").close();
      $("machineMsg").textContent = "Review detected details before saving.";
      renderCustomMachines();
      $("machineDialog").showModal();
    };

    actions.append(installBtn, applyBtn, saveBtn);
    card.append(actions);
    box.append(card);
  }
}

function renderInstallSummary(installed) {
  const box = $("detectResults");
  const prev = box.querySelector(".install-summary");
  if (prev) prev.remove();

  const card = document.createElement("div");
  card.className = "detect-card install-summary";

  const top = document.createElement("div");
  top.className = "detect-top";
  const pill = document.createElement("span");
  pill.className = "pill high";
  pill.textContent = "INSTALLED";
  const title = document.createElement("strong");
  title.textContent = installed.machine?.name || "Machine installed";
  top.append(pill, title);
  card.append(top);

  for (const step of installed.steps || []) {
    const line = document.createElement("div");
    line.className = "detect-meta";
    line.textContent = (step.ok ? "✓ " : "ℹ ") + step.label;
    card.append(line);
  }

  const actions = document.createElement("div");
  actions.className = "detect-actions";

  const folderBtn = document.createElement("button");
  folderBtn.type = "button";
  folderBtn.className = "tiny";
  folderBtn.textContent = "Open hot folder";
  folderBtn.onclick = () => call("openMachineFolder", installed.machine.id);
  actions.append(folderBtn);

  if (installed.readiness?.driverPortalUrl) {
    const drvBtn = document.createElement("button");
    drvBtn.type = "button";
    drvBtn.className = "tiny";
    drvBtn.textContent = "Official driver ↗";
    drvBtn.onclick = () => call("openDriverUrl", installed.machine.id);
    actions.append(drvBtn);
  }

  if (installed.readiness?.sdkPortalUrl) {
    const sdkBtn = document.createElement("button");
    sdkBtn.type = "button";
    sdkBtn.className = "tiny";
    sdkBtn.textContent = "Official SDK ↗";
    sdkBtn.onclick = () => call("openSdkUrl", installed.machine.id);
    actions.append(sdkBtn);
  }

  const doneBtn = document.createElement("button");
  doneBtn.type = "button";
  doneBtn.className = "tiny primary";
  doneBtn.textContent = "Done";
  doneBtn.onclick = () => $("detectDialog").close();
  actions.append(doneBtn);

  card.append(actions);
  box.prepend(card);
}

async function runMachineScan() {
  const btn = $("runDetect");
  btn.disabled = true;
  $("detectStatus").textContent = "Scanning USB & LAN…";
  $("detectResults").replaceChildren();
  try {
    const res = await call("detectMachines", {
      usb: $("detectUsb").checked,
      lan: $("detectLan").checked,
      target: $("detectTarget").value.trim(),
    });
    renderDetectedDevices(res);
  } catch (e) {
    $("detectStatus").textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

function openDetectDialog() {
  const dlg = $("detectDialog");
  if (!dlg.open) dlg.showModal();
  runMachineScan();
}

$("detectOpen").onclick = openDetectDialog;
$("detectBtn").onclick = openDetectDialog;
$("detectClose").onclick = () => $("detectDialog").close();
$("runDetect").onclick = runMachineScan;

// SDKs, Drivers & Controller Adapters dialog
const SDK_PORTALS = [
  {
    name: "Mimaki MDL Command SDK",
    badge: "Free Registration",
    desc: "Status, ink levels, errors, and table/job automation alongside RasterLink.",
    url: "https://mimaki.com/download/sdk/",
  },
  {
    name: "Gutenprint Open-Source Drivers",
    badge: "Open Source",
    desc: "CUPS ESC/P2 raster drivers for legacy Epson Stylus Pro & experimental SureColor P5000.",
    url: "https://gimp-print.sourceforge.io/",
  },
  {
    name: "Hosonsoft Service & RIIN/DPF",
    badge: "B2B Inquiry",
    desc: "Official RIIN/DPF driver downloads. Open SDK available via OEM contact.",
    url: "https://en.hosonsoft.com/service/",
  },
  {
    name: "Beijing BYHX Official Portal",
    badge: "B2B Inquiry",
    desc: "Official BYHX portal. Direct controller SDK requires OEM/B2B inquiry.",
    url: "https://en.byhx-china.com/down/class/",
  },
  {
    name: "Meteor Inkjet ScanEngine SDK",
    badge: "Commercial",
    desc: "Industrial printhead drive electronics SDK (Ricoh, Kyocera, Konica, Xaar, Epson).",
    url: "https://www.meteorinkjet.com/products-services/software/scanengine-sdk/",
  },
];

const EXAMPLE_DESCS = {
  "ipp-cups.adapter.cjs":
    "Working IPP / CUPS-Gutenprint adapter — streams CMYK+Spot TIFF over port 631.",
  "mimaki-mdl.adapter.cjs":
    "Mimaki MDL scaffold — live SNMP telemetry in identify(), fail-closed begin() until SDK attached.",
  "board-sdk-template.adapter.cjs":
    "NDA board SDK template for Hoson / BYHX / Senyang (see CONTROLLER-SDK-REQUEST.md).",
};

function renderSdkPortals() {
  const box = $("sdkPortals");
  box.replaceChildren();
  for (const p of SDK_PORTALS) {
    const card = document.createElement("div");
    card.className = "detect-card";
    const top = document.createElement("div");
    top.className = "detect-top";
    const title = document.createElement("strong");
    title.textContent = p.name;
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = p.badge;
    top.append(pill, title);
    const meta = document.createElement("div");
    meta.className = "detect-meta";
    meta.textContent = p.desc;
    const actions = document.createElement("div");
    actions.className = "detect-actions";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tiny";
    btn.textContent = "Open official portal ↗";
    btn.onclick = () => call("openSdkUrl", p.url);
    actions.append(btn);
    card.append(top, meta, actions);
    box.append(card);
  }
}

async function refreshAdapters() {
  try {
    const [res, examples] = await Promise.all([
      call("listAdapters"),
      call("listExampleAdapters"),
    ]);
    loadedAdapters = res?.loaded || [];
    const instBox = $("installedAdapters");
    if (instBox) {
      instBox.replaceChildren();
      if (!loadedAdapters.length && !(res?.errors?.length)) {
        const empty = document.createElement("div");
        empty.className = "detect-meta";
        empty.textContent = "No adapters installed yet. Install one below or drop a *.adapter.cjs file into spool/adapters.";
        instBox.append(empty);
      }
      for (const a of loadedAdapters) {
        const row = document.createElement("div");
        row.className = "custom-m";
        const span = document.createElement("span");
        span.textContent = `${a.file} · ${a.profile.vendor} ${a.profile.model}`;
        row.append(span);
        instBox.append(row);
      }
      for (const err of res?.errors || []) {
        const row = document.createElement("div");
        row.className = "detect-meta";
        row.textContent = `⚠ ${err.file}: ${err.error}`;
        instBox.append(row);
      }
    }
    const exBox = $("exampleAdapters");
    if (exBox) {
      exBox.replaceChildren();
      for (const fileName of examples || []) {
        const card = document.createElement("div");
        card.className = "detect-card";
        const top = document.createElement("div");
        top.className = "detect-top";
        const title = document.createElement("strong");
        title.textContent = fileName;
        top.append(title);
        const meta = document.createElement("div");
        meta.className = "detect-meta";
        meta.textContent = EXAMPLE_DESCS[fileName] || "Controller adapter module";
        const actions = document.createElement("div");
        actions.className = "detect-actions";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tiny primary";
        btn.textContent = "Install to adapters folder";
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            await call("installExampleAdapter", fileName);
            $("sdkStatus").textContent = "Installed " + fileName + " to spool/adapters.";
            await refreshAdapters();
            call("state").then(render);
          } catch (e) {
            $("sdkStatus").textContent = e.message;
          } finally {
            btn.disabled = false;
          }
        };
        actions.append(btn);
        card.append(top, meta, actions);
        exBox.append(card);
      }
    }
    call("state").then(render);
  } catch (e) {
    if ($("sdkStatus")) $("sdkStatus").textContent = e.message;
  }
}

$("sdkOpen").onclick = async () => {
  $("sdkStatus").textContent = "";
  renderSdkPortals();
  await refreshAdapters();
  $("sdkDialog").showModal();
};
$("sdkClose").onclick = () => $("sdkDialog").close();
$("openAdaptersFolder").onclick = () => call("openAdapters");

refreshAdapters();
