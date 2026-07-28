const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("xinhuoDesktop", {
  currentWorkspace: () => ipcRenderer.invoke("xinhuo:current-workspace"),
  setLocale: (locale) => ipcRenderer.send("xinhuo:set-locale", locale),
  workspaceFile: (path) => ipcRenderer.invoke("xinhuo:workspace-file", path),
  openWorkspaceFile: (path) => ipcRenderer.invoke("xinhuo:open-workspace-file", path),
  revealWorkspaceFile: (path) => ipcRenderer.invoke("xinhuo:reveal-workspace-file", path),
});
