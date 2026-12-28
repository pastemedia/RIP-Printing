const fs = require("node:fs/promises"),
  path = require("node:path");
const { modes } = require("./layout.js");
const { execFile } = require("node:child_process");
const run = require("node:util").promisify(execFile);
const net = require("node:net");
const { pipeline } = require("node:stream/promises");
const { randomUUID } = require("node:crypto");
const vendors = ["Hoson", "BYHX", "Senyang"];
const active = new Set();
function checkRoute({ vendor, mode }) {
  if (!vendors.includes(vendor) || !Object.hasOwn(modes, mode))
    throw Error("Choose a machine and workflow");
}
function checkRaw(name, b) {
  if (
    !/\.(prn|prt)$/i.test(name) ||
    b.length < 16 ||
    /^(%PDF|II\x2a|MM\x00|MZ|PK\x03|\x89PNG|\xff\xd8|Rar!|GIF8)/.test(
      b.toString("latin1"),
    )
  )
    throw Error(
      "Select a printer-ready PRN or PRT created by the matching OEM RIP",
    );
}
async function locked(key, fn) {
  if (active.has(key)) throw Error("This destination is busy");
  active.add(key);
  try {
    return await fn();
  } finally {
    active.delete(key);
  }
}

// The OEM listener receives a pre-encoded stream. Never address a board IP.
// The injectable connector lets tests use an isolated ephemeral listener.
async function sendLocal(
  handle,
  size,
  connect = () => net.createConnection({ host: "127.0.0.1", port: 9100 }),
) {
  const socket = connect();
  socket.setTimeout(30000, () =>
    socket.destroy(Error("Local receiver timed out")),
  );
  try {
    await pipeline(
      handle.createReadStream({ start: 0, end: size - 1, autoClose: false }),
      socket,
    );
    if (socket.bytesWritten !== size) throw Error("Incomplete transfer");
  } finally {
    socket.destroy();
  }
}
async function publishPRN(handle, size, folder) {
  const file = path.join(folder, "Omega-" + randomUUID() + ".prn");
  const temp = file + ".partial";
  const out = await fs.open(temp, "wx");
  try {
    try {
      await out.writeFile(
        handle.createReadStream({ start: 0, end: size - 1, autoClose: false }),
      );
      await out.sync();
      if ((await out.stat()).size !== size)
        throw Error("Incomplete PRN transfer");
    } finally {
      await out.close();
    }
    await fs.rename(temp, file);
    return file;
  } catch (e) {
    await fs.unlink(temp).catch(() => {});
    throw e;
  }
}
async function submitRaw(win, dialog, arg) {
  checkRoute(arg);
  const manager = arg.route === "manager";
  if (!manager && arg.route !== "windows") throw Error("Invalid route");
  const hot = manager && arg.vendor === "BYHX";
  if (!manager) {
    if (process.platform !== "win32") throw Error("Windows queue required");
    const printers = await win.webContents.getPrintersAsync();
    if (!printers.some((p) => p.name === arg.queue))
      throw Error("Printer queue unavailable");
  }
  return locked("OEM", async () => {
    const {
      filePaths: [file],
    } = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [
        {
          name: "OEM printer-ready file",
          extensions: hot ? ["prn"] : ["prn", "prt"],
        },
      ],
    });
    if (!file) return;
    if (hot && !/\.prn$/i.test(file))
      throw Error("Printer Manager needs a PRN file");
    const handle = await fs.open(file, "r");
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw Error("Select a regular file");
      const buf = Buffer.alloc(16),
        { bytesRead } = await handle.read(buf);
      checkRaw(file, buf.subarray(0, bytesRead));
      let dest = manager ? "Local OEM listener · 127.0.0.1:9100" : arg.queue;
      if (hot) {
        const {
          filePaths: [folder],
        } = await dialog.showOpenDialog(win, {
          title: "Select the configured BYHX Printer Manager PRN hot folder",
          properties: ["openDirectory"],
        });
        if (!folder) return;
        dest = folder;
        if (path.dirname(file).toLowerCase() === folder.toLowerCase())
          throw Error("File already in destination folder");
      }
      const { response } = await dialog.showMessageBox(win, {
        type: "warning",
        buttons: ["Cancel", "Send unchanged"],
        defaultId: 0,
        cancelId: 0,
        message: "Send a printer-ready file? Printing may start immediately.",
        detail: [
          arg.vendor + " · " + arg.mode,
          dest,
          file + " · " + before.size + " bytes",
          manager && !hot
            ? "Verify the intended OEM application owns the local port. No device identity check is available."
            : "Check the configured machine and destination.",
          "Confirm exact board, firmware, ink order and media. This file controls all settings. No conversion or automatic retry.",
        ].join("\n"),
      });
      if (response !== 1) return;
      const now = await fs.stat(file);
      if (
        before.ino !== now.ino ||
        before.dev !== now.dev ||
        before.size !== now.size ||
        before.mtimeMs !== now.mtimeMs
      )
        throw Error("Selected file changed");
      if (hot)
        return (
          "PRN delivered to " + (await publishPRN(handle, before.size, dest))
        );
      try {
        if (manager) {
          await sendLocal(handle, before.size);
          return (
            "Sent " +
            before.size +
            " bytes to local receiver. Check the OEM queue for acceptance."
          );
        }
        const { stdout } = await run(
          path.join(__dirname, "omega-raw.exe"),
          [arg.queue, file],
          { windowsHide: true },
        );
        if (!/^\d+$/.test(stdout.trim())) throw Error("Missing spool ID");
        return "Windows accepted job #" + stdout.trim() + " · " + arg.queue;
      } catch (error) {
        if (error.code === "ECONNREFUSED")
          throw Error(
            "No local receiver. Check the OEM application and its port setting.",
          );
        throw Error(
          "Submission unconfirmed. Check the OEM queue and machine before retrying.",
        );
      }
    } finally {
      await handle.close();
    }
  });
}
async function sendPanels(win, dialog, j, root, task, save, vendor) {
  checkRoute({ vendor, mode: j.settings.mode });
  if (j.status !== "Ready" || j.printing) throw Error("Job unavailable");
  j.printing = true;
  save(j);
  try {
    const {
      filePaths: [target],
    } = await dialog.showOpenDialog(win, {
      title: "Choose TIFF export or configured RIP hot folder",
      properties: ["openDirectory", "createDirectory"],
    });
    if (!target) return;
    const s = j.settings;
    const spots = s.mode.startsWith("UV") && (s.white || s.gloss);
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: ["Cancel", "Publish TIFF panels"],
      defaultId: 0,
      cancelId: 0,
      message: "A watched folder may start printing immediately",
      detail: [
        j.name,
        vendor + " · " + s.mode + " · " + s.media + " · " + s.dpi + " dpi",
        target,
        "Use a TIFF-capable RIP at 100% scale. Check its ink limits and CMYK settings. This does not encode board commands.",
        spots
          ? "Verify White and Varnish spot interpretation in a staging folder first. Unrecognised channels may be discarded."
          : "",
        j.outputStatus || "",
      ]
        .filter(Boolean)
        .join("\n"),
    });
    if (response !== 1) return;
    j.outputStatus =
      "Submission interrupted or pending. Check " +
      target +
      " before resending.";
    save(j);
    const names = await locked(target, () =>
      task({ output: { source: path.join(root, j.id), target, expected: s } }),
    );
    j.outputStatus =
      vendor +
      " · " +
      names.length +
      " TIFF panel(s) delivered to " +
      target +
      " · " +
      names[0];
  } finally {
    j.printing = false;
    save(j);
  }
}
module.exports = {
  sendLocal,
  publishPRN,
  submitRaw,
  sendPanels,
  checkRaw,
  checkRoute,
};
