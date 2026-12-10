// 自动更新：只对打包后的 NSIS 安装版生效。
// 便携版没有安装目录，electron-updater 无法更新，直接跳过。
import { app, dialog, shell } from "electron";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import electronUpdater from "electron-updater";
import { closeUpdateWindow, pushUpdateState, showUpdateWindow } from "./update-window.ts";

// electron-updater 是 CommonJS 包，ESM 下不能命名导入，只能从默认导出解构
const { autoUpdater } = electronUpdater;

const RELEASES_URL = "https://github.com/732524220/ebbinghaus/releases/latest";

// 正在下载的版本；空字符串表示当前没有下载任务
let downloadingVersion = "";
let lastProgressAt = 0;

/** 安装在重启前记下的目标版本，用于判断下次启动是不是旧版本 */
interface PendingUpdate {
  from: string;
  to: string;
}

function pendingPath(): string {
  return join(app.getPath("userData"), "update-pending.json");
}

async function readPending(): Promise<PendingUpdate | null> {
  try {
    const value = JSON.parse(await readFile(pendingPath(), "utf8")) as Partial<PendingUpdate>;
    if (typeof value.from === "string" && typeof value.to === "string") {
      return { from: value.from, to: value.to };
    }
  } catch {
    // 文件不存在或损坏都当作没有待处理更新
  }
  return null;
}

async function writePending(pending: PendingUpdate): Promise<void> {
  try {
    await writeFile(pendingPath(), JSON.stringify(pending), "utf8");
  } catch (error) {
    console.error("记录更新状态失败", error);
  }
}

async function clearPending(): Promise<void> {
  await rm(pendingPath(), { force: true }).catch(() => undefined);
}

/** 启动后延迟检查，避开窗口初始化 */
const FIRST_CHECK_DELAY = 10_000;
/** 之后每 6 小时检查一次 */
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;

let started = false;

/** 当前运行的是不是便携版 */
function isPortable(): boolean {
  return Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
}

function check(): void {
  autoUpdater.checkForUpdates().catch((error) => {
    // 网络不可用、GitHub 限流都不该打扰用户
    console.error("检查更新失败", error);
  });
}

/** 启动自动检查；只在主进程初始化时调用一次 */
export function startAutoUpdate(): void {
  if (started || !app.isPackaged || isPortable()) {
    return;
  }
  started = true;

  autoUpdater.autoDownload = true;
  // 用户选「稍后」时，退出应用再安装
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = console;

  autoUpdater.on("update-available", (info) => {
    downloadingVersion = info.version;
    lastProgressAt = 0;
    showUpdateWindow({
      version: info.version,
      phase: "downloading",
      percent: 0,
      bytesPerSecond: 0,
      transferred: 0,
      total: 0,
    });
  });

  autoUpdater.on("download-progress", (progress) => {
    if (!downloadingVersion) {
      return;
    }
    // 进度事件很密，限制到大约每秒 8 次，避免无谓的 IPC
    const now = Date.now();
    if (now - lastProgressAt < 120 && progress.percent < 100) {
      return;
    }
    lastProgressAt = now;
    pushUpdateState({
      version: downloadingVersion,
      phase: "downloading",
      percent: progress.percent,
      bytesPerSecond: progress.bytesPerSecond,
      transferred: progress.transferred,
      total: progress.total,
    });
  });

  autoUpdater.on("update-downloaded", (info) => {
    downloadingVersion = "";
    closeUpdateWindow();
    void handleDownloaded(info.version);
  });

  autoUpdater.on("error", (error) => {
    console.error("自动更新失败", error);
    if (!downloadingVersion) {
      return;
    }
    pushUpdateState({
      version: downloadingVersion,
      phase: "error",
      percent: 0,
      bytesPerSecond: 0,
      transferred: 0,
      total: 0,
      message: error instanceof Error ? error.message : String(error),
    });
    downloadingVersion = "";
  });

  setTimeout(check, FIRST_CHECK_DELAY);
  setInterval(check, CHECK_INTERVAL);
}

/** 下载完成后先记状态，再询问是否重启；退出时自动安装也能被兜底检测到 */
async function handleDownloaded(version: string): Promise<void> {
  await writePending({ from: app.getVersion(), to: version });
  const result = await dialog.showMessageBox({
    type: "info",
    title: "学！有新版本",
    message: `新版本 ${version} 已下载，重启后生效。`,
    buttons: ["立即重启", "稍后"],
    defaultId: 0,
    cancelId: 1,
  });
  if (result.response !== 0) {
    return;
  }
  try {
    autoUpdater.quitAndInstall();
  } catch (error) {
    await clearPending();
    console.error("启动更新安装失败", error);
    await dialog.showMessageBox({
      type: "error",
      message: "更新安装没有启动，请手动下载新版本。",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 启动时检查上次更新是否装成功。
 * 安装程序被系统或杀软拦下时，下次启动仍是旧版本，这里给出手动下载入口。
 */
export async function checkPendingUpdate(): Promise<void> {
  if (!app.isPackaged || isPortable()) {
    return;
  }
  const pending = await readPending();
  if (!pending) {
    return;
  }
  await clearPending();
  if (pending.to === app.getVersion()) {
    // 新版本已经跑起来了，更新成功
    return;
  }
  if (pending.from !== app.getVersion()) {
    // 用户手动装过别的版本，不判断这次更新
    return;
  }
  const result = await dialog.showMessageBox({
    type: "warning",
    title: "自动更新未完成",
    message: `更新到 ${pending.to} 没有成功，可能被系统或安全软件拦截。`,
    detail: "可以手动下载安装包完成更新，数据不会受影响。",
    buttons: ["打开下载页", "稍后"],
    defaultId: 0,
    cancelId: 1,
  });
  if (result.response === 0) {
    await shell.openExternal(RELEASES_URL);
  }
}

/** 打开 GitHub Releases 下载页，更新失败时的手动入口 */
export function openReleasesPage(): void {
  void shell.openExternal(RELEASES_URL);
}

/** 托盘里的「检查更新」，给用户一个手动入口 */
export async function checkForUpdatesManually(): Promise<void> {
  if (!app.isPackaged) {
    await dialog.showMessageBox({ type: "info", message: "开发模式下不检查更新。" });
    return;
  }
  if (isPortable()) {
    await dialog.showMessageBox({
      type: "info",
      message: "便携版不支持自动更新，请到 GitHub Releases 下载新版本。",
    });
    return;
  }
  try {
    const result = await autoUpdater.checkForUpdates();
    if (!result || result.updateInfo.version === app.getVersion()) {
      await dialog.showMessageBox({
        type: "info",
        message: `已是最新版本（${app.getVersion()}）。`,
      });
    }
  } catch (error) {
    await dialog.showMessageBox({
      type: "error",
      message: "检查更新失败，请稍后再试。",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}
