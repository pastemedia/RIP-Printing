const $ = (id) => document.getElementById(id),
  f = $("setup").elements,
  { call, listen } = window.press;
let art,
  img,
  icc,
  zoom = 1,
  valid = false,
  version = 0;
const note = (text) => ($("note").textContent = text);
window.onunhandledrejection = (e) => note(e.reason.message);
function settings() {
  const s = {
    profile: icc?.file,
    profileName: icc?.name,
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
  return s;
}
function options(el, n, label) {
  if (el.length === n) return;
  el.replaceChildren();
  for (let i = 1; i <= n; i++) el.add(new Option(label + " " + i, i));
  el.hidden = n < 2;
}
function preview() {
  const s = settings();
  f.white.disabled = f.gloss.disabled = !s.mode.startsWith("UV");
  $("warning").hidden = f.white.disabled;
  f.driver.disabled =
    !navigator.userAgent.includes("Windows") ||
    (!f.white.disabled && (s.white || s.gloss));
  if (f.driver.disabled) f.driver.checked = false;
  $("profile").textContent = icc?.name || "Generic CMYK · Load ICC";
  $("clear").hidden = !icc;
  valid = false;
  $("queue").disabled = true;
  if (!img) return;
  const c = document.querySelector("canvas");
  try {
    const pages = layout(s, art.aspect);
    options($("panel"), pages.length, "Panel");
    const p = pages[Number($("panel").value) - 1];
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
        for (const xx of [Math.max(s.left, x), Math.min(p.width, x + p.w)])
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
    note(
      "Artwork " +
        p.w +
        " × " +
        Number(p.h.toFixed(2)) +
        " mm · " +
        s.dpi +
        " dpi",
    );
    $("queue").disabled = false;
    valid = true;
  } catch (e) {
    note(e.message);
    c.removeAttribute("width");
    $("measure").textContent = "Check layout";
  }
}
for (const m of Object.keys(modes)) f.mode.add(new Option(m, m));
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
$("setup").oninput = preview;
$("setup").onsubmit = (e) => e.preventDefault();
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
    if (el.name) el[el.type === "checkbox" ? "checked" : "value"] = s[el.name];
  listProfiles();
  icc = s.profile ? { file: s.profile, name: s.profileName } : null;
  preview();
}
$("load").onclick = async () => {
  const s = await call("loadPreset", f.mode.value);
  if (s) restore(s);
  else note("No saved preset for this workflow");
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
  $("panel").replaceChildren();
  if (s) restore(s);
  preview();
}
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
        "p. " + j.settings.page,
        j.settings.copies + " copies",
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
      node(box, "button", "Load").onclick = () =>
        load({ name: j.name, file: j.file }, j.settings.page, j.settings);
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
  $("vendor").value = localStorage.getItem(key) || "Hoson";
  $("outputTitle").textContent = job ? "Send to RIP" : "Print OEM file";
  $("outputInfo").textContent =
    mode + " · " + (job ? job.name : "Separate OEM-encoded PRN / PRT file");
  $("routeLabel").hidden = !!job;
  $("route").value = "manager";
  const update = () => {
    const windows = $("route").value === "windows";
    const vendor = $("vendor").value;
    $("queueLabel").hidden = !!job || !windows;
    $("outputHelp").textContent = job
      ? "Use a TIFF-capable RIP folder such as RIIN Tools → Hot Folder. Export to a test folder first. Check CMYK, spot names and scale. A watched folder may start a print."
      : windows
        ? "Only use an installed queue approved for this exact RAW format."
        : vendor === "BYHX"
          ? "Select a BYHX PRN and the hot folder configured in Printer Manager. No file conversion."
          : vendor === "Hoson"
            ? "Start PrintExp and verify it is listening on this PC at 127.0.0.1:9100. Only use files encoded for that exact printer."
            : "Armyjet SY documents a local receiver on 127.0.0.1:9100. SY identity is unconfirmed. Only proceed if your Senyang supplier confirms this configuration.";
    submit.textContent = job
      ? "Choose folder"
      : !windows && vendor === "BYHX"
        ? "Select PRN"
        : "Select PRN / PRT";
    feedback.textContent = "";
  };
  $("route").onchange = $("vendor").onchange = update;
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
        await call("deliver", { id: job.id, vendor });
        modal.close();
      } else {
        if ($("route").value === "windows" && !$("printer").value)
          throw Error("Choose a Windows queue first.");
        feedback.textContent =
          (await call("raw", {
            mode,
            vendor,
            route: $("route").value,
            queue: $("printer").value,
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

function nativeDialog(job) {
  const dialog = $("rasterDialog"),
    msg = $("rasterMessage"),
    submit = $("encode");
  const s = job.settings;
  $("rasterName").textContent =
    job.name + " · " + s.mode + " · " + s.passes + " passes";
  $("vertical").replaceChildren(
    ...[1, 2].map((n) => new Option(s.dpi + " × " + s.dpi * n + " dpi", n)),
  );
  $("inkOrder").value = Object.keys(job.coverage).join(", ");
  submit.disabled = s.screen;
  msg.textContent = s.screen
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
