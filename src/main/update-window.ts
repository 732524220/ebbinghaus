// 右下角的更新进度浮窗：显示下载百分比与速度，失败时给出手动下载入口
import { BrowserWindow, screen } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { UpdateState } from "../lib/update.ts";

const here = dirname(fileURLToPath(import.meta.url));

const WIDTH = 380;
const HEIGHT = 160;
const MARGIN = 12;

let win: BrowserWindow | null = null;
// 页面加载完成前的进度先存起来，加载后再补发
let latest: UpdateState | null = null;

function createWindow(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const created = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    x: width - WIDTH - MARGIN,
    y: height - HEIGHT - MARGIN,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: join(here, "../preload/index.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  created.setMenuBarVisibility(false);
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void created.loadURL(`${devUrl}#/update`);
  } else {
    void created.loadFile(join(here, "../renderer/index.html"), { hash: "/update" });
  }

  // showInactive 避免更新下载时抢走输入焦点
  created.once("ready-to-show", () => created.showInactive());
  created.webContents.on("did-finish-load", () => {
    if (latest) {
      created.webContents.send("update:state", latest);
    }
  });
  created.on("closed", () => {
    win = null;
  });
  return created;
}

/** 发现新版本时调用；窗口已存在就直接复用 */
export function showUpdateWindow(state: UpdateState): void {
  latest = state;
  if (!win || win.isDestroyed()) {
    win = createWindow();
    return;
  }
  win.webContents.send("update:state", state);
  if (!win.isVisible()) {
    win.showInactive();
  }
}

/** 下载进度或失败状态；用户手动关掉浮窗后，只有出错才重新弹出 */
export function pushUpdateState(state: UpdateState): void {
  latest = state;
  if (!win || win.isDestroyed()) {
    win = createWindow();
    return;
  }
  win.webContents.send("update:state", state);
  if (state.phase === "error" && !win.isVisible()) {
    win.showInactive();
  }
}

/** 下载完成或开始安装时收起浮窗 */
export function closeUpdateWindow(): void {
  latest = null;
  if (win && !win.isDestroyed()) {
    win.destroy();
  }
  win = null;
}
