const port = process.parentPort;
port.on(
  "message",
  async ({ data: { file, page, settings, dir, output, native } }) => {
    try {
      const engine = require("./engine.cjs");
      const result = native
        ? await require("./raster.cjs").encode(
            native.source,
            native.expected,
            native.options,
          )
        : output
          ? await require("./output.cjs").exportPanels(
              output.source,
              output.target,
              output.expected,
            )
          : settings
            ? await engine.rip(file, settings, dir, (progress) =>
                port.postMessage({ progress }),
              )
            : await engine.inspect(file, page);
      port.postMessage({ result });
    } catch (e) {
      port.postMessage({ error: e.message });
    }
  },
);
