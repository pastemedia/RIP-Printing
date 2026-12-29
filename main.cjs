const {
  app,
  BrowserWindow,
  ipcMain,
  utilityProcess,
  dialog,
  shell,
} = require("electron");
const path = require("node:path"),
  fs = require("node:fs"),
  { randomUUID, createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
let win,
  db,
  root,
  adaptersDir,
  active,
  held = true;
const jobs = [];
const profiles = require("./profiles.json");
const {
  builtinMachines,
  listMachines,
  validateMachine,
  BUILTIN_DRIVER_URLS,
  BUILTIN_SDK_URLS,
} = require("./machines.cjs");
const { discoverAdapters, installExampleAdapter } = require("./controller.cjs");
const { discoverAll, provisionDetectedMachine } = require("./discover.cjs");
const { queryMachineTelemetry } = require("./telemetry.cjs");
const { submitRaw, sendPanels, sendPanelsIpp } = require("./routing.cjs");
const examplesDir = path.join(__dirname, "adapters-examples");
let packFolder;

const ASSET_RE = /^[a-f0-9-]{36}\.(png|jpe?g|tiff?|eps|pdf|icc|icm)$/;
const ADAPTER_NAME_RE = /^[A-Za-z0-9._-]+\.adapter\.cjs$/;

const asset = (id) => {
  if (typeof id !== "string" || !ASSET_RE.test(id))
    throw Error("Invalid asset");
  return path.join(root, id);
};

function customMachines() {
  return db
    .prepare("SELECT data FROM machines ORDER BY rowid")
    .all()
    .map((r) => JSON.parse(r.data));
}

function send() {
  if (win && !win.isDestroyed())
    win.webContents.send("jobs", { held, jobs: [...jobs].reverse() });
}

// Preserve original rowid order on updates so queue order never scrambles across restarts.
function save(j) {
  db.prepare(
    "INSERT INTO jobs (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
  ).run(j.id, JSON.stringify(j));
  send();
}

function task(payload, handle) {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, "worker.cjs"));
    if (handle) handle.child = child;
    child.on("exit", (code) => reject(Error("Worker stopped (" + code + ")")));
    child.on("message", (m) => {
      if (m.progress != null) {
        if (handle?.job) handle.job.progress = m.progress;
        send();
        return;
      }
      if (m.error) reject(Error(m.error));
      else resolve(m.result);
      child.kill();
    });
    child.postMessage(payload);
  });
}

async function run() {
  if (active || held) return;
  const j = jobs.find((x) => x.status === "Queued");
  if (!j) return;
  const handle = (active = { job: j });
  j.status = "Ripping";
  save(j);
  const temp = path.join(root, j.id + ".partial");
  try {
    fs.mkdirSync(temp);
    const settings = structuredClone(j.settings);
    if (settings.profile) settings.profile = asset(settings.profile);
    let coverage;
    if (Array.isArray(j.nestItems) && j.nestItems.length) {
      const items = j.nestItems.map((it) => ({
        ...it,
        file: asset(it.file),
      }));
      coverage = await task({ nest: { items, settings, dir: temp } }, handle);
    } else {
      coverage = await task(
        { file: asset(j.file), dir: temp, settings },
        handle,
      );
    }
    if (handle.cancel) throw Error("Cancelled");
    fs.renameSync(temp, path.join(root, j.id));
    j.coverage = coverage;
    j.status = "Ready";
  } catch (e) {
    j.status = handle.cancel ? "Cancelled" : "Failed";
    j.error = e.message;
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  } finally {
    active = null;
    save(j);
    run();
  }
}

function enqueue({ file, name, settings, nestItems }) {
  const clonedSettings = structuredClone(settings);
  if (clonedSettings.profile) asset(clonedSettings.profile);
  let cleanedNest = null;
  if (Array.isArray(nestItems) && nestItems.length) {
    cleanedNest = nestItems.map((it) => {
      asset(it.file);
      return {
        file: it.file,
        name: String(it.name || "Artwork"),
        page: Number(it.page) || 1,
        size: Number(it.size),
        copies: Number(it.copies) || 1,
        turn: Boolean(it.turn),
        allowRotate: Boolean(it.allowRotate),
      };
    });
  } else {
    asset(file);
  }
  const j = {
    id: randomUUID(),
    name,
    file: cleanedNest ? cleanedNest[0].file : file,
    nestItems: cleanedNest,
    settings: clonedSettings,
    status: "Queued",
    progress: 0,
  };
  jobs.push(j);
  save(j);
  run();
}

async function proof(j) {
  const w = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true },
  });
  try {
    await w.loadFile(path.join(root, j.id, "proof.html"));
    await new Promise((resolve, reject) =>
      w.webContents.print(
        {
          silent: false,
          printBackground: true,
          margins: { marginType: "none" },
        },
        (ok, why) => (ok ? resolve() : reject(Error(why || "Cancelled"))),
      ),
    );
  } finally {
    w.destroy();
  }
}

async function cleanupSpool() {
  const keep = new Set();
  for (const j of jobs) {
    if (j.file) keep.add(j.file);
    if (j.settings?.profile) keep.add(j.settings.profile);
    if (Array.isArray(j.nestItems)) {
      for (const it of j.nestItems) {
        if (it.file) keep.add(it.file);
      }
    }
  }
  for (const row of db.prepare("SELECT data FROM presets").all()) {
    try {
      const p = JSON.parse(row.data);
      if (p?.profile) keep.add(p.profile);
    } catch {}
  }
  // Keep converted .eps.pdf caches for retained .eps files.
  for (const f of [...keep]) {
    if (f.endsWith(".eps")) keep.add(f + ".pdf");
  }
  let removedFiles = 0;
  let freedBytes = 0;
  const entries = await fs.promises.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    const isAsset = ASSET_RE.test(name);
    const isEpsCache =
      name.endsWith(".eps.pdf") && ASSET_RE.test(name.slice(0, -4));
    if (!isAsset && !isEpsCache) continue;
    if (keep.has(name)) continue;
    const full = path.join(root, name);
    try {
      const st = await fs.promises.stat(full);
      await fs.promises.unlink(full);
      removedFiles++;
      freedBytes += st.size;
    } catch {}
  }
  return { removedFiles, freedBytes };
}

async function dispatch(event, cmd, arg) {
  if (event.sender !== win.webContents) throw Error("Invalid origin");

  if (cmd === "listMachines") return listMachines(customMachines(), arg || null);
  if (cmd === "saveMachine") {
    const valid = validateMachine({ ...arg, custom: true });
    db.prepare(
      "INSERT INTO machines (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
    ).run(valid.id, JSON.stringify(valid));
    return listMachines(customMachines());
  }
  if (cmd === "deleteMachine") {
    if (typeof arg !== "string" || !arg) throw Error("Invalid machine ID");
    db.prepare("DELETE FROM machines WHERE id = ?").run(arg);
    return listMachines(customMachines());
  }
  if (cmd === "openDriverUrl") {
    if (typeof arg !== "string" || !arg) throw Error("Invalid machine ID");
    const m = listMachines(customMachines()).find((x) => x.id === arg);
    if (!m || !m.driverUrl || !BUILTIN_DRIVER_URLS.has(m.driverUrl))
      throw Error("No verified official driver URL available for this machine");
    return shell.openExternal(m.driverUrl);
  }
  if (cmd === "openSdkUrl") {
    if (typeof arg !== "string" || !arg) throw Error("Invalid SDK target");
    let targetUrl = "";
    if (BUILTIN_SDK_URLS.has(arg)) {
      targetUrl = arg;
    } else {
      const m = listMachines(customMachines()).find((x) => x.id === arg);
      if (m?.sdkUrl && BUILTIN_SDK_URLS.has(m.sdkUrl)) targetUrl = m.sdkUrl;
    }
    if (!targetUrl)
      throw Error("No verified official SDK URL available for this target");
    return shell.openExternal(targetUrl);
  }
  if (cmd === "queryTelemetry") {
    let target = {};
    if (arg?.machineId && typeof arg.machineId === "string") {
      const m = listMachines(customMachines()).find((x) => x.id === arg.machineId);
      if (m) target = { host: m.host, port: m.port, ippUrl: m.ippUrl };
    } else if (arg && typeof arg === "object") {
      target = {
        host: typeof arg.host === "string" ? arg.host.trim() : "",
        port: Number(arg.port) || 0,
        ippUrl: typeof arg.ippUrl === "string" ? arg.ippUrl.trim() : "",
      };
    }
    return queryMachineTelemetry(target);
  }
  if (cmd === "detectMachines") {
    const target =
      typeof arg?.target === "string" ? arg.target.trim().slice(0, 64) : "";
    const windowsPrinters = await win.webContents
      .getPrintersAsync()
      .catch(() => []);
    return discoverAll({
      usb: arg?.usb !== false,
      lan: arg?.lan !== false,
      target,
      windowsPrinters,
      machines: listMachines(customMachines()),
    });
  }
  if (cmd === "installDetectedMachine") {
    if (!arg || typeof arg !== "object")
      throw Error("Invalid detected device");
    const windowsPrinters = await win.webContents
      .getPrintersAsync()
      .catch(() => []);
    const res = await provisionDetectedMachine(arg, {
      spoolRoot: root,
      machines: listMachines(customMachines()),
      windowsPrinters,
    });
    db.prepare(
      "INSERT INTO machines (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
    ).run(res.machine.id, JSON.stringify(res.machine));
    // Create a default workflow preset only if none exists so existing shop presets are never overwritten.
    db.prepare("INSERT OR IGNORE INTO presets (mode, data) VALUES (?, ?)").run(
      res.machine.mode,
      JSON.stringify({
        mode: res.machine.mode,
        machineId: res.machine.id,
        media: res.machine.media,
        width: res.machine.width,
        bed: res.machine.bed,
        dpi: res.machine.defaultDpi,
        white: res.machine.white,
        gloss: res.machine.gloss,
        mirror: res.machine.mirror,
        passes: res.machine.passes,
      }),
    );
    return { ...res, machines: listMachines(customMachines()) };
  }
  if (cmd === "openMachineFolder") {
    if (typeof arg !== "string" || !arg) throw Error("Invalid machine ID");
    const m = listMachines(customMachines()).find((x) => x.id === arg);
    if (!m || !m.hotFolder)
      throw Error("No hot folder configured for this machine");
    const allowedRoot = path.resolve(root, "machines") + path.sep;
    const resolved = path.resolve(m.hotFolder);
    if (!resolved.startsWith(allowedRoot))
      throw Error("Machine hot folder is outside managed spool directory");
    await fs.promises.mkdir(resolved, { recursive: true });
    return shell.openPath(resolved);
  }

  if (cmd === "listAdapters") return discoverAdapters(adaptersDir);
  if (cmd === "listExampleAdapters") {
    try {
      const entries = await fs.promises.readdir(examplesDir, {
        withFileTypes: true,
      });
      return entries
        .filter((e) => e.isFile() && ADAPTER_NAME_RE.test(e.name))
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }
  if (cmd === "installExampleAdapter") {
    await installExampleAdapter(arg, examplesDir, adaptersDir);
    return discoverAdapters(adaptersDir);
  }
  if (cmd === "openAdapters") {
    await fs.promises.mkdir(adaptersDir, { recursive: true });
    return shell.openPath(adaptersDir);
  }
  if (cmd === "runAdapter") {
    const job = jobs.find((x) => x.id === arg?.id);
    if (!job || job.status !== "Ready" || job.printing)
      throw Error("Job unavailable");
    if (
      typeof arg?.file !== "string" ||
      !ADAPTER_NAME_RE.test(arg.file)
    )
      throw Error("Invalid adapter file");
    const adapterPath = path.resolve(adaptersDir, arg.file);
    if (!adapterPath.startsWith(path.resolve(adaptersDir) + path.sep))
      throw Error("Invalid adapter path");
    job.printing = true;
    send();
    try {
      const res = await task({
        transfer: { folder: path.join(root, job.id), adapterPath },
      });
      job.outputStatus = "Adapter completed: " + String(res ?? "OK");
      return job.outputStatus;
    } finally {
      job.printing = false;
      save(job);
    }
  }

  if (cmd === "cleanupSpool") return cleanupSpool();

  if (cmd === "profileList") return profiles.filter((p) => p.mode === arg);
  if (cmd === "profilePack") {
    const entry = profiles.find(
      (p) => p.file === arg.file && p.mode === arg.mode,
    );
    if (!entry) throw Error("No matching profile");
    if (!packFolder) {
      const { filePaths } = await dialog.showOpenDialog(win, {
        title: "Choose the extracted Omega-ICC folder",
        properties: ["openDirectory"],
      });
      if (!filePaths.length) return;
      packFolder = filePaths[0];
    }
    const src = path.join(packFolder, entry.file);
    let data;
    try {
      const info = await fs.promises.lstat(src);
      if (!info.isFile() || info.size > 8000000) throw Error();
      data = await fs.promises.readFile(src);
      if (createHash("sha256").update(data).digest("hex") !== entry.sha256)
        throw Error();
    } catch {
      packFolder = null;
      throw Error(
        "Missing or changed ICC. Select the extracted Omega-ICC directory again.",
      );
    }
    const file = randomUUID() + ".icc";
    await fs.promises.writeFile(asset(file), data, { flag: "wx" });
    return {
      file,
      name: entry.source.replace(".zip", "") + " · " + entry.file,
      passes: entry.passes,
    };
  }
  if (cmd === "printers")
    return (await win.webContents.getPrintersAsync()).map((p) => p.name);
  if (cmd === "raw") return submitRaw(win, dialog, arg);
  if (cmd === "encode") {
    const job = jobs.find((x) => x.id === arg.id);
    if (!job || job.status !== "Ready" || job.printing)
      throw Error("Job unavailable");
    job.printing = true;
    send();
    try {
      const source = path.join(root, job.id);
      const output = await task({
        native: {
          source,
          expected: job.settings,
          options: {
            order: arg.order,
            vertical: arg.vertical,
            screening: arg.screening || "bayer4",
            drops: arg.drops,
          },
        },
      });
      job.rasterDir = output;
      return output;
    } finally {
      job.printing = false;
      save(job);
    }
  }
  if (cmd === "deliver") {
    const job = jobs.find((x) => x.id === arg.id);
    if (!job) throw Error("Unknown job");
    const machine = job.settings?.machineId
      ? listMachines(customMachines()).find((x) => x.id === job.settings.machineId)
      : null;
    const exportOpts = {
      format: arg.format === "pdf" ? "pdf" : "tiff",
      spotNames: arg.spotNames,
      spotPolarity: arg.spotPolarity,
      iccPath:
        arg.embedIcc && job.settings?.profile
          ? asset(job.settings.profile)
          : null,
      defaultPath: machine?.hotFolder || undefined,
      ippUrl: arg.ippUrl || machine?.ippUrl || "",
    };
    if (arg.destination === "ipp") {
      return sendPanelsIpp(
        win,
        dialog,
        job,
        root,
        task,
        save,
        arg.vendor,
        exportOpts,
      );
    }
    return sendPanels(
      win,
      dialog,
      job,
      root,
      task,
      save,
      arg.vendor,
      exportOpts,
    );
  }
  if (cmd === "savePreset") {
    db.prepare(
      "INSERT INTO presets (mode, data) VALUES (?, ?) ON CONFLICT(mode) DO UPDATE SET data = excluded.data",
    ).run(arg.mode, JSON.stringify(arg));
    return;
  }
  if (cmd === "loadPreset")
    return JSON.parse(
      db.prepare("SELECT data FROM presets WHERE mode=?").get(arg)?.data ||
        "null",
    );
  if (cmd === "state") return { held, jobs: [...jobs].reverse() };
  if (cmd === "import" || cmd === "profile") {
    const profile = cmd === "profile";
    const { filePaths } = await dialog.showOpenDialog(win, {
      filters: [
        {
          name: profile ? "CMYK profile" : "Artwork",
          extensions: profile
            ? ["icc", "icm"]
            : ["png", "jpg", "jpeg", "tiff", "tif", "pdf", "eps"],
        },
      ],
    });
    if (!filePaths.length) return;
    const src = filePaths[0],
      file = randomUUID() + path.extname(src).toLowerCase();
    await fs.promises.copyFile(src, asset(file));
    return { file, name: path.basename(src) };
  }
  if (cmd === "inspect") return task({ file: asset(arg.file), page: arg.page });
  if (cmd === "queue") return enqueue(arg);
  if (cmd === "queueNest") {
    if (!Array.isArray(arg?.items) || !arg.items.length)
      throw Error("Add at least one artwork to nest");
    return enqueue({
      name: arg.name || "Gang Sheet (" + arg.items.length + " items)",
      nestItems: arg.items,
      settings: arg.settings,
    });
  }
  if (cmd === "queuePages") {
    const from = Math.max(1, Math.floor(Number(arg?.from) || 1));
    const to = Math.floor(Number(arg?.to) || from);
    if (to < from || to - from + 1 > 100)
      throw Error("Select a page range of 1 to 100 pages");
    for (let p = from; p <= to; p++) {
      enqueue({
        file: arg.file,
        name: arg.name + " (p." + p + ")",
        settings: { ...structuredClone(arg.settings), page: p },
      });
    }
    return to - from + 1;
  }
  if (cmd === "hold") {
    held = !!arg;
    send();
    run();
    return;
  }
  const j = jobs.find((x) => x.id === arg);
  if (!j) throw Error("Unknown job");
  if (
    cmd === "delete" &&
    !j.printing &&
    ["Cancelled", "Ready", "Failed"].includes(j.status)
  ) {
    const response = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: ["Keep", "Delete output"],
      cancelId: 0,
      defaultId: 0,
      message: "Remove this queue entry and its generated output?",
      detail:
        j.name +
        " · Imported source and profiles will remain in local storage until spool cleanup.",
    });
    if (response.response === 1 && jobs.includes(j) && !j.printing) {
      await fs.promises.rm(path.join(root, j.id), {
        recursive: true,
        force: true,
      });
      db.prepare("DELETE FROM jobs WHERE id=?").run(j.id);
      if (jobs.includes(j)) jobs.splice(jobs.indexOf(j), 1);
      send();
    }
    return;
  }
  if (cmd === "repeat")
    return enqueue({
      file: j.file,
      name: j.name,
      settings: structuredClone(j.settings),
      nestItems: j.nestItems ? structuredClone(j.nestItems) : undefined,
    });
  if (cmd === "cancel") {
    if (active?.job === j) {
      active.cancel = true;
      active.child?.kill();
    } else if (j.status === "Queued") {
      j.status = "Cancelled";
      save(j);
    }
  }
  if (j.status === "Ready") {
    if (cmd === "rasterFolder" && /^raster-[0-9a-f-]{36}$/.test(j.rasterDir))
      return shell.openPath(path.join(root, j.id, j.rasterDir));
    if (cmd === "open") return shell.openPath(path.join(root, j.id));
    if (
      cmd === "driver" &&
      process.platform === "win32" &&
      j.settings.driver &&
      !j.printing
    ) {
      j.printing = true;
      send();
      try {
        const code = await new Promise((resolve, reject) => {
          const helper = require("node:child_process").spawn(
            path.join(__dirname, "omega-driver.exe"),
            [],
            { cwd: path.join(root, j.id), windowsHide: true },
          );
          helper.on("error", reject);
          helper.on("exit", resolve);
        });
        j.driverStatus =
          code === 0
            ? "Submitted to Windows"
            : code === 2
              ? "Print cancelled"
              : "Check Windows print queue";
      } finally {
        j.printing = false;
        save(j);
      }
    }
    if (cmd === "proof") return proof(j);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    root = path.join(app.getPath("userData"), "spool");
    adaptersDir = path.join(root, "adapters");
    fs.mkdirSync(root, { recursive: true });
    db = new DatabaseSync(path.join(root, "queue.sqlite"));
    db.exec(
      "CREATE TABLE IF NOT EXISTS presets(mode TEXT PRIMARY KEY,data TEXT)",
    );
    db.exec("CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,data TEXT)");
    db.exec(
      "CREATE TABLE IF NOT EXISTS machines(id TEXT PRIMARY KEY,data TEXT)",
    );
    for (const r of db.prepare("SELECT data FROM jobs ORDER BY rowid").all()) {
      const j = JSON.parse(r.data);
      j.printing = false;
      jobs.push(j);
      if (j.status === "Ripping") {
        fs.rmSync(path.join(root, j.id + ".partial"), {
          recursive: true,
          force: true,
        });
        j.status = fs.existsSync(path.join(root, j.id, "job.json"))
          ? "Ready"
          : "Queued";
        save(j);
      }
    }
    ipcMain.handle("press", dispatch);
    win = new BrowserWindow({
      width: 1440,
      height: 920,
      minWidth: 1080,
      minHeight: 720,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        sandbox: true,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.loadFile("index.html");
  });
}
app.on("window-all-closed", () => app.quit());
