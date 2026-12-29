const fs = require("node:fs/promises"),
  path = require("node:path");
const { modes } = require("./layout.js");
const { execFile } = require("node:child_process");
const run = require("node:util").promisify(execFile);
const net = require("node:net");
const os = require("node:os");
const { pipeline } = require("node:stream/promises");
const { randomUUID } = require("node:crypto");
const {
  validateIppUrl,
  getPrinterAttributes,
  printJobIpp,
} = require("./ipp.cjs");
const vendors = [
  "Hoson",
  "BYHX",
  "Senyang",
  "Roland",
  "Mimaki",
  "Mutoh",
  "Epson",
  "HP",
  "Canon",
  "Fujifilm",
  "Meteor",
  "Gutenprint",
  "Generic",
];
const HOST_RE = /^[A-Za-z0-9._-]{1,253}$/;
const QUEUE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const active = new Set();

function checkRoute({ vendor, mode }) {
  if (!vendors.includes(vendor) || !Object.hasOwn(modes, mode))
    throw Error("Choose a machine and workflow");
}

function checkRaw(name, b) {
  if (
    !/\.(prn|prt|ps|pcl)$/i.test(name) ||
    b.length < 16 ||
    /^(%PDF|II\x2a|MM\x00|MZ|PK\x03|\x89PNG|\xff\xd8|Rar!|GIF8)/.test(
      b.toString("latin1"),
    )
  )
    throw Error(
      "Select a printer-ready PRN or PRT created by the matching OEM RIP",
    );
}

function inspectRawHeader(name, b) {
  if (!Buffer.isBuffer(b) || b.length < 16) return { format: "unknown" };
  if (b.length >= 48 && b.readUInt32LE(0) === 0x5555) {
    return {
      format: "native-0x5555",
      xDpi: b.readUInt32LE(4),
      yDpi: b.readUInt32LE(8),
      stride: b.readUInt32LE(12),
      height: b.readUInt32LE(16),
      width: b.readUInt32LE(20),
      channels: b.readUInt32LE(28),
      bits: b.readUInt32LE(32),
      passes: b.readUInt32LE(36),
    };
  }
  const head = b.subarray(0, 16).toString("latin1");
  if (head.startsWith("\x1b%-12345X") || head.startsWith("@PJL")) {
    return { format: "pjl-pcl" };
  }
  if (head.startsWith("%!PS")) {
    return { format: "postscript" };
  }
  return {
    format: /\.(prn|prt)$/i.test(name) ? "vendor-binary" : "unknown",
  };
}

function validateEndpoint(host, port) {
  const h = String(host || "").trim();
  const p = Number(port);
  if (!h || !HOST_RE.test(h)) throw Error("Enter a valid hostname or IP address");
  if (!Number.isInteger(p) || p < 1 || p > 65535)
    throw Error("Port must be between 1 and 65535");
  return { host: h, port: p };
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

// Generic TCP raw socket sender (used for local 127.0.0.1:9100 and LAN port 9100 printers).
async function sendTcp(
  handle,
  size,
  { host = "127.0.0.1", port = 9100, timeoutMs = 30000 } = {},
  connect = (h, p) => net.createConnection({ host: h, port: p }),
) {
  const target = validateEndpoint(host, port);
  const socket = connect(target.host, target.port);
  socket.setTimeout(timeoutMs, () =>
    socket.destroy(Error("Receiver timed out")),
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

// The OEM listener receives a pre-encoded stream. Never guess a board IP.
async function sendLocal(
  handle,
  size,
  connect = () => net.createConnection({ host: "127.0.0.1", port: 9100 }),
) {
  return sendTcp(
    handle,
    size,
    { host: "127.0.0.1", port: 9100, timeoutMs: 30000 },
    () => connect(),
  );
}

// Authentic RFC 1179 LPR / LPD client with single-byte 0x00 ACK verification.
async function sendLpr(
  handle,
  size,
  {
    host,
    port = 515,
    queue = "RAW",
    jobName = "OmegaJob",
    timeoutMs = 30000,
  } = {},
  connect = (h, p) => net.createConnection({ host: h, port: p }),
) {
  const target = validateEndpoint(host, port);
  const q = String(queue || "").trim();
  if (!QUEUE_RE.test(q)) throw Error("Invalid LPR queue name");
  const cleanName =
    String(jobName || "OmegaJob")
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .slice(0, 60) || "OmegaJob";
  const shortHost =
    String(os.hostname() || "omega")
      .replace(/[^A-Za-z0-9-]/g, "")
      .slice(0, 31) || "omega";
  const jobNum = String(Math.floor(Math.random() * 900) + 100);
  const cfName = "cfA" + jobNum + shortHost;
  const dfName = "dfA" + jobNum + shortHost;
  const controlText =
    "H" +
    shortHost +
    "\n" +
    "Pomega\n" +
    "J" +
    cleanName +
    "\n" +
    "l" +
    dfName +
    "\n" +
    "U" +
    dfName +
    "\n" +
    "N" +
    cleanName +
    "\n";
  const controlBuf = Buffer.from(controlText, "ascii");

  const socket = connect(target.host, target.port);
  socket.setTimeout(timeoutMs, () =>
    socket.destroy(Error("LPR server timed out")),
  );

  let pending = Buffer.alloc(0);
  let waiter = null;
  let socketError = null;
  socket.on("data", (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    if (waiter && pending.length > 0) {
      const fn = waiter;
      waiter = null;
      const byte = pending[0];
      pending = pending.subarray(1);
      fn.resolve(byte);
    }
  });
  socket.on("error", (err) => {
    socketError = err;
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn.reject(err);
    }
  });
  socket.on("close", () => {
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn.reject(socketError || Error("LPR connection closed early"));
    }
  });

  function readAck(step) {
    if (socketError) return Promise.reject(socketError);
    if (pending.length > 0) {
      const byte = pending[0];
      pending = pending.subarray(1);
      if (byte !== 0)
        return Promise.reject(
          Error("LPR server rejected " + step + " (code " + byte + ")"),
        );
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      waiter = {
        resolve: (byte) => {
          if (byte !== 0)
            reject(
              Error("LPR server rejected " + step + " (code " + byte + ")"),
            );
          else resolve();
        },
        reject,
      };
    });
  }

  function writeAll(buf) {
    return new Promise((resolve, reject) => {
      if (socketError) return reject(socketError);
      socket.write(buf, (err) => (err ? reject(err) : resolve()));
    });
  }

  try {
    await new Promise((resolve, reject) => {
      if (!socket.connecting) return resolve();
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    // 1. Receive a printer job command
    await writeAll(Buffer.from("\x02" + q + "\n", "ascii"));
    await readAck("queue");
    // 2. Receive control file
    await writeAll(
      Buffer.from("\x02" + controlBuf.length + " " + cfName + "\n", "ascii"),
    );
    await readAck("control header");
    await writeAll(controlBuf);
    await writeAll(Buffer.from([0]));
    await readAck("control body");
    // 3. Receive data file
    await writeAll(Buffer.from("\x03" + size + " " + dfName + "\n", "ascii"));
    await readAck("data header");
    const stream = handle.createReadStream({
      start: 0,
      end: size - 1,
      autoClose: false,
    });
    await new Promise((resolve, reject) => {
      stream.on("data", (chunk) => {
        if (!socket.write(chunk)) {
          stream.pause();
          socket.once("drain", () => stream.resume());
        }
      });
      stream.on("error", reject);
      stream.on("end", resolve);
    });
    await writeAll(Buffer.from([0]));
    await readAck("data body");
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
  const route = arg.route;
  if (!["manager", "windows", "tcp", "lpr", "ipp"].includes(route))
    throw Error("Invalid route");
  const manager = route === "manager";
  const hot = manager && arg.vendor === "BYHX";
  if (route === "windows") {
    if (process.platform !== "win32") throw Error("Windows queue required");
    const printers = await win.webContents.getPrintersAsync();
    if (!printers.some((p) => p.name === arg.queue))
      throw Error("Printer queue unavailable");
  }
  let endpoint = null;
  let ippTarget = null;
  if (route === "tcp") {
    endpoint = validateEndpoint(arg.host, arg.port || 9100);
  } else if (route === "lpr") {
    endpoint = validateEndpoint(arg.host, arg.port || 515);
    if (!QUEUE_RE.test(String(arg.lprQueue || "").trim()))
      throw Error("Invalid LPR queue name");
    endpoint.queue = String(arg.lprQueue).trim();
  } else if (route === "ipp") {
    ippTarget = validateIppUrl(arg.ippUrl);
  }

  return locked("OEM", async () => {
    const {
      filePaths: [file],
    } = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [
        {
          name: "OEM printer-ready file",
          extensions: hot ? ["prn"] : ["prn", "prt", "ps", "pcl"],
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
      const buf = Buffer.alloc(Math.min(48, before.size)),
        { bytesRead } = await handle.read(buf);
      const headerSlice = buf.subarray(0, bytesRead);
      checkRaw(file, headerSlice);
      const info = inspectRawHeader(file, headerSlice);
      const infoText =
        info.format === "native-0x5555"
          ? `Detected 0x5555 raster (${info.width}×${info.height} px, ${info.xDpi}×${info.yDpi} dpi, ${info.channels} ch, ${info.passes} passes)`
          : "Detected format: " + info.format;

      let ippPreflight = "";
      if (route === "ipp") {
        try {
          const attrs = await getPrinterAttributes(ippTarget.ippUrl, {
            timeoutMs: 3000,
          });
          if (attrs?.ok) {
            ippPreflight = `IPP target: ${attrs.makeAndModel || attrs.name || ippTarget.ippUrl} (${attrs.state})`;
          }
        } catch {
          ippPreflight = "IPP pre-flight unreachable — check CUPS/printer URL";
        }
      }

      let dest =
        route === "manager"
          ? "Local OEM listener · 127.0.0.1:9100"
          : route === "tcp"
            ? `TCP RAW · ${endpoint.host}:${endpoint.port}`
            : route === "lpr"
              ? `LPR · ${endpoint.host}:${endpoint.port}/${endpoint.queue}`
              : route === "ipp"
                ? `IPP · ${ippTarget.ippUrl}`
                : arg.queue;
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
          ippPreflight,
          file + " · " + before.size + " bytes",
          infoText,
          manager && !hot
            ? "Verify the intended OEM application owns the local port. No device identity check is available."
            : "Check the configured machine and destination.",
          "Confirm exact board, firmware, ink order and media. This file controls all settings. No conversion or automatic retry.",
        ]
          .filter(Boolean)
          .join("\n"),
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
        if (route === "tcp") {
          await sendTcp(handle, before.size, endpoint);
          return (
            "Sent " +
            before.size +
            " bytes to " +
            endpoint.host +
            ":" +
            endpoint.port +
            "."
          );
        }
        if (route === "lpr") {
          await sendLpr(handle, before.size, {
            ...endpoint,
            jobName: path.basename(file),
          });
          return (
            "LPR accepted " +
            before.size +
            " bytes on " +
            endpoint.host +
            "/" +
            endpoint.queue +
            "."
          );
        }
        if (route === "ipp") {
          const res = await printJobIpp(ippTarget.ippUrl, handle, before.size, {
            jobName: path.basename(file),
            documentFormat: "application/octet-stream",
          });
          return (
            "IPP accepted job #" +
            (res.jobId ?? "ok") +
            " · " +
            ippTarget.ippUrl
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
            "Receiver refused connection. Check host, port, and printer/RIP service.",
          );
        throw Error(
          "Submission unconfirmed. Check the queue and machine before retrying. " +
            (error.message || ""),
        );
      }
    } finally {
      await handle.close();
    }
  });
}

async function sendPanels(
  win,
  dialog,
  j,
  root,
  task,
  save,
  vendor,
  options = {},
) {
  checkRoute({ vendor, mode: j.settings.mode });
  if (j.status !== "Ready" || j.printing) throw Error("Job unavailable");
  const format = options.format === "pdf" ? "pdf" : "tiff";
  j.printing = true;
  save(j);
  try {
    const openOpts = {
      title:
        format === "pdf"
          ? "Choose PDF export or configured RIP hot folder"
          : "Choose TIFF export or configured RIP hot folder",
      properties: ["openDirectory", "createDirectory"],
    };
    if (typeof options.defaultPath === "string" && options.defaultPath) {
      openOpts.defaultPath = options.defaultPath;
    }
    const {
      filePaths: [target],
    } = await dialog.showOpenDialog(win, openOpts);
    if (!target) return;
    const s = j.settings;
    const spots = s.mode.startsWith("UV") && (s.white || s.gloss);
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: [
        "Cancel",
        format === "pdf" ? "Publish Print-Ready PDF" : "Publish TIFF panels",
      ],
      defaultId: 0,
      cancelId: 0,
      message: "A watched folder may start printing immediately",
      detail: [
        j.name,
        vendor +
          " · " +
          s.mode +
          " · " +
          s.media +
          " · " +
          s.dpi +
          " dpi · " +
          format.toUpperCase(),
        target,
        format === "pdf"
          ? "Print-Ready PDF includes CMYK process bands and overprinted named Separation spot layers."
          : "Use a TIFF-capable RIP at 100% scale. Check its ink limits and CMYK settings. This does not encode board commands.",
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
    const exportOpts = {
      spotNames: options.spotNames,
      spotPolarity: options.spotPolarity,
      iccPath: options.iccPath,
    };
    const payload =
      format === "pdf"
        ? {
            pdf: {
              source: path.join(root, j.id),
              target,
              expected: s,
              options: exportOpts,
            },
          }
        : {
            output: {
              source: path.join(root, j.id),
              target,
              expected: s,
              options: exportOpts,
            },
          };
    const names = await locked(target, () => task(payload));
    j.outputStatus =
      vendor +
      " · " +
      (format === "pdf"
        ? "Print-Ready PDF delivered to "
        : names.length + " TIFF panel(s) delivered to ") +
      target +
      " · " +
      names[0];
  } finally {
    j.printing = false;
    save(j);
  }
}

async function sendPanelsIpp(
  win,
  dialog,
  j,
  root,
  task,
  save,
  vendor,
  options = {},
) {
  checkRoute({ vendor, mode: j.settings.mode });
  if (j.status !== "Ready" || j.printing) throw Error("Job unavailable");
  const target = validateIppUrl(options.ippUrl);
  const format = options.format === "pdf" ? "pdf" : "tiff";
  const mimeType = format === "pdf" ? "application/pdf" : "image/tiff";

  j.printing = true;
  save(j);
  const stageDir = path.join(root, ".ipp-stage-" + randomUUID());
  try {
    const attrs = await getPrinterAttributes(target.ippUrl, {
      timeoutMs: 4000,
    });
    if (!attrs.ok) {
      throw Error(`IPP printer returned ${attrs.statusName}`);
    }
    if (attrs.formats?.length && !attrs.formats.includes(mimeType)) {
      throw Error(
        `Printer does not support ${mimeType}. Supported: ${attrs.formats.join(", ")}`,
      );
    }
    const printerLabel = attrs.makeAndModel || attrs.name || target.ippUrl;
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: [
        "Cancel",
        `Send ${format.toUpperCase()} via IPP`,
      ],
      defaultId: 0,
      cancelId: 0,
      message: "Send job directly to IPP / CUPS printer? Printing may start immediately.",
      detail: [
        j.name,
        `${vendor} · ${j.settings.mode} · ${j.settings.dpi} dpi · ${mimeType}`,
        `Printer: ${printerLabel} (${attrs.state})`,
        `URL: ${target.ippUrl}`,
        attrs.stateReasons?.length
          ? `Status reasons: ${attrs.stateReasons.join(", ")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    });
    if (response !== 1) return;

    await fs.mkdir(stageDir, { recursive: true });
    const exportOpts = {
      spotNames: options.spotNames,
      spotPolarity: options.spotPolarity,
      iccPath: options.iccPath,
    };
    const payload =
      format === "pdf"
        ? {
            pdf: {
              source: path.join(root, j.id),
              target: stageDir,
              expected: j.settings,
              options: exportOpts,
            },
          }
        : {
            output: {
              source: path.join(root, j.id),
              target: stageDir,
              expected: j.settings,
              options: exportOpts,
            },
          };

    const names = await locked(target.ippUrl, async () => {
      const generated = await task(payload);
      const jobIds = [];
      for (const fileName of generated) {
        const full = path.join(stageDir, fileName);
        const fh = await fs.open(full, "r");
        try {
          const st = await fh.stat();
          const res = await printJobIpp(target.ippUrl, fh, st.size, {
            jobName: `${j.name} - ${fileName}`,
            documentFormat: mimeType,
          });
          jobIds.push(res.jobId ?? "ok");
        } finally {
          await fh.close();
        }
      }
      return { generated, jobIds };
    });

    j.outputStatus =
      `${vendor} · IPP accepted ${names.generated.length} ${format.toUpperCase()} file(s) ` +
      `(job #${names.jobIds.join(", #")}) · ${target.ippUrl}`;
    return j.outputStatus;
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    j.printing = false;
    save(j);
  }
}

module.exports = {
  sendLocal,
  sendTcp,
  sendLpr,
  publishPRN,
  submitRaw,
  sendPanels,
  sendPanelsIpp,
  checkRaw,
  checkRoute,
  inspectRawHeader,
  validateEndpoint,
};
