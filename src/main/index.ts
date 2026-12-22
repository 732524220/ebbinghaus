// 主进程：托盘常驻、全局快捷键、录入窗 / 复习窗 / 讲义窗、数据读写
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
  type OpenDialogOptions,
} from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, constants as fsConstants } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
  copyFile,
  cp,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Grade, Heading, HeadingDraft, Item, Source, UndoKind, WordEntry } from "../lib/types.ts";
import {
  emptyAnnotationDoc,
  isPageNumber,
  isSourceId,
  parseAnnotationDoc,
  type AnnotationDoc,
} from "../lib/annotations.ts";
import { ItemStore, parseStoreData } from "../lib/store.ts";
import { DEFAULT_CATEGORY, todayKey, upcomingSummary } from "../lib/scheduler.ts";
import {
  annotationsBackupName,
  annotationsBackupsToPrune,
  backupName,
  backupsToPrune,
} from "../lib/backup.ts";
import { hasCloze } from "../lib/cloze.ts";
import { csvTemplate, type ImportRow } from "../lib/csv.ts";
import { parseAnkiApkg } from "./anki.ts";
import { migrateUserData } from "./migrate.ts";
import {
  checkForUpdatesManually,
  checkPendingUpdate,
  openReleasesPage,
  startAutoUpdate,
} from "./updater.ts";
import { lookupFullDictionary } from "../lib/full-dict.ts";
import { backupFileName, itemsToCsv } from "../lib/export.ts";
import { extractArchive, listArchiveEntries, writeArchive } from "../lib/archive.ts";
import {
  cancelAi,
  generateAiQuestions,
  getAiConfig,
  saveAiConfig,
  testAiConnection,
} from "./ai.ts";
import type { AiConfigInput, AiGenerateInput } from "../lib/ai.ts";

// ESM 下没有 __dirname，用 import.meta.url 推出当前目录
const here = dirname(fileURLToPath(import.meta.url));

let store: ItemStore;
// 最近一次可撤销的复习操作；只保留一步，重启就失效（撤销是「刚刚点错了」的场景，不需要落盘）
let pendingUndo: { kind: UndoKind; item: Item } | null = null;
let quickAddWindow: BrowserWindow | null = null;
let reviewWindow: BrowserWindow | null = null;
let practiceWindow: BrowserWindow | null = null;
let importWindow: BrowserWindow | null = null;
let manageWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

/** 开发时加载 Vite 开发服务器，打包后加载本地文件 */
function loadPage(
  win: BrowserWindow,
  page: "quick-add" | "review" | "practice" | "import" | "manage" | "settings",
): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(`${devUrl}#/${page}`);
  } else {
    void win.loadFile(join(here, "../renderer/index.html"), { hash: `/${page}` });
  }
}

/** 每天首次启动时备份一份 data.json 与标注目录，只保留最近 7 份 */
async function backupDailyData(): Promise<void> {
  const dir = join(app.getPath("userData"), "backups");
  const dateKey = todayKey();
  try {
    await mkdir(dir, { recursive: true });
    const target = join(dir, backupName(dateKey));
    try {
      // 当天已经有备份就跳过，保留当天最早的状态
      await copyFile(store.path, target, fsConstants.COPYFILE_EXCL);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // 当天已备份，或首次启动还没有数据文件
      if (code !== "EEXIST" && code !== "ENOENT") {
        throw error;
      }
    }
    // 手写标注体积小但不可重建，和 data.json 一起按天备份
    try {
      await cp(annotationsDir(), join(dir, annotationsBackupName(dateKey)), {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "ENOENT") {
        throw error;
      }
    }
    const names = await readdir(dir);
    for (const name of backupsToPrune(names, 7)) {
      await unlink(join(dir, name));
    }
    for (const name of annotationsBackupsToPrune(names, 7)) {
      await rm(join(dir, name), { recursive: true, force: true });
    }
  } catch (error) {
    // 备份失败不能影响启动
    console.error("每日备份失败", error);
  }
}

/** 恢复完整备份：先解到临时目录并校验，再替换资源目录与 data.json */
async function restoreArchive(filePath: string): Promise<{ items: number }> {
  const userData = app.getPath("userData");
  const temp = join(userData, `.restore-${Date.now()}`);
  try {
    const { files } = await extractArchive(filePath, temp);
    if (!files.includes("data.json")) {
      throw new Error("备份文件里没有 data.json，不是学！的完整备份");
    }
    const data = parseStoreData(await readFile(join(temp, "data.json"), "utf8"));
    // 覆盖前把当前数据另存一份，恢复错了还能找回来
    await copyFile(store.path, `${store.path}.backup-${Date.now()}`).catch(() => undefined);

    const stamp = Date.now();
    const swapped: Array<{ target: string; old: string | null }> = [];
    try {
      for (const part of ["media", "sources", "annotations"] as const) {
        if (!files.some((name) => name.startsWith(`${part}/`))) {
          continue;
        }
        const target = join(userData, part);
        const old = `${target}.old-${stamp}`;
        let hadOld = false;
        try {
          await rename(target, old);
          hadOld = true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw error;
          }
        }
        try {
          await rename(join(temp, part), target);
        } catch (error) {
          // 新目录没换上去，把旧目录挪回来
          if (hadOld) {
            await rename(old, target).catch(() => undefined);
          }
          throw error;
        }
        swapped.push({ target, old: hadOld ? old : null });
      }
    } catch (error) {
      // 已换上的目录回滚，保持旧资源可用
      for (const item of swapped.reverse()) {
        await rm(item.target, { recursive: true, force: true }).catch(() => undefined);
        if (item.old) {
          await rename(item.old, item.target).catch(() => undefined);
        }
      }
      throw error;
    }

    store.replaceAll(data);
    await store.save();
    for (const item of swapped) {
      if (item.old) {
        await rm(item.old, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    refreshTray();
    broadcast("items:changed");
    return { items: store.list().length };
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 快捷键录入窗：无边框、置顶、失焦自动收起 */
function createQuickAddWindow(): BrowserWindow {
  if (quickAddWindow && !quickAddWindow.isDestroyed()) {
    return quickAddWindow;
  }

  const win = new BrowserWindow({
    width: 460,
    height: 300,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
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

  win.setMenuBarVisibility(false);
  loadPage(win, "quick-add");

  // 点到别处就收起，避免挡在正在用的程序前面
  win.on("blur", () => {
    if (!win.webContents.isDevToolsOpened()) {
      win.hide();
    }
  });
  win.on("closed", () => {
    quickAddWindow = null;
  });

  quickAddWindow = win;
  return win;
}

function showQuickAdd(): void {
  const win = createQuickAddWindow();
  win.center();
  win.show();
  win.focus();
  // 通知界面清空上一轮输入
  win.webContents.send("window:reset");
}

/** 复习窗：显示今天到期的条目 */
function showReview(): void {
  if (!reviewWindow || reviewWindow.isDestroyed()) {
    reviewWindow = new BrowserWindow({
      width: 560,
      height: 640,
      minWidth: 420,
      minHeight: 360,
      show: false,
      frame: false,
      webPreferences: {
        preload: join(here, "../preload/index.mjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    reviewWindow.setMenuBarVisibility(false);
    loadPage(reviewWindow, "review");
    reviewWindow.on("closed", () => {
      reviewWindow = null;
    });
  }
  reviewWindow.show();
  reviewWindow.focus();
  // 每次打开都回到「今日复习概览」，不一上来就铺卡片
  reviewWindow.webContents.send("window:reset");
}

/** 今日单词练习窗：只练今天新录入的词，不改复习间隔 */
function showPractice(): void {
  if (!practiceWindow || practiceWindow.isDestroyed()) {
    practiceWindow = new BrowserWindow({
      width: 560,
      height: 640,
      minWidth: 420,
      minHeight: 360,
      show: false,
      frame: false,
      webPreferences: {
        preload: join(here, "../preload/index.mjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    practiceWindow.setMenuBarVisibility(false);
    loadPage(practiceWindow, "practice");
    practiceWindow.on("closed", () => {
      practiceWindow = null;
    });
  }
  practiceWindow.show();
  practiceWindow.focus();
  // 重新打开时从头开始，不沿用上次的进度
  practiceWindow.webContents.send("window:reset");
}

/** 讲义窗：导入 PDF、核对标题、选择本次学习的范围 */
function showImport(): void {
  if (!importWindow || importWindow.isDestroyed()) {
    importWindow = new BrowserWindow({
      width: 1240,
      height: 820,
      minWidth: 960,
      minHeight: 560,
      show: false,
      frame: false,
      webPreferences: {
        preload: join(here, "../preload/index.mjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    importWindow.setMenuBarVisibility(false);
    loadPage(importWindow, "import");
    importWindow.on("closed", () => {
      importWindow = null;
    });
  }
  importWindow.show();
  importWindow.focus();
}

/** 管理窗：搜索、编辑、删除条目，以及备份导出与恢复 */
function showManage(): void {
  if (!manageWindow || manageWindow.isDestroyed()) {
    manageWindow = new BrowserWindow({
      width: 980,
      height: 720,
      minWidth: 760,
      minHeight: 520,
      show: false,
      frame: false,
      webPreferences: {
        preload: join(here, "../preload/index.mjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    manageWindow.setMenuBarVisibility(false);
    loadPage(manageWindow, "manage");
    manageWindow.on("closed", () => {
      manageWindow = null;
    });
  }
  manageWindow.show();
  manageWindow.focus();
  manageWindow.webContents.send("window:reset");
}

/** AI 设置窗：Base URL、模型、密钥都由主进程保管 */
function showSettings(): void {
  if (!settingsWindow || settingsWindow.isDestroyed()) {
    settingsWindow = new BrowserWindow({
      width: 560,
      height: 560,
      minWidth: 460,
      minHeight: 460,
      show: false,
      frame: false,
      webPreferences: {
        preload: join(here, "../preload/index.mjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    settingsWindow.setMenuBarVisibility(false);
    loadPage(settingsWindow, "settings");
    settingsWindow.on("closed", () => {
      settingsWindow = null;
    });
  }
  settingsWindow.show();
  settingsWindow.focus();
}

/** userData 下的页图目录 */
function mediaDir(): string {
  return join(app.getPath("userData"), "media");
}

/** userData 下的手写标注目录，按讲义 id / 页码分文件 */
function annotationsDir(): string {
  return join(app.getPath("userData"), "annotations");
}

/** 一页标注的文件路径 */
function annotationPath(sourceId: string, page: number): string {
  return join(annotationsDir(), sourceId, `${page}.json`);
}

// 全量词库只读一次；首次查询核心词库没有的词时才载入
let fullDictionaryPromise: Promise<Buffer | null> | null = null;

function loadFullDictionary(): Promise<Buffer | null> {
  if (!fullDictionaryPromise) {
    // 开发时在项目 resources，打包后在进程的 resources；按实际存在的位置取
    const devPath = join(here, "..", "..", "resources", "word-dict-full.txt");
    const packagedPath = join(process.resourcesPath, "word-dict-full.txt");
    const path = existsSync(devPath) ? devPath : packagedPath;
    fullDictionaryPromise = readFile(path).catch((error) => {
      console.error(`全量词库读取失败：${path}`, error);
      return null;
    });
  }
  return fullDictionaryPromise;
}

/** 把界面标题补上 id 与来源，落盘用 */
function toHeadings(sourceId: string, payloads: HeadingDraft[]): Heading[] {
  return payloads
    .filter((payload) => payload.title.trim())
    .sort((left, right) => left.lineIndex - right.lineIndex)
    .map((payload) => ({
      id: payload.id || randomUUID(),
      sourceId,
      level: payload.level,
      title: payload.title.trim(),
      chapter: payload.chapter.trim(),
      path: payload.path.trim(),
      page: payload.page,
      lineIndex: payload.lineIndex,
      inline: payload.inline,
      content: payload.content,
    }));
}

/** 把 base64 页图写到 userData/media，返回相对路径 */
async function savePageImage(headingId: string, dataUrl: string): Promise<string> {
  const match = /^data:image\/jpe?g;base64,(.+)$/.exec(dataUrl);
  if (!match) {
    throw new Error("页图格式不正确");
  }
  const relative = join("media", `${headingId}.jpg`);
  const absolute = join(app.getPath("userData"), relative);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, Buffer.from(match[1], "base64"));
  return relative;
}


/** 刷新托盘提示与右键菜单（待复习数量会变） */
function refreshTray(): void {
  if (!tray) {
    return;
  }
  const count = store.countDue();
  tray.setToolTip(count > 0 ? `学！ · 今日待复习 ${count} 条` : "学！ · 今天没有待复习");

  const loginSettings = app.getLoginItemSettings();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "快速添加    Ctrl+Alt+N", click: showQuickAdd },
      { label: `打开复习${count > 0 ? `（${count}）` : ""}    Ctrl+Alt+R`, click: showReview },
      { label: "导入讲义    Ctrl+Alt+I", click: showImport },
      { label: "管理条目    Ctrl+Alt+M", click: showManage },
      { label: "AI 设置", click: showSettings },
      { type: "separator" },
      {
        label: "开机自启",
        type: "checkbox",
        checked: loginSettings.openAtLogin,
        // 开发模式下注册的是 electron.exe，会污染系统启动项，因此只在打包后可用
        enabled: app.isPackaged,
        click: (item) => {
          app.setLoginItemSettings({ openAtLogin: item.checked });
          refreshTray();
        },
      },
      { type: "separator" },
      {
        label: `检查更新（v${app.getVersion()}）`,
        enabled: app.isPackaged,
        click: () => void checkForUpdatesManually(),
      },
      { type: "separator" },
      { label: "退出", click: () => app.quit() },
    ]),
  );
}

function createTray(): void {
  const icon = nativeImage.createFromPath(join(app.getAppPath(), "assets", "icon.png"));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
  tray.on("click", showReview);
  refreshTray();
}

/** 数据变化后通知所有窗口刷新 */
function broadcast(channel: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(channel);
  }
}

/** 记下操作前的条目快照，供「撤销上一步」还原 */
function rememberUndo(kind: UndoKind, before: Item | undefined): void {
  pendingUndo = before ? { kind, item: structuredClone(before) } : null;
}

function registerIpc(): void {
  ipcMain.handle(
    "items:add",
    async (
      _event,
      payload: {
        question: string;
        answer?: string;
        learnedOn?: string;
        category?: string;
        kind?: "text" | "word" | "cloze";
        phonetic?: string;
        tags?: string[];
        note?: string;
      },
    ) => {
      const item = store.add({
        question: payload.question,
        answer: payload.answer,
        learnedOn: payload.learnedOn,
        category: payload.category,
        kind: payload.kind,
        phonetic: payload.phonetic,
        tags: payload.tags,
        note: payload.note,
      });
      await store.save();
      refreshTray();
      broadcast("items:changed");
      return item;
    },
  );

  // 输入「计算机：」这类分类行时，即使下面没有内容也先把分类建出来
  ipcMain.handle("categories:create", async (_event, name: string) => {
    const categories = store.createCategory(name);
    await store.save();
    return categories;
  });

  ipcMain.handle("items:list-due", () => store.due());

  ipcMain.handle("items:review", async (_event, payload: { id: string; grade: Grade }) => {
    const before = store.get(payload.id);
    const item = store.review(payload.id, payload.grade);
    rememberUndo("review", before);
    await store.save();
    refreshTray();
    broadcast("items:changed");
    return item;
  });

  // 撤销最近一次复习操作：还原条目快照，由界面把卡片拉回原位
  ipcMain.handle("items:undo", async () => {
    if (!pendingUndo) {
      return null;
    }
    const entry = pendingUndo;
    pendingUndo = null;
    const item = store.restore(entry.item);
    await store.save();
    refreshTray();
    broadcast("items:changed");
    return { kind: entry.kind, item };
  });

  ipcMain.handle("items:count", () => store.countDue());

  // 未来 7 天每天的到期数量，供复习概览做规模预测
  ipcMain.handle("items:upcoming", () => upcomingSummary(store.list(), 7));

  ipcMain.handle("categories:list", () => store.listCategories());

  // 管理窗：全部条目、编辑、删除
  ipcMain.handle("items:list-all", () => store.list());

  ipcMain.handle(
    "items:update",
    async (
      _event,
      payload: {
        id: string;
        question?: string;
        answer?: string;
        category?: string;
        phonetic?: string;
        tags?: string[];
        note?: string;
        suspended?: boolean;
      },
    ) => {
      const before = store.get(payload.id);
      const item = store.update(payload.id, {
        question: payload.question,
        answer: payload.answer,
        category: payload.category,
        phonetic: payload.phonetic,
        tags: payload.tags,
        note: payload.note,
        suspended: payload.suspended,
      });
      // 只有「暂停」值得撤销；改内容、标签有表单可以自己改回去
      if (payload.suspended === true) {
        rememberUndo("suspend", before);
      }
      await store.save();
      refreshTray();
      broadcast("items:changed");
      return item;
    },
  );

  // 手动推后到期日，例如「明天再来」；不改间隔和历史
  ipcMain.handle("items:postpone", async (_event, payload: { id: string; days: number }) => {
    const before = store.get(payload.id);
    const item = store.postpone(payload.id, payload.days);
    rememberUndo("postpone", before);
    await store.save();
    refreshTray();
    broadcast("items:changed");
    return item;
  });

  ipcMain.handle("items:delete", async (_event, id: string) => {
    store.delete(id);
    await store.save();
    refreshTray();
    broadcast("items:changed");
  });

  // 批量导入：按「分类 + 问题」去重，一次落盘
  ipcMain.handle("items:import", async (_event, rows: ImportRow[]) => {
    const existing = new Set(
      store
        .list()
        .map((item) => `${item.category}\u0000${item.question.trim().toLowerCase()}`),
    );
    let added = 0;
    let skipped = 0;
    for (const row of rows) {
      const question = row.question.trim();
      const answer = row.answer.trim();
      if (!question && !answer) {
        skipped += 1;
        continue;
      }
      if (row.type === "cloze" && !hasCloze(question)) {
        skipped += 1;
        continue;
      }
      const category = row.category.trim() || DEFAULT_CATEGORY;
      const key = `${category}\u0000${question.toLowerCase()}`;
      if (existing.has(key)) {
        skipped += 1;
        continue;
      }
      store.add({
        question,
        answer,
        category,
        kind: row.type,
        phonetic: row.phonetic,
        tags: row.tags,
        note: row.note,
      });
      existing.add(key);
      added += 1;
    }
    await store.save();
    refreshTray();
    broadcast("items:changed");
    return { added, skipped };
  });

  // 选择 CSV/TSV，读取文本；Excel 中文 CSV 常见 GBK，UTF-8 失败时退回 GBK
  ipcMain.handle("csv:pick", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      title: "选择 CSV 或 TSV 文件",
      properties: ["openFile"],
      filters: [{ name: "表格文件", extensions: ["csv", "tsv", "txt"] }],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) {
      return null;
    }
    const data = await readFile(filePath);
    let text = new TextDecoder("utf-8").decode(data);
    if (text.includes("\uFFFD")) {
      try {
        text = new TextDecoder("gbk").decode(data);
      } catch {
        // GBK 解码不可用时保留 UTF-8 结果
      }
    }
    return { fileName: basename(filePath), text };
  });

  // 选择 Anki 牌组，主进程直接解析成导入行，渲染层复用 CSV 的预览与去重
  ipcMain.handle("anki:pick", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      title: "选择 Anki 牌组（.apkg）",
      properties: ["openFile"],
      filters: [{ name: "Anki 牌组", extensions: ["apkg"] }],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) {
      return null;
    }
    const data = await readFile(filePath);
    const parsed = await parseAnkiApkg(new Uint8Array(data));
    return { fileName: basename(filePath), result: parsed };
  });

  ipcMain.handle("csv:save-template", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: "保存导入模板",
      defaultPath: join(app.getPath("documents"), "学！-导入模板.csv"),
      filters: [{ name: "CSV 表格", extensions: ["csv"] }],
    };
    const result = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) {
      return null;
    }
    await writeFile(result.filePath, `\uFEFF${csvTemplate()}`, "utf8");
    return result.filePath;
  });

  // 导出：完整备份是 zip（数据 + 讲义 + 页图 + 标注），CSV 只导条目
  ipcMain.handle("items:export", async (event, format: "backup" | "csv") => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const backup = format === "backup";
    const options = {
      title: backup ? "导出完整备份（含讲义与标注）" : "导出 CSV",
      defaultPath: join(
        app.getPath("documents"),
        backupFileName(new Date(), backup ? "zip" : "csv"),
      ),
      filters: backup
        ? [{ name: "学！备份", extensions: ["zip"] }]
        : [{ name: "CSV 表格", extensions: ["csv"] }],
    };
    const result = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) {
      return null;
    }
    if (backup) {
      if (!existsSync(store.path)) {
        throw new Error("还没有数据可备份");
      }
      const target = result.filePath.toLowerCase().endsWith(".zip")
        ? result.filePath
        : `${result.filePath}.zip`;
      await writeArchive(target, await listArchiveEntries(app.getPath("userData")));
      return target;
    }
    // BOM 让 Excel 正确识别 UTF-8 中文
    await writeFile(result.filePath, `\uFEFF${itemsToCsv(store.list())}`, "utf8");
    return result.filePath;
  });

  // 恢复：zip 是完整备份（数据 + 讲义 + 页图 + 标注）；旧版 JSON 只恢复数据
  ipcMain.handle("items:restore", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      title: "选择备份文件",
      properties: ["openFile"],
      filters: [{ name: "学！备份", extensions: ["zip", "json"] }],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) {
      return null;
    }
    if (filePath.toLowerCase().endsWith(".zip")) {
      return await restoreArchive(filePath);
    }
    const data = parseStoreData(await readFile(filePath, "utf8"));
    // 覆盖前把当前文件另存一份，恢复错了还能找回来
    await copyFile(store.path, `${store.path}.backup-${Date.now()}`).catch(() => undefined);
    store.replaceAll(data);
    await store.save();
    refreshTray();
    broadcast("items:changed");
    return { items: store.list().length };
  });

  // 核心词库没有的词走全量词库；按需载入，不拖慢启动
  ipcMain.handle("words:lookup", async (_event, terms: string[]) => {
    const buffer = await loadFullDictionary();
    const result: Record<string, WordEntry | null> = {};
    if (!buffer) {
      return result;
    }
    for (const term of terms) {
      const key = term.trim().toLowerCase();
      if (key) {
        result[key] = lookupFullDictionary(buffer, key);
      }
    }
    return result;
  });

  // 今日新录入的单词，供练习窗使用
  ipcMain.handle("items:list-today-words", () => store.listTodayWords());

  // 选择讲义（PDF 或 docx）并读成字节交给渲染层解析；主进程不依赖浏览器 API
  ipcMain.handle("sources:pick", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      title: "选择讲义",
      properties: ["openFile"],
      filters: [
        { name: "讲义（PDF / Word / Markdown / MinerU 包）", extensions: ["pdf", "docx", "md", "zip"] },
      ],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) {
      return null;
    }
    const data = await readFile(filePath);
    return { fileName: basename(filePath), data: new Uint8Array(data) };
  });

  // 保存新讲义：原文件拷贝到 userData，标题结构同时落盘
  ipcMain.handle(
    "sources:create",
    async (
      _event,
      payload: {
        fileName: string;
        data: Uint8Array;
        pageCount: number;
        headings: HeadingDraft[];
        kind?: "pdf" | "docx" | "md";
      },
    ) => {
      const id = randomUUID();
      const kind: Source["kind"] =
        payload.kind === "docx" || payload.kind === "md" ? payload.kind : "pdf";
      const relative = join("sources", `${id}.${kind}`);
      const absolute = join(app.getPath("userData"), relative);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, Buffer.from(payload.data));
      const source: Source = {
        id,
        fileName: payload.fileName,
        filePath: relative,
        pageCount: payload.pageCount,
        importedAt: new Date().toISOString(),
        kind,
      };
      store.addSource(source);
      const headings = toHeadings(id, payload.headings);
      store.replaceHeadings(id, headings);
      await store.save();
      return { source, headings };
    },
  );

  ipcMain.handle("sources:list", () => store.listSources());

  ipcMain.handle("sources:headings", (_event, sourceId: string) => store.listHeadings(sourceId));

  // 重新读取已保存的 PDF，用于重新提取行、渲染页图
  ipcMain.handle("sources:read", async (_event, sourceId: string) => {
    const source = store.getSource(sourceId);
    if (!source) {
      throw new Error("讲义不存在");
    }
    const data = await readFile(join(app.getPath("userData"), source.filePath));
    return new Uint8Array(data);
  });

  ipcMain.handle(
    "sources:update-headings",
    async (_event, payload: { sourceId: string; headings: HeadingDraft[] }) => {
      if (!store.getSource(payload.sourceId)) {
        throw new Error("讲义不存在");
      }
      const headings = toHeadings(payload.sourceId, payload.headings);
      store.replaceHeadings(payload.sourceId, headings);
      await store.save();
      return headings;
    },
  );

  ipcMain.handle("sources:delete", async (_event, sourceId: string) => {
    const source = store.getSource(sourceId);
    if (!source) {
      return;
    }
    try {
      await unlink(join(app.getPath("userData"), source.filePath));
    } catch {
      // 文件已经被手动删掉时忽略
    }
    // 标注只属于这份讲义，一起清掉
    await rm(join(annotationsDir(), sourceId), { recursive: true, force: true }).catch(
      () => undefined,
    );
    store.removeSource(sourceId);
    await store.save();
  });

  // 从勾选的标题生成复习条目；页图一起写入 media 目录
  ipcMain.handle(
    "units:create",
    async (
      _event,
      payload: {
        sourceId: string;
        headingIds: string[];
        learnedOn?: string;
        images?: Record<string, string>;
      },
    ) => {
      const source = store.getSource(payload.sourceId);
      if (!source) {
        throw new Error("讲义不存在");
      }
      const fallbackCategory = source.fileName.replace(/\.(pdf|docx|md)$/i, "");
      const created: Item[] = [];

      for (const headingId of payload.headingIds) {
        const heading = store.getHeading(headingId);
        if (!heading || heading.sourceId !== payload.sourceId) {
          continue;
        }
        // 章节点这类只有标题没有正文的，跳过不建条目，否则复习时会出现空卡片
        if (!heading.content.trim()) {
          continue;
        }
        const item = store.add({
          question: heading.title,
          answer: heading.content,
          category: heading.chapter || fallbackCategory,
          learnedOn: payload.learnedOn,
          sourceId: heading.sourceId,
          headingId: heading.id,
          // docx 没有页码；Markdown 只有从 middle_json 取到页码时才有
          page: source.kind === "docx" || heading.page <= 0 ? undefined : heading.page,
        });
        const dataUrl = payload.images?.[heading.id];
        if (dataUrl) {
          item.pageImage = await savePageImage(heading.id, dataUrl);
        }
        created.push(item);
      }

      await store.save();
      refreshTray();
      broadcast("items:changed");
      return created;
    },
  );

  // 复习窗读取页图，返回 data URL 直接给 img 用
  ipcMain.handle("media:read", async (_event, relative: string) => {
    const root = normalize(mediaDir());
    const absolute = normalize(join(app.getPath("userData"), relative));
    if (!absolute.startsWith(root + sep)) {
      throw new Error("非法的页图路径");
    }
    const data = await readFile(absolute);
    return `data:image/jpeg;base64,${data.toString("base64")}`;
  });

  // 页图标注：按讲义 + 页码读取；文件不存在视为空白页
  ipcMain.handle(
    "annotations:get",
    async (_event, payload: { sourceId: string; page: number }): Promise<AnnotationDoc> => {
      if (!isSourceId(payload?.sourceId) || !isPageNumber(payload?.page)) {
        throw new Error("标注参数不合法");
      }
      try {
        const raw = await readFile(annotationPath(payload.sourceId, payload.page), "utf8");
        return parseAnnotationDoc(JSON.parse(raw), payload.page);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.error("标注读取失败", error);
        }
        return emptyAnnotationDoc(payload.page);
      }
    },
  );

  // 保存一页标注：先写临时文件再改名，避免中途退出留下半个 JSON
  ipcMain.handle(
    "annotations:save",
    async (_event, payload: { sourceId: string; page: number; doc: AnnotationDoc }) => {
      if (!isSourceId(payload?.sourceId) || !isPageNumber(payload?.page)) {
        throw new Error("标注参数不合法");
      }
      const doc = parseAnnotationDoc(payload.doc, payload.page);
      const target = annotationPath(payload.sourceId, payload.page);
      await mkdir(dirname(target), { recursive: true });
      const temporary = `${target}.tmp`;
      await writeFile(temporary, JSON.stringify(doc), "utf8");
      await rename(temporary, target);
    },
  );

  ipcMain.on("window:hide", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.hide();
  });

  // 更新浮窗里的「打开下载页」
  ipcMain.on("update:open-page", () => openReleasesPage());

  // 单词模式内容更高，由渲染层请求调整自身高度
  ipcMain.on("window:resize", (event, height: number) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !Number.isFinite(height)) {
      return;
    }
    const [width] = win.getSize();
    win.setSize(width, Math.max(200, Math.min(720, Math.round(height))), false);
  });

  ipcMain.on("window:open-quick-add", () => showQuickAdd());
  ipcMain.on("window:open-review", () => showReview());
  ipcMain.on("window:open-practice", () => showPractice());
  ipcMain.on("window:open-import", () => showImport());
  ipcMain.on("window:open-manage", () => showManage());
  ipcMain.on("ai:open-settings", () => showSettings());

  // ---- AI 出题 ----
  ipcMain.handle("ai:config-get", () => getAiConfig());
  ipcMain.handle("ai:config-save", (_event, input: AiConfigInput) => saveAiConfig(input));
  ipcMain.handle("ai:test", (_event, input: AiConfigInput) => testAiConnection(input));
  ipcMain.handle("ai:generate", (event, input: AiGenerateInput) =>
    // 分块扫描时把进度推回发起请求的窗口，界面据此显示「3/12 段」
    generateAiQuestions(input, (done, total) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send("ai:progress", { done, total });
      }
    }),
  );
  ipcMain.on("ai:cancel", () => cancelAi());

  // 打开数据目录，方便手动整体备份 PDF 与页图
  ipcMain.on("app:open-data-dir", () => {
    void shell.openPath(app.getPath("userData"));
  });
}

// 单实例：重复启动时直接把录入窗叫出来
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showQuickAdd());

  void app.whenReady().then(async () => {
    // 1.0 改名「学！」：旧版数据在 %APPDATA%\艾宾浩斯，首次启动先整体搬过来
    await migrateUserData(join(app.getPath("appData"), "艾宾浩斯"), app.getPath("userData"));
    // 数据文件放在系统用户目录，卸载程序不会误删
    store = await ItemStore.open(join(app.getPath("userData"), "data.json"));
    await backupDailyData();
    registerIpc();
    createTray();
    startAutoUpdate();
    void checkPendingUpdate();

    // 快捷键被别的软件占用时注册会失败，此时仍可通过托盘操作
    globalShortcut.register("Control+Alt+N", showQuickAdd);
    globalShortcut.register("Control+Alt+R", showReview);
    globalShortcut.register("Control+Alt+I", showImport);
    globalShortcut.register("Control+Alt+M", showManage);

    // 每次启动直接展示今天该复习的内容，没到期项时显示空状态
    showReview();
  });

  // 托盘常驻应用：关掉所有窗口也不退出
  app.on("window-all-closed", () => undefined);

  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
  });
}
