import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startXinHuoServer, type StartedXinHuoServer } from "@xinhuo/server";
import { desktopMessages, type DesktopLocale } from "./i18n.js";
import {
  resolveWorkspaceFile,
  type WorkspaceFileInfo,
} from "./workspace-files.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRODUCT_NAME = "PYRELINE";
const legacyUserDataName = app.isPackaged
  ? "XinHuo"
  : join("@xinhuo", "desktop");
app.setPath("userData", join(app.getPath("appData"), legacyUserDataName));
let localServer: StartedXinHuoServer | null = null;
let workspacePath = "";
let shutdownStarted = false;
let shutdownComplete = false;
let desktopLocale: DesktopLocale = "en";

type DesktopConfig = {
  workspace?: string;
  locale?: DesktopLocale;
};

function configPath(): string {
  return join(app.getPath("userData"), "desktop.json");
}

function readDesktopConfig(): DesktopConfig {
  try {
    const parsed = JSON.parse(readFileSync(configPath(), "utf8")) as DesktopConfig;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function savedWorkspace(): string | null {
  const workspace = readDesktopConfig().workspace;
  return typeof workspace === "string" && existsSync(workspace) ? workspace : null;
}

function initialLocale(): DesktopLocale {
  const saved = readDesktopConfig().locale;
  if (saved === "zh" || saved === "en") return saved;
  return app.getLocale().toLowerCase().startsWith("zh") ? "zh" : "en";
}

async function chooseWorkspace(): Promise<string | null> {
  const t = desktopMessages(desktopLocale);
  const result = await dialog.showOpenDialog({
    title: t.chooseTitle,
    message: t.chooseMessage,
    properties: ["openDirectory", "createDirectory"],
    buttonLabel: t.useFolder,
  });
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

function rememberWorkspace(path: string): void {
  writeDesktopConfig({ workspace: path });
}

function writeDesktopConfig(patch: DesktopConfig): void {
  writeFileSync(
    configPath(),
    JSON.stringify({ ...readDesktopConfig(), ...patch }, null, 2),
    "utf8",
  );
}

function buildApplicationMenu(): void {
  const t = desktopMessages(desktopLocale);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: PRODUCT_NAME,
        submenu: [
          {
            label: t.switchWorkspace,
            click: async () => {
              const next = await chooseWorkspace();
              if (!next || next === workspacePath) return;
              rememberWorkspace(next);
              app.relaunch();
              app.quit();
            },
          },
          { type: "separator" },
          { role: "quit", label: t.quit },
        ],
      },
      {
        label: t.edit,
        submenu: [
          { role: "undo", label: t.undo },
          { role: "redo", label: t.redo },
          { type: "separator" },
          { role: "cut", label: t.cut },
          { role: "copy", label: t.copy },
          { role: "paste", label: t.paste },
          { role: "selectAll", label: t.selectAll },
        ],
      },
    ]),
  );
}

function uiDist(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "ui")
    : join(__dirname, "../../ui/dist");
}

async function openMainWindow(): Promise<void> {
  const selected =
    process.env.XINHUO_WORKSPACE ?? savedWorkspace() ?? (await chooseWorkspace());
  if (!selected) {
    app.quit();
    return;
  }
  workspacePath = selected;
  rememberWorkspace(selected);
  buildApplicationMenu();

  localServer = await startXinHuoServer({
    projectRoot: selected,
    uiDist: uiDist(),
  });
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: PRODUCT_NAME,
    show: false,
    backgroundColor: "#f7f7f4",
    webPreferences: {
      preload: join(__dirname, "../src/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const allowedOrigin = new URL(localServer.url).origin;
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, targetUrl) => {
    if (new URL(targetUrl).origin !== allowedOrigin) event.preventDefault();
  });
  window.once("ready-to-show", () => window.show());
  await window.loadURL(localServer.url);
}

ipcMain.handle("xinhuo:current-workspace", () => workspacePath);
function workspaceFile(value: unknown): WorkspaceFileInfo | null {
  if (typeof value !== "string") return null;
  try {
    return resolveWorkspaceFile(workspacePath, value);
  } catch {
    return null;
  }
}

ipcMain.handle("xinhuo:workspace-file", (_event, path: unknown) =>
  workspaceFile(path),
);
ipcMain.handle("xinhuo:open-workspace-file", async (_event, path: unknown) => {
  const file = workspaceFile(path);
  if (!file) throw new Error(desktopMessages(desktopLocale).fileUnavailable);
  const error = await shell.openPath(file.absolutePath);
  if (error) throw new Error(error);
});
ipcMain.handle("xinhuo:reveal-workspace-file", (_event, path: unknown) => {
  const file = workspaceFile(path);
  if (!file) throw new Error(desktopMessages(desktopLocale).fileUnavailable);
  shell.showItemInFolder(file.absolutePath);
});
ipcMain.on("xinhuo:set-locale", (_event, locale: unknown) => {
  if (locale !== "zh" && locale !== "en") return;
  desktopLocale = locale;
  writeDesktopConfig({ locale });
  buildApplicationMenu();
});

app.whenReady().then(async () => {
  desktopLocale = initialLocale();
  await openMainWindow();
}).catch((error) => {
  dialog.showErrorBox(
    desktopMessages(desktopLocale).startupFailed,
    error instanceof Error ? error.message : String(error),
  );
  app.quit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  if (!localServer || shutdownComplete) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  void localServer.close().finally(() => {
    shutdownComplete = true;
    localServer = null;
    app.quit();
  });
});
