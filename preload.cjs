const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("press", {
  call: (cmd, arg) => ipcRenderer.invoke("press", cmd, arg),
  listen: (fn) => ipcRenderer.on("jobs", (_, jobs) => fn(jobs)),
});
