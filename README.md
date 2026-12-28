# Omega RIP & Print Pro 0.3.0

Windows x64 engineering preview for RIP and print operators. This is a separate program from Signage Studio. It runs locally. The unsigned installer targets the current user. Test on a non-production workstation first.

## Standalone development

Clone https://github.com/pastemedia/RIP-Printing.git and run the development commands below from the repository root. Keep RIP changes and issues here. The source includes both Windows helpers. Generated installers, vendor downloads, and local printer configuration stay outside version control.

## Native raster export · offline verification

This build can pack the local ink plates without running an OEM RIP. Direct board control is unavailable. The separate legacy file-transfer commands do not convert this format or validate a printer.

1. Set the artwork, output DPI, media, ink channels and passes. Leave binary screening off. A 720 dpi input is available for high-resolution tests.
2. Queue and process the job, then select **Native raster**. Review the ordered list of channels. The default is the plate order, which may differ from the physical machine. Each active plate must appear once.
3. Choose the vertical sampling ratio. Double sampling repeats each source row with two different screen phases. It does not add artwork detail.
4. Select **Encode panels** and then **Raster folder**. One .raster file per panel and manifest.json are saved locally. Keep them offline. Do not rename them for a RAW queue.

The experimental format starts with a 48-byte little-endian header and stores 2-bit levels in plane rows, high bits first, aligned to eight bytes. Only the six-channel example at 720 × 1440 dpi has a reference. Other resolutions, channel counts, ink ordering, the assumed pass field, and the screening curve are unqualified. The 4 × 4 ordered screen uses uniform levels. It does not calibrate physical drops, linearise individual heads, or encode motion, interlacing or curing commands.

The ten downloaded Armyjet ZIPs contained one TEST.prt, in the SY A3 textile DTF package. This is a different workflow from UV DTF. Run `unzip -p dist/OEM/2H-SY-DTF-A3-XP600.zip '*TEST.prt' | node check-sample.cjs` to check the complete reference in memory. The check verifies lossless repacking of existing levels only. The [independent format notes](https://github.com/edray28/PRN-Viewer) describe a different printer and several header differences. Neither source establishes the proprietary controller protocol.

## First run

1. Open **Omega RIP and Print Pro** from Start. Import trusted PNG, JPEG, TIFF or PDF artwork. For EPS install an up-to-date Ghostscript separately and put `gswin64c.exe` on PATH. Only the selected source page is printed. Requeue other pages individually.
2. Choose Flex, Eco-solvent, UV, UV DTF or Sublimation. Preset dimensions are examples. Set the measured media width, bed length (zero for rolls), print width, DPI and copies. Verify mirror for sublimation. The starting 200 mm width is a manual target, independent of file DPI. Fit zoom is a screen preview.
3. Check each panel. Copies fill rows with the selected gap. Oversize widths tile horizontally with overlap. A fixed bed paginates vertically. Crop removes the same percentage on all edges before scaling. Marks print **inside** the image. White and varnish follow rendered opacity, including opaque white backgrounds. They do not extract PDF spot colours. Passes and direction are notes only.
4. Set the CMYK profile, tone gamma and total process ink limit. The generic output is for testing. Save and recall one preset per workflow. The print preview shows RGB before conversion. Input is rasterised to sRGB, including PDF artwork. The native Sharp/libvips pipeline uses LittleCMS for CMYK conversion. The optional 4 × 4 ordered screen is experimental. It does not encode head firing data.
5. **Add to queue** then **Start queue**. The queue starts held after restart. Hold takes effect after the current job. Cancel stops a queued or active RIP. Interrupted jobs return to the queue for a clean restart. Ready means files were generated. It does not confirm printing.
6. **Plates** opens the job directory. Each TIFF is 8-bit WhiteIsZero with a full media width and embedded DPI. Zero means no ink. The JSON report lists settings, geometry, media area and equivalent solid ink coverage in square metres. Coverage is not ink volume. The RGB proof is capped at 4096 pixels on its longest side.

## Printer output

**Print RGB proof** opens the OS dialog for a low-resolution check. For full-resolution printing through a Windows driver, turn off spot channels and enable **Include Windows RGB spool** before queueing. After RIP choose **Print via Windows**, select the installed printer, configure media in printer properties, and confirm. The C++ GDI adapter uses the printable origin and checks every panel against the printable area. Set the application width within the driver's printable width. Turn off driver scaling and verify a measured coupon first. Windows controls colour, screening and device settings. RGB output bypasses plate ICC, gamma and ink limits. Monitor or cancel submitted jobs in Windows. Avoid submitting twice.

No proprietary Hoson, BYHX, Senyang, white/varnish controller or printhead protocol has been implemented or certified. Do not send these files as raw controller data. Validate every printer, ink, media and profile combination before production. The Windows adapter requires physical testing.

## OEM printing in 0.2.0

**Start with a test folder outside the production queue.** The Windows app does not install or launch OEM software. Obtain licensed and signed software for the exact model. Keep Windows driver signature enforcement enabled, even if an older OEM manual suggests disabling it. Do not flash bundled firmware. OEM package names describe examples, not hardware detection.

### From artwork

1. Extract Omega-ICC.zip into its own folder. Select the workflow and choose **OEM profile library** under Ink channels. Match the machine, head count, media and print mode before choosing **Load from Omega-ICC folder**. The first use asks for the extracted folder. The app checks SHA-256 before importing. These PhotoPrint profiles are candidates for testing. Profile names refer to OEM modes and may use asymmetric resolutions. Omega's DPI sets input raster size independently. The pass count is a note. No flex solvent profile has been identified.
2. Disable binary screening. Run the queue. Choose **Send to RIP** on a ready job and select a test folder. Each panel becomes a single CMYK TIFF. UV jobs can contain White and Varnish as additional Photoshop spot samples with opaque ink represented by zero. Software that ignores the Photoshop metadata can drop or misinterpret them. Inspect every separation in the receiving application and confirm scale, layer order, overprint, ink limits and colour settings. Avoid double conversion. Re-RIP jobs from 0.1.0 if verification data is missing.
3. After validation, choose a configured TIFF hot folder, such as RIIN Tools → Hot Folder (English manual page 35). A watched folder may print immediately. All panels are checked before publishing the first file. File publication is atomic per panel only. Check for partial delivery before repeating. The receiving RIP encodes board commands. Never send TIFFs directly to a RAW queue.

### From a printer-ready file

Use **Print OEM file** only for a PRN or PRT already encoded for the exact target. An extension alone cannot identify the machine. These paths bypass Omega's artwork, colour and layout settings. The family selection chooses a transfer method. It cannot detect the connected board.

| Destination | Required setup | Evidence |
| --- | --- | --- |
| Hoson | Start the correct PrintExp build. Confirm that it owns 127.0.0.1 port 9100. | Armyjet HS eco-solvent and UV DTF Project.ini files specify the local address and port. |
| BYHX | Select a PRN, then the configured Printer Manager PRN hot folder. Verify the watcher in the installed build. | Armyjet eco-solvent and sublimation packages include Joblist.xml with a HotFolder entry and PRN records. Do not reuse the example paths. |
| Senyang candidate | Verify the local receiver with the supplier before using port 9100. | A separate Armyjet SY A3 textile DTF guide describes this local RAW port. It does not establish Senyang identity or UV DTF compatibility. |
| Windows RAW | Choose an installed printer queue documented to accept the exact file format. | Uses the Windows spooler with data type RAW and reports the Windows job ID. |

Only one local receiver can own the port. Close unrelated receiver programs. The local transfer confirms bytes written, not device acceptance. Check the OEM queue before any retry. An autotest file from a different printer is unsafe. Windows GDI RGB proof or driver output remains separate. No printer was physically tested.

OEM sources include [Armyjet technical downloads](https://www.armyjetprinter.com/download/), [Hoson RIIN drivers](https://en.hosonsoft.com/service/) and [Hoson software](https://en.hosonsoft.com/service/?page=2). DPF files belong in the compatible RIIN version. They are not Windows spooler drivers. VPrintExp is for single-pass machines.

## Limits and storage

- Raster input is limited to 64 million pixels per image. Output is processed in bands with a maximum of 150,000 pixels across, 4 billion pixels per panel and 500 panels. Allow 4 to 6 bytes per output pixel for plates, plus 4 for optional driver data, proofs and temporary files.
- The local Electron user-data folder contains `spool` with imported sources, profiles, job outputs and SQLite history. Delete removes a job and generated output. Imported files and profile copies persist across deletion and uninstall. Back up before clearing storage.
- This preview has no printer calibration wizard, independent per-channel linearisation curves, mixed-artwork nesting, machine telemetry or proprietary multi-ink output.

## Development

Use Node 22.13+ and run `npm ci`, `npm test` and `npm start` in this directory. Build the Windows helper with Zig 0.13 using `npm run build:driver`. On Windows, `npm run dist` builds an NSIS package. For a Linux cross-build use `bash package-windows.sh /path/to/electron-v39.8.10-win32-x64.zip` with Zig 0.13, unzip and makensis on PATH. The script checks the archive against the npm Electron checksum.

For the desktop test start Electron with an empty disposable profile, `--user-data-dir=/tmp/rip-check --remote-debugging-port=9227`. Run `python smoke.py /tmp/rip-check` with Python Playwright and Pillow. Close the debugging instance afterward. Never enable remote debugging on a production workstation.

## Controller integration status

The source includes an internal transfer interface in `controller.cjs`. There are no hardware adapters registered or connected to the UI. No board model, firmware or print mode is qualified. The OEM file paths below are separate from this internal SDK interface.

The RIP records pixel dimensions and per-ink SHA-256 checksums in the job report. Re-RIP older jobs before transfer. The interface checks the entire job before identifying the controller. A trusted adapter must supply a supported profile, identify the actual device, and stage ordered 8-bit ink planes through begin/write/finish/abort. Data is top-down with zero for no ink. Only finish may release staged data for printing. Do not retry uncertain submissions automatically. The adapter must implement vendor-specific screening, channel mapping, transport and status handling according to the actual board documentation. Mock tests use invented device identities with no network connection.

For each printer supply the model, board revision, firmware, printhead layout, ink order, controller application/version, and applicable OEM SDK or supported print interface documentation. Confirm device identity, rejection of incompatible jobs, cancellation, and measured test prints on each target configuration before enabling it.

## Compare a panel with a known-good print file

Use the same artwork, panel dimensions, resolution, passes, screening and physical ink order as the reference. Keep both files local and close any application writing to them.

```sh
node compare-raster.cjs panel-001.raster reference.prt
```

The first file must use Omega's experimental layout. The tool compares header fields and file lengths first. If those agree, it streams both payloads and reports the first differing two-bit level. Byte, row, plane and x positions start at zero. Look up the plane in the manifest's order array. A padding flag marks differences beyond the printable width.

Exit code 0 means byte equality, 1 means differences and 2 means invalid input or a read failure. A match applies only to that file. It cannot establish USB or Ethernet framing, ink mapping, printer readiness or completion. The [Hoson PrintExp notes](https://github.com/dounix/hoson) describe a software listener. Do not use that port as a board endpoint.
