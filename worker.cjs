const port = process.parentPort;
port.on(
  "message",
  async ({
    data: { file, page, settings, dir, output, pdf, native, nest, transfer },
  }) => {
    try {
      const engine = require("./engine.cjs");
      let result;
      if (transfer) {
        const adapter = require(transfer.adapterPath);
        result = await require("./controller.cjs").transfer(
          transfer.folder,
          adapter,
        );
      } else if (native) {
        result = await require("./raster.cjs").encode(
          native.source,
          native.expected,
          native.options,
        );
      } else if (pdf) {
        result = await require("./pdf-export.cjs").exportPdf(
          pdf.source,
          pdf.target,
          pdf.expected,
          pdf.options,
        );
      } else if (output) {
        result = await require("./output.cjs").exportPanels(
          output.source,
          output.target,
          output.expected,
          output.options,
        );
      } else if (nest) {
        result = await engine.ripNest(
          nest.items,
          nest.settings,
          nest.dir,
          (progress) => port.postMessage({ progress }),
        );
      } else if (settings) {
        result = await engine.rip(file, settings, dir, (progress) =>
          port.postMessage({ progress }),
        );
      } else {
        result = await engine.inspect(file, page);
      }
      port.postMessage({ result });
    } catch (e) {
      port.postMessage({ error: e.message });
    }
  },
);
