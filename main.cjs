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
  { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
let win,
  db,
  root,
  active,
  held = true;
const jobs = [];
const profiles = require("./profiles.json");
const { createHash } = require("node:crypto");
let packFolder;

const { submitRaw, sendPanels } = require("./routing.cjs");
const asset = (id) => {
  if (
    typeof id !== "string" ||
    !/^[a-f0-9-]{36}\.(png|jpe?g|tiff?|eps|pdf|icc|icm)$/.test(id)
  )
    throw Error("Invalid asset");
  return path.join(root, id);
};
function send() {
  if (win && !win.isDestroyed())
    win.webContents.send("jobs", { held, jobs: [...jobs].reverse() });
}
function save(j) {
  db.prepare("INSERT OR REPLACE INTO jobs VALUES (?,?)").run(
    j.id,
    JSON.stringify(j),
  );
  send();
}
function task(payload, handle) {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, "worker.cjs"));
    if (handle) handle.child = child;
    child.on("exit", (code) => reject(Error("Worker stopped (" + code + ")")));
    child.on("message", (m) => {
      if (m.progress != null) {
        handle.job.progress = m.progress;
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
    const settings = { ...j.settings };
    if (settings.profile) settings.profile = asset(settings.profile);
    const coverage = await task(
      { file: asset(j.file), dir: temp, settings },
      handle,
    );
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
function enqueue({ file, name, settings }) {
  asset(file);
  if (settings.profile) asset(settings.profile);
  const j = {
    id: randomUUID(),
    name,
    file,
    settings,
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
async function dispatch(event, cmd, arg) {
  if (event.sender !== win.webContents) throw Error("Invalid origin");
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
          options: { order: arg.order, vertical: arg.vertical },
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
    return sendPanels(win, dialog, job, root, task, save, arg.vendor);
  }
  if (cmd === "savePreset") {
    db.prepare("INSERT OR REPLACE INTO presets VALUES (?,?)").run(
      arg.mode,
      JSON.stringify(arg),
    );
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
        " · Imported source and profiles will remain in local storage.",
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
  if (cmd === "repeat") return enqueue(j);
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
if (!app.requestSingleInstanceLock()) app.quit();
else
  app.whenReady().then(() => {
    root = path.join(app.getPath("userData"), "spool");
    fs.mkdirSync(root, { recursive: true });
    db = new DatabaseSync(path.join(root, "queue.sqlite"));
    db.exec(
      "CREATE TABLE IF NOT EXISTS presets(mode TEXT PRIMARY KEY,data TEXT)",
    );
    db.exec("CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,data TEXT)");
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
app.on("window-all-closed", () => app.quit());
