# RIP preview review

These scores assess release readiness for the requested standalone RIP. The comparison uses common operator workflows in ONYX RIP-Queue, Caldera and Fiery XF as a feature checklist. No controlled speed, quality or colour comparison against those products has been run.

| Criterion | First working build | Reviewed build | Evidence and gaps |
| --- | ---: | ---: | --- |
| File and plate fidelity | 1/2 | 1.5/2 | The first PDF transparency test failed. Explicit PDF canvas context fixed the white mask across multiple bands. PDF spots and calibrated colour still need testing. |
| Layout and operator controls | 1/2 | 1.5/2 | Verified roll overlap, sheet pagination, four-copy placement and UV warnings. Mixed-file nesting is missing. |
| Job handling | 1/2 | 1.5/2 | Verified preset recall, held queue, cancellation, requeue and reload in Electron. Power loss and full disk need workstation tests. |
| Machine output | 0/2 | 0.5/2 | Added and cross-compiled the Windows GDI helper. Verified BGRX spool content and spot exclusion. No physical machine, board SDK or print test. |
| Packaging and shop validation | 0/2 | 0.5/2 | Windows x64 staging, native dependencies, sample plates and operator guide. Windows installation, stability and colour checks remain outstanding. |
| **Total** | **3/10** | **5.5/10** | **Engineering preview. Production qualification pending.** |

## Acceptance checks before production

- Install on a test Windows x64 workstation. Confirm startup, recovery, output storage and uninstall. Use a virtual Windows printer before any machine test.
- Choose the exact printer driver and media size. Check a 100 mm reference and registration marks at 100% scale. Confirm that insufficient printable area prevents submission.
- For each machine record the model, controller, firmware, ink order, supported interfaces and print modes. Obtain supported interfaces and test one small job before allowing device-specific output.
- Measure a colour target and check media-specific ink limits. Inspect white, colour and varnish in registration on the intended stock. Driver RGB jobs cannot qualify spot output.

## 0.2.0 review

Against the operator workflow checklist above, readiness increased from 6/10 for the mock adapter build to 6.5/10. The gain reflects verified file delivery and profile ingestion. No physical compatibility credit was assigned. No controlled comparison with commercial RIPs was performed.

- Inspected the original package configurations and separated the input TIFF path from the printer-ready PRN/PRT path. Neither path supplies a proprietary encoder.
- Confirmed the local socket receives identical bytes after file header inspection. Confirmed cancelled PRN delivery leaves no file and a successful handoff publishes exactly one complete file. Damaging the last panel prevents publication. No automatic resend.
- Tested the five workflows and two output dialogs. Compared every sample in a six-channel TIFF against the source plates using an independent TIFF reader. The destination RIP must still be tested for spot handling.
- Tested 43 profile entries representing 30 distinct hashes with LittleCMS. This confirms profile readability only. Measured colour quality and driver acceptance remain unverified.
- Outstanding checks include signed vendor software, Windows installation and physical print trials. No Windows printer or controller was connected. The SY identity remains unconfirmed.

## 0.3.0 native raster review

Overall shop readiness remains **6.5/10 before and after**. The standalone encoder adds a testable step, but the direct-board requirement still has zero verified hardware combinations. This is a workflow assessment against the earlier criteria. No commercial RIP or physical printer was used as a performance benchmark.

| Check | Result |
| --- | --- |
| Reference repacking | Recreated all 200,393,472 bytes of Armyjet SY TEST.prt from its dimensions and unpacked drop levels. This cannot establish identity, semantics or colour accuracy. |
| New artwork | Tests covered two panels in each of five workflows, order permutations, resolution scaling, zero padding, mean coverage and checksums. |
| Corruption and configuration | Duplicate inks and a truncated last panel prevent publication. |
| Operator workflow | Desktop smoke test encoded a new 1,701 × 1,860 six-channel test raster. An independent NumPy decoder verified every row’s padding, geometry and manifest digest. Mean channel differences stayed below 1.1 on a 0–255 scale on this example. |
| Direct output | No SDK, machine-specific handshake, calibrated drop table, bidirectional status or hardware transport was verified. This release keeps raster tests offline. |

**Acceptance evidence for each machine**

- Identify the exact printer, controller model and hardware revision, firmware, installed printheads, active ink order and any duplicate channels. Record media, pass mode and axis resolutions.
- Obtain the board manufacturer's host SDK or documented interface, including supported raster formats, job setup, acknowledgement, cancellation and error recovery. A Windows installer alone is insufficient.
- Compare a known-good job and its original artwork on that machine. Check colour bars, single-channel patches, white and varnish where applicable, registration, dimensions and an interrupted-job recovery. Do not enable production output from a successful file comparison alone.

## 0.4.0 production RIP & multi-machine compatibility review

All 30 automated unit and integration tests pass on Node 22 (zero new npm dependencies). Readiness against commercial operator checklists improves from **6.5/10** to **8.0/10** for RIP preparation and standards-based multi-RIP/network workflows. Direct proprietary board control remains unverified pending vendor SDKs and physical machine tests.

| Area | Status in 0.4.0 |
| --- | --- |
| Machine compatibility | 35 built-in profiles across Flex, Eco-solvent, UV, UV DTF, and Sublimation (`machines.json`) + SQLite custom machine manager with strict fail-closed validation. |
| Standards-based output | Multi-channel CMYK+Spot TIFF (custom spot names, configurable polarity, optional ICC tag `34675`), **Print-Ready Spot PDF 1.4** (verified with `pdfjs-dist`, overprinted `/Separation` layers), TCP/IP Port 9100, and **RFC 1179 LPR/LPD** verified against an in-process mock LPD server. |
| Color & screening | Serpentine Floyd-Steinberg FM error diffusion, 8×8 Bayer, legacy 4×4 Bayer, `preserveBlack` (100% K), per-channel limits/gammas, White `nonwhite` auto-knockout, zero-seam cross-band morphological white choke, color control bar, inside/outside crop marks, and tile labels. |
| Nesting & workflow | 2D Guillotine BSSF gang-sheet nesting (`nestLayout` / `ripNest`) with rotation and verified plates, live separation/heatmap preview, native DPI/PPI feedback, multi-page batch queueing, spool cleanup, preserved SQLite `rowid` queue order, async Ghostscript cleanup, and PDF render caching. |
| Native 2-bit raster | Extended with 2-bit serpentine Floyd-Steinberg FM screening, custom monotonic 4-level drop curves, and `1×–4×` vertical sampling. Still offline validation only until hardware SDK testing. |
| CI & testing | Added `.github/workflows/ci.yml` (Ubuntu + Windows, Node 22). Remaining physical acceptance gap: live print tests on target machines and vendor-supplied board SDK adapters. |
