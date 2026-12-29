// Reference template for NDA-obtained direct board SDKs (Hoson / BYHX / Senyang).
// No proprietary wire protocol is bundled in Omega RIP & Print Pro.
//
// To request an official B2B SDK from your controller vendor or machine OEM,
// use the bilingual English/Chinese request template in CONTROLLER-SDK-REQUEST.md.
// Once obtained, place your wrapped adapter inside <userData>/spool/adapters/*.adapter.cjs.

const profile = {
  vendor: "Hoson", // One of: "Hoson", "BYHX", "Senyang" (or any ALLOWED_VENDORS entry)
  board: "REPLACE-WITH-EXACT-BOARD-MODEL",
  firmware: "REPLACE-WITH-EXACT-FIRMWARE-VERSION",
  model: "REPLACE-WITH-MACHINE-MODEL",
  inkSet: "CMYK",
  mode: "Eco-solvent",
  media: "Vinyl",
  dpi: 720,
  passes: 4,
  direction: "Bi",
  screen: false,
  channels: ["C", "M", "Y", "K"],
  maxWidthPx: 60000,
  maxHeightPx: 150000,
};

async function identify() {
  // Call your official vendor SDK's device-info API and return exact matching fields:
  // return { vendor, board, firmware, model, inkSet };
  throw Error(
    "Template adapter only. Attach your NDA-licensed Hoson/BYHX/Senyang SDK (see CONTROLLER-SDK-REQUEST.md).",
  );
}

async function begin(_verifiedProfile, _panelMetadata) {
  throw Error(
    "Template adapter only. Implement begin() -> { write(band), finish(), abort() } using your licensed vendor SDK.",
  );
}

module.exports = { profile, identify, begin };
