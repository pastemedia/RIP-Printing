# Official OEM Driver & RIP Compatibility Matrix

This document records the verified manufacturer driver/RIP download portals, input formats, spot-channel naming rules, and transport boundaries for every machine ecosystem in [machines.json](machines.json).

> **Important:** Omega RIP & Print Pro does **not** bundle proprietary OEM drivers, USB dongle emulators, firmware, or reverse-engineered board protocols. Download signed vendor software directly from the official portals below and keep Windows driver signature enforcement enabled.

## Compatibility Matrix

| Ecosystem | Official Driver / RIP | Official Portal | Verified Input Formats | Verified Spot Channel Names | Supported Transports & Notes | Status |
| --- | --- | --- | --- | --- | --- | --- |
| **Roland** (TrueVIS VG3/SG3, VS-640i, VersaUV LEF2-300, Texart RT-640) | Roland VersaWorks 6 / 7 | https://downloadcenter.rolanddg.com/VersaWorks7 | PDF, EPS, TIFF (extra channels) | `RDG_WHITE`, `RDG_GLOSS` | Hot folders (5 queues in VW6+) or client PPD via RIP server. Do not send raw port 9100 directly to the printer. | `verified-rip-bridge` |
| **Mimaki** (JV330/CJV300, JFX200-2513 EX, UJF-6042 MkII, TS330-1600) | Mimaki RasterLink 7 / 8 + Mimaki Driver (TxLink for sublimation) | https://mimaki.com/download/software.html | PDF, TIFF, EPS, PS | `White` / `Clear` (via RasterLink Special Plate) | Hot Folders. White/Clear ink layers require RasterLink **Special Plate / Create Plate** or **Mono Color Replacement + Composite** setup — Photoshop spot TIFF channels are not auto-mapped without configuration. | `verified-rip-bridge` |
| **Mutoh** (XpertJet 1641SR Pro, XpertJet 1642WR Pro) | Mutoh VerteLith (Harlequin Core) + MSM | https://mutoh.com/support/ | Multi-page PDF, TIFF, PS | `White`, `Varnish` | Watched Hot Folders (supports print, layer, and nesting settings). Use Mutoh Status Monitor (MSM) for device status/firmware. | `verified-rip-bridge` |
| **Epson** (SureColor S80600, F9470/F10070) | Epson Edge Print PRO / ONYX / Caldera | https://epson.com/Support/Printers/Mobile-and-Cloud-Solutions/Epson-Edge-Print-PRO/s/SPT_C12C936661 | PDF (up to 1.7), TIFF | `White`, `Varnish` (in compatible RIP) | Hot Folders, Quick Sets, and IPP (`631`). Disable mirror in the receiving RIP for Sublimation jobs already mirrored by Omega. | `verified-rip-bridge` |
| **Epson Stylus Pro / SureColor P (Open-Source)** | CUPS + Gutenprint ESC/P2 Driver | https://gimp-print.sourceforge.io/ | PDF, TIFF | CMYK (no White/Varnish) | **Built-in direct IPP (port 631)** via `ipp.cjs` and `adapters-examples/ipp-cups.adapter.cjs`. Supports legacy Stylus Pro 4800/7700/7890/7900/9900 & experimental P5000. | `verified-rip-bridge` |
| **HP** (Latex 700 / 800, 700W / 800W) | SAi Flexi / ONYX / Caldera (HP certified RIPs) | https://support.hp.com/drivers/hp-latex-700-printer/38347874 | PDF, TIFF | `Spot_White` (Flexi), `Spot1` (ONYX), `White` (Caldera) | Base 700/800 are CMYK; 700W/800W add White via certified RIP hot folders. | `verified-rip-bridge` |
| **Canon** (Arizona 1300 Series) | ONYX Thrive / PRISMAguide XL | https://downloads.cpp.canon/ProductDownloads/Index/1388 | PDF, CMYK+Spot TIFF | **`Spot1`** (White), **`Spot2`** (Varnish) | Official Canon CPP / ONYX Thrive docs specify `Spot1` and `Spot2` for automatic mapping (fixed in `machines.json`). | `verified-rip-bridge` |
| **Fujifilm** (Acuity Prime) | Caldera / ColorGATE / ONYX | https://www.fujifilm.com/us/en/business/graphics-printing/large-format-printing/acuity-prime/specifications | PDF, TIFF | `White` / `Clear` (Caldera/ColorGATE), `Spot1` / `Spot2` (ONYX) | 2540 × 1270 mm rigid bed, CMYK + White + Clear (+ optional Primer). Hot Folders. | `verified-rip-bridge` |
| **Hoson** (Flex 3.2m, Eco 1.8m, UV 2513, UV DTF 60cm, Sub 1.9m) | Hoson RIIN / PrintExp | https://en.hosonsoft.com/service/ | CMYK+Spot TIFF (RIIN), PRN/PRT (PrintExp) | `White`, `Varnish` | RIIN Hot Folder (**USB dongle required** for activation). Pre-encoded PRN/PRT files target local PrintExp receiver `127.0.0.1:9100`. | `verified-rip-bridge` |
| **BYHX** (Flex 3.2m, Eco 1.8m, UV 2513, UV DTF 60cm, Sub 1.9m) | BYHX Printer Manager / PhotoPrint | https://www.armyjetprinter.com/download/ | TIFF (RIP), PRN/PRT (Printer Manager) | `White`, `Varnish` | BYHX Printer Manager requires **.NET Framework 4** and supports shareable network HotFolders for pre-encoded PRN/PRT files. | `verified-rip-bridge` |
| **Senyang** (Eco 1.8m, UV 6090, UV DTF 30cm/60cm) | Vendor-supplied receiver / PhotoPrint / RIIN | *(No public portal — contact machine supplier)* | TIFF (RIP), PRN/PRT (receiver) | `White`, `Varnish` | Guangzhou Senyang Electronic Technology Co. boards vary by OEM build. Obtain signed receiver software and verify port with the supplier before sending raw PRN/PRT. | `vendor-supplied` |
| **UMC / Ricoh Gen5 & Generic** | Any TIFF / PDF-capable RIP | *(Vendor-supplied)* | CMYK(+Spot) TIFF, PDF | `White`, `Varnish` | Standards-based hot folders, TCP 9100, LPR, IPP, or Windows RAW. Commercial Meteor Inkjet ScanEngine SDK available for Ricoh/Kyocera/Xaar/Konica hardware. | `vendor-supplied` |

## Operator Download & Verification Checklist

1. **Download only from official portals:** Use the **Official driver ↗** and **Official SDK ↗** buttons next to the selected machine profile (backed strictly by HTTPS allowlists in `main.cjs` — no arbitrary URLs).
2. **Keep Windows driver signature enforcement ON:** Ignore legacy manuals instructing you to disable driver signing (`bcdedit` / test signing).
3. **Never flash bundled firmware:** Obtain firmware updates solely through the printer manufacturer's official support utility and only when required.
4. **Verify spot names before production:** Export a small test file to a staging folder first and inspect separation recognition in the receiving RIP (e.g., `RDG_WHITE` in VersaWorks, `Spot1`/`Spot2` in ONYX Thrive, Special Plate setup in RasterLink 7/8).
5. **Confirm scale & choke:** Measure a 100 mm test print at 100% scale and confirm white choke (`1–2 px` typical on UV DTF / UV) before running production stock.

## Integrated Open Standards & SDK Adapters

- **IPP / CUPS-Gutenprint (`ipp.cjs`):** RFC 8010/8011 client supporting `Get-Printer-Attributes` format pre-flight and `Print-Job` submission for PDF, TIFF, and raw PRN/PRT/PS/PCL streams on port `631`.
- **Live Telemetry (`telemetry.cjs`):** Strictly read-only **RFC 3805 Printer-MIB SNMPv1** (`GetRequest`/`GetNextRequest`) + IPP status merge reporting printer state, console message, ink/marker levels, and alerts.
- **Verified External SDK Portals (available via `SDKs & Adapters` in the top bar):**
  - **Mimaki MDL Command SDK** (free registration): https://mimaki.com/download/sdk/ — automation, ink levels, errors, and table control alongside RasterLink.
  - **Gutenprint Open-Source Drivers**: https://gimp-print.sourceforge.io/ — open-source CUPS ESC/P2 raster drivers.
  - **Hosonsoft Service & RIIN/DPF**: https://en.hosonsoft.com/service/ (B2B Open SDK requires OEM inquiry).
  - **Beijing BYHX Official Portal**: https://en.byhx-china.com/down/class/ (B2B SDK requires OEM inquiry).
  - **Meteor Inkjet ScanEngine SDK**: https://www.meteorinkjet.com/products-services/software/scanengine-sdk/ (commercial industrial printhead license).
- **Bundled Adapters (`adapters-examples/`):**
  - `ipp-cups.adapter.cjs` — **Working** controller adapter streaming verified CMYK+Spot bands into a classic TIFF and submitting via IPP.
  - `mimaki-mdl.adapter.cjs` — Honest scaffold checking live SNMP telemetry in `identify()` and failing closed in `begin()` until the registered Mimaki MDL SDK is attached.
  - `board-sdk-template.adapter.cjs` — Template for NDA-obtained Hoson/BYHX/Senyang SDKs (see [CONTROLLER-SDK-REQUEST.md](CONTROLLER-SDK-REQUEST.md)).

## USB & LAN Auto-Detection

Use **Detect USB / LAN** (`discover.cjs`) to locate connected printers and local receivers safely:

- **USB / OS / CUPS Queues:** Detects OEM USB Vendor IDs (`04b8` Epson, `0b08` Roland, `0e1b` Mimaki, `0892` Mutoh, `03f0` HP, `04a9` Canon, `04cb` Fujifilm), USB Printer Class `07`, Windows printer queues, and Linux/macOS **CUPS / Gutenprint** queues (`lpstat -v`/`-p` + PPD inspection). Generic bridge chips (`04b4`, `0403`, `1a86`) are flagged `low` confidence.
- **LAN:** Uses mDNS/DNS-SD (`224.0.0.251:5353`, including `rp=` IPP paths), read-only SNMPv1 identification (`sysDescr`, `hrDeviceDescr`, `prtGeneralPrinterName`), zero-byte TCP connect probes on ports `9100` / `515` / `631` (plus `127.0.0.1:9100` for Hoson PrintExp), and read-only IPP `Get-Printer-Attributes` only when port `631` is open.
- **Non-invasive guarantee:** No print data is ever written during detection, and no profile or endpoint is applied without explicit operator confirmation.
