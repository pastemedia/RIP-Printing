# Omega RIP & Print Pro 0.4.0

Windows x64 wide-format RIP and print preparation workstation. This is a standalone desktop application that runs locally without cloud dependencies. The unsigned installer targets the current user. Test on a non-production workstation and staging folder before production printing.

## What's new in 0.4.0

- **36 built-in machine profiles (`machines.json`) + custom machine manager** across all five categories (**Flex**, **Eco-solvent**, **UV**, **UV DTF**, **Sublimation**): Roland (TrueVIS, VersaCAMM, VersaUV, Texart), Mimaki (JV330, CJV300, JFX200, UJF-6042, TS330), Mutoh (XpertJet 1641SR/1642WR), Epson (SureColor S80600, F9470/F10070, and **CUPS + Gutenprint ESC/P2**), HP (Latex 700/800), Canon (Arizona 1300), Fujifilm (Acuity Prime), plus Hoson, BYHX, Senyang, UMC/Ricoh, and Generic profiles.
- **Print-Ready Spot PDF 1.4 export (`pdf-export.cjs`)** alongside enhanced **CMYK + Spot TIFF export (`output.cjs`)**: streams verified CMYK bands with overprinted named `/Separation` spot layers (e.g., `RDG_WHITE`/`RDG_GLOSS`, `White`/`Clear`, `Spot1`/`Spot2`), optional CMYK ICC embedding (TIFF tag `34675` / PDF `/ICCBased`), and configurable TIFF spot polarity (`WhiteIsZero` or `BlackIsZero`).
- **Universal standards-based transports (`routing.cjs`, `ipp.cjs`)**: hot-folder export (TIFF/PDF/PRN), local OEM receiver (`127.0.0.1:9100`), network **TCP/IP RAW (port 9100)**, authentic **RFC 1179 LPR/LPD (port 515)** with single-byte ACK verification, **RFC 8010/8011 IPP / CUPS-Gutenprint (port 631)** direct PDF/TIFF/RAW submission with format pre-flight, and Windows RAW spooling.
- **Live printer telemetry (`telemetry.cjs`)**: strictly read-only **RFC 3805 Printer-MIB SNMPv1** + IPP status merge showing printer state, console message, ink/marker bars, and alerts directly inside **Job setup**.
- **Print-grade color & screening pipeline (`engine.cjs`, `raster.cjs`)**:
  - **Serpentine Floyd-Steinberg FM error diffusion** and **8×8 Bayer** ordered screening (alongside legacy 4×4 Bayer and continuous-tone 8-bit).
  - **Pure black preservation (`100% K`)**, **per-channel ink limits**, and **per-channel gamma** LUTs.
  - **White & Varnish generation modes** (`opacity`, `nonwhite` auto-knockout on opaque white backgrounds, `flood`, `inverse`) with **zero-seam cross-band separable morphological white choke (0–10 px)**.
  - **Inside L-ticks / outside crop / crosshair marks**, pure single-channel **color/nozzle control bar**, and **tile overlap labels**.
  - **2-bit native raster FM screening**, custom monotonic **4-level drop curves**, and **1×–4× vertical sampling ratios**.
- **2D gang-sheet nesting (`layout.js`, `ripNest`)**: deterministic Guillotine Best-Short-Side-Fit packer with optional 90° rotation for roll and flatbed media, utilization percentage, and standard verified separation plates.
- **Reliability & operator UX**:
  - Native physical dimension detection and effective PPI warnings, multi-page batch queueing, live separation/spot/ink-limit heatmap preview switcher, and spool cleanup.
  - Preserved queue order across restarts (`ON CONFLICT` SQLite updates instead of `INSERT OR REPLACE`), single-instance window focus, async Ghostscript EPS conversion with cancel/timeout cleanup, persistent file descriptors per panel, and PDF render caching across bands and copies.
  - Local SDK adapter plugin discovery (`controller.cjs` `discoverAdapters`) scanning `<userData>/spool/adapters/*.adapter.cjs`, plus **SDKs & Adapters** dialog with curated official SDK portals (Mimaki MDL Command SDK, Gutenprint, Hosonsoft, BYHX, Meteor Inkjet) and 1-click install for bundled `adapters-examples/`.

## Hardware & OEM Honesty Boundary

No proprietary closed Hoson, BYHX, Senyang, Roland, Mimaki, Mutoh, Epson, HP, Canon, or Fujifilm USB/board firmware protocol has been reverse-engineered or fabricated. Compatible output for all listed machines is delivered through **documented, standards-based interfaces** (CMYK+Spot TIFF, Print-Ready Spot PDF 1.4, **IPP / CUPS-Gutenprint**, TCP/IP port 9100, RFC 1179 LPR/LPD, RFC 3805 SNMP telemetry, hot folders, Windows GDI/RAW spooler) or a vendor-supplied local adapter plugin implementing `controller.cjs`. Verify every printer, ink set, spot name, scale, and color profile on a test print before production.

## Supported Machine Categories

| Category | Built-in Machine Families | Standard Output Paths |
| --- | --- | --- |
| **Flex** | BYHX KM512i/KM1024i 3.2m, Hoson i3200/Starfire 3.2m, UMC/Ricoh Gen5 3.2m, Generic 3.2m | Hot-folder TIFF/PDF, TCP 9100, LPR, Windows RAW |
| **Eco-solvent** | Roland TrueVIS VG3/SG3 & VS-640i, Mimaki JV330/CJV300, Mutoh XpertJet 1641SR Pro, Epson SureColor S80600, HP Latex 700/800, Hoson/BYHX/Senyang 1.8m, Generic 1.6m | Hot-folder PDF/TIFF, TCP 9100, LPR, Windows RAW |
| **UV** | Mimaki JFX200-2513 EX & UJF-6042 MkII, Roland VersaUV LEF2-300, Canon Arizona 1300, Fujifilm Acuity Prime, Hoson/BYHX 2513, Senyang 6090, Generic 2440×1220 | Spot PDF/TIFF (`White`/`Clear`/`RDG_WHITE`/`RDG_GLOSS`), TCP 9100, LPR, Windows RAW |
| **UV DTF** | Hoson 60cm i3200-U1, BYHX 60cm, Senyang 30cm/60cm XP600, Generic 600mm | Spot PDF/TIFF (`White` + `Varnish` with choke), TCP 9100, LPR, Windows RAW |
| **Sublimation** | Epson SureColor F9470/F10070, Mimaki TS330-1600, Mutoh XpertJet 1642WR Pro, Roland Texart RT-640, Hoson/BYHX i3200-A1 1.9m, Generic 1.62m | Mirrored CMYK TIFF/PDF, TCP 9100, LPR, Windows RAW |

Custom shop machines (dimensions, default DPI, mirror, spot channel names, host/port/LPR queue) can be added, persisted in SQLite, and deleted directly from **Manage** next to **Machine profile**.

## First run

1. Open **Omega RIP and Print Pro**. Import trusted PNG, JPEG, TIFF, PDF, or EPS artwork (EPS requires Ghostscript `gswin64c.exe` / `gs` on `PATH`).
2. Select a **Printer workflow** and **Machine profile** (or click **Manage** to add a custom machine).
3. Use **Native size** when physical dimensions are embedded, check effective PPI warnings, adjust layout, copies, crop, mirror, marks (**Crosshair**, **Inside L-ticks**, **Outside crop**), **Color bar**, and **Tile overlap labels**.
4. For UV / UV DTF, configure **White mode** (`opacity`, `nonwhite` auto-knockout, `flood`, `inverse`), **White choke (px)**, and **Varnish mode**. Switch the preview dropdown (**Composite**, **C/M/Y/K**, **White spot**, **Varnish spot**, **Ink heatmap**) to inspect separations before ripping.
5. Choose screening (**Continuous tone** for exporting to another RIP/PDF/2-bit encoder, or **Floyd-Steinberg FM** / **Bayer 8×8** / **Bayer 4×4** for direct binary plates), **Preserve pure black (100% K)**, per-channel limits, and ICC profile.
6. Click **Add to queue** (or add multiple artworks to **Gang sheet / Nesting** and click **Queue nested sheet**), then **Start queue**.
7. On a **Ready** job, click **Send to RIP** to export **CMYK + Spot TIFF panels** or a **Print-Ready Spot PDF (1.4)** with machine-appropriate spot names, polarity, and optional ICC embedding.
8. Use **Print OEM file** in the top bar only for pre-encoded PRN/PRT/PS/PCL files destined for a local OEM receiver (`127.0.0.1:9100`), BYHX hot folder, **Network TCP/IP (9100)**, **Network LPR/LPD (515)**, or **Windows RAW queue**.

## Native raster export · offline verification

The experimental `0x5555` encoder (`raster.cjs`) packs verified 8-bit continuous-tone plates into 2-bit plane rows aligned to 8 bytes. It supports:
- Channel ordering permutation (each active plate exactly once)
- Vertical sampling ratios `1×`, `2×`, `3×`, `4×` (bounded by `yDpi <= 3600`)
- Screening: **Ordered 4×4 (legacy)** or **Floyd-Steinberg FM (2-bit serpentine)**
- Monotonic 4-level drop curves (`[0, 85, 170, 255]`, `[0, 64, 150, 255]`, `[0, 96, 185, 255]`)

Run `node compare-raster.cjs panel-001.raster reference.prt` to perform byte-level differential verification (exit code `0` = identical, `1` = differences, `2` = error). Do not send unverified `0x5555` files directly to a live board without vendor confirmation.

## Development & CI

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci   # headless/CI dependency install
npm ci                                   # full desktop install
npm test                                 # runs all 30 unit & integration tests
npm start                                # launch Electron desktop app
```

- Build Windows native helpers with Zig 0.13: `npm run build:driver`.
- Build Windows NSIS installer: `npm run dist` (or Linux cross-build via `bash package-windows.sh /path/to/electron-v39.8.10-win32-x64.zip`).
- GitHub Actions CI (`.github/workflows/ci.yml`) runs `npm test` and syntax checks across Node 22 on Ubuntu and Windows.
- Desktop smoke test: start Electron with `--user-data-dir=/tmp/rip-check --remote-debugging-port=9227`, then run `python smoke.py /tmp/rip-check`.

## Controller SDK adapter plugins

`controller.cjs` exposes `transfer(folder, adapter, signal)` and `discoverAdapters(adaptersDir)`. Any vendor-supplied adapter placed at `<userData>/spool/adapters/<name>.adapter.cjs` exporting `{ profile, identify(), begin() }` is validated before being listed or executed inside the utility worker process. See [CONTROLLER-SDK-REQUEST.md](CONTROLLER-SDK-REQUEST.md) for the bilingual hardware integration checklist.

## USB & LAN machine auto-detection (`discover.cjs`)

Click **Detect USB / LAN** in the header (or **Detect** next to **Machine profile**) to run a read-only discovery scan:

- **USB & OS printer queues:** Enumerates connected USB devices (Windows `Win32_PnPEntity` / `Get-Printer`, Linux `/sys/bus/usb/devices`) matching known OEM VIDs (`Roland`, `Mimaki`, `Mutoh`, `Epson`, `HP`, `Canon`, `Fujifilm`), printer-class devices, and installed print queues. Ambiguous USB bridge chips (`Cypress`, `FTDI`, `WCH`) are tagged `low` confidence.
- **LAN discovery:** Sends multicast **mDNS/DNS-SD** PTR queries (`_pdl-datastream._tcp.local`, `_printer._tcp.local`, `_ipp._tcp.local`), runs bounded-concurrency **zero-byte TCP probes** on ports `9100` (RAW) and `515` (LPR) across local `/24` subnets (plus optional explicit IP/CIDR and `127.0.0.1:9100` for PrintExp), and enriches responding hosts via read-only **SNMPv1** (`sysDescr`, `hrDeviceDescr`, `prtGeneralPrinterName`).
- **Safety:** Discovery **never writes print bytes** to raw TCP ports, never auto-starts jobs, and never modifies settings until the operator clicks **1-Click Install**, **Apply only**, or **Customize…**.
- **1-Click Install:** Clicking **1-Click Install** on any detected device idempotently saves the matched machine profile in SQLite, creates its dedicated output/hot folder (`<userData>/spool/machines/<id>/output`), writes `machine-setup.json` and `README-SETUP.txt`, seeds a default workflow preset only if none exists for that mode, checks read-only OS queue/companion RIP readiness, defaults **Send to RIP** to that hot folder, and shows an allowlisted **Official driver ↗** link if vendor software is not yet installed. No installers are silently downloaded or executed.

## Limits and storage

- Raster input limit: 64 million pixels per image. Output is streamed in bounded bands up to 150,000 px wide, 4 billion px per panel, and 500 panels.
- Use **Clean** in the queue header to remove unreferenced imported artwork, `.eps.pdf` caches, and unreferenced `.icc` copies from `spool/`.
