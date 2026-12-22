// 预加载脚本：只暴露必要的方法，渲染层拿不到 Node 能力
import { contextBridge, ipcRenderer } from "electron";
import type { Grade, Heading, HeadingDraft, Item, Source, UndoKind, WordEntry } from "../lib/types.ts";
import type { ImportResult, ImportRow } from "../lib/csv.ts";
import type { AnnotationDoc } from "../lib/annotations.ts";
import type { UpdateState } from "../lib/update.ts";
import type {
  AiConfigInput,
  AiConfigView,
  AiGenerateInput,
  AiQuestion,
  AiTestResult,
} from "../lib/ai.ts";

const api = {
  /** 新增条目，支持内容、答案、补录日期、分类、标签与笔记 */
  addItem: (input: {
    question: string;
    answer?: string;
    learnedOn?: string;
    category?: string;
    kind?: "text" | "word" | "cloze";
    phonetic?: string;
    tags?: string[];
    note?: string;
  }): Promise<Item> => ipcRenderer.invoke("items:add", input),

  /** 创建分类；分类重复时不会新增，返回全部分类 */
  createCategory: (name: string): Promise<string[]> =>
    ipcRenderer.invoke("categories:create", name),

  /** 全部分类，供管理窗筛选 */
  listCategories: (): Promise<string[]> => ipcRenderer.invoke("categories:list"),

  /** 全部条目，管理窗用 */
  listItems: (): Promise<Item[]> => ipcRenderer.invoke("items:list-all"),

  /** 编辑条目的内容、答案或分类 */
  updateItem: (
    id: string,
    patch: {
      question?: string;
      answer?: string;
      category?: string;
      phonetic?: string;
      tags?: string[];
      note?: string;
      suspended?: boolean;
    },
  ): Promise<Item> => ipcRenderer.invoke("items:update", { id, ...patch }),

  /** 手动把到期日推到 N 天后 */
  postponeItem: (id: string, days: number): Promise<Item> =>
    ipcRenderer.invoke("items:postpone", { id, days }),

  /** 删除条目 */
  deleteItem: (id: string): Promise<void> => ipcRenderer.invoke("items:delete", id),

  /** 导出备份，返回保存路径；取消时返回 null */
  exportItems: (format: "backup" | "csv"): Promise<string | null> =>
    ipcRenderer.invoke("items:export", format),

  /** 从 zip 完整备份或旧版 JSON 恢复，返回恢复后的条目数；取消时返回 null */
  restoreBackup: (): Promise<{ items: number } | null> => ipcRenderer.invoke("items:restore"),

  /** 选择 CSV/TSV 文件，返回文件名与文本；取消时返回 null */
  pickCsv: (): Promise<{ fileName: string; text: string } | null> =>
    ipcRenderer.invoke("csv:pick"),

  /** 选择 .apkg，主进程解析后直接把导入行交回来 */
  pickAnki: (): Promise<{ fileName: string; result: ImportResult } | null> =>
    ipcRenderer.invoke("anki:pick"),

  /** 保存导入模板，返回保存路径；取消时返回 null */
  saveCsvTemplate: (): Promise<string | null> => ipcRenderer.invoke("csv:save-template"),

  /** 批量导入，按分类与问题去重 */
  importItems: (rows: ImportRow[]): Promise<{ added: number; skipped: number }> =>
    ipcRenderer.invoke("items:import", rows),

  /** 取今天到期（含逾期）的条目 */
  listDue: (): Promise<Item[]> => ipcRenderer.invoke("items:list-due"),

  /** 提交一次复习评价 */
  reviewItem: (id: string, grade: Grade): Promise<Item> =>
    ipcRenderer.invoke("items:review", { id, grade }),

  /** 撤销最近一次复习操作（评价 / 明天再来 / 暂停）；没有可撤销的操作时返回 null */
  undoLast: (): Promise<{ kind: UndoKind; item: Item } | null> =>
    ipcRenderer.invoke("items:undo"),

  /** 今日待复习数量 */
  dueCount: (): Promise<number> => ipcRenderer.invoke("items:count"),

  /** 未来 7 天每天的到期数量 */
  upcomingDue: (): Promise<Array<{ date: string; weekday: number; count: number }>> =>
    ipcRenderer.invoke("items:upcoming"),

  /** 今天新录入的单词，供当日练习 */
  listTodayWords: (): Promise<Item[]> => ipcRenderer.invoke("items:list-today-words"),

  /** 全量词库查询；核心词库没有的词走这里，返回单词到词条的映射 */
  lookupWords: (terms: string[]): Promise<Record<string, WordEntry | null>> =>
    ipcRenderer.invoke("words:lookup", terms),

  // ---- 讲义 ----

  /** 选择讲义（PDF / docx），返回文件名和字节；取消时返回 null */
  pickSource: (): Promise<{ fileName: string; data: Uint8Array } | null> =>
    ipcRenderer.invoke("sources:pick"),

  /** 保存新讲义 */
  createSource: (input: {
    fileName: string;
    data: Uint8Array;
    pageCount: number;
    headings: HeadingDraft[];
    kind?: "pdf" | "docx" | "md";
  }): Promise<{ source: Source; headings: Heading[] }> =>
    ipcRenderer.invoke("sources:create", input),

  /** 已导入的讲义 */
  listSources: (): Promise<Source[]> => ipcRenderer.invoke("sources:list"),

  /** 某份讲义保存的标题 */
  listHeadings: (sourceId: string): Promise<Heading[]> =>
    ipcRenderer.invoke("sources:headings", sourceId),

  /** 读取已保存的 PDF 字节，用于重新提取与渲染 */
  readSource: (sourceId: string): Promise<Uint8Array> =>
    ipcRenderer.invoke("sources:read", sourceId),

  /** 用人工修正后的标题覆盖保存 */
  updateHeadings: (sourceId: string, headings: HeadingDraft[]): Promise<Heading[]> =>
    ipcRenderer.invoke("sources:update-headings", { sourceId, headings }),

  /** 删除讲义（已生成的复习条目保留） */
  deleteSource: (sourceId: string): Promise<void> =>
    ipcRenderer.invoke("sources:delete", sourceId),

  /** 勾选标题生成复习条目；images 是 headingId -> JPEG data URL */
  createUnits: (input: {
    sourceId: string;
    headingIds: string[];
    learnedOn?: string;
    images?: Record<string, string>;
  }): Promise<Item[]> => ipcRenderer.invoke("units:create", input),

  /** 读取页图，返回 data URL */
  readMedia: (relative: string): Promise<string> => ipcRenderer.invoke("media:read", relative),

  // ---- 页图标注 ----

  /** 读取某份讲义某一页的标注；没有时返回空标注 */
  getAnnotations: (sourceId: string, page: number): Promise<AnnotationDoc> =>
    ipcRenderer.invoke("annotations:get", { sourceId, page }),

  /** 保存某份讲义某一页的标注 */
  saveAnnotations: (sourceId: string, page: number, doc: AnnotationDoc): Promise<void> =>
    ipcRenderer.invoke("annotations:save", { sourceId, page, doc }),

  /** 订阅更新下载进度与失败状态，返回取消订阅函数 */
  onUpdateState: (callback: (state: UpdateState) => void): (() => void) => {
    const handler = (_event: unknown, state: UpdateState): void => callback(state);
    ipcRenderer.on("update:state", handler);
    return () => ipcRenderer.removeListener("update:state", handler);
  },

  /** 打开 GitHub Releases 下载页 */
  openUpdatePage: (): void => ipcRenderer.send("update:open-page"),

  // ---- AI 出题 ----

  /** 读取当前 AI 配置；只返回是否已保存密钥，不返回密钥本身 */
  getAiConfig: (): Promise<AiConfigView> => ipcRenderer.invoke("ai:config-get"),

  /** 保存 AI 配置；apiKey 留空表示沿用旧密钥 */
  saveAiConfig: (input: AiConfigInput): Promise<AiConfigView> =>
    ipcRenderer.invoke("ai:config-save", input),

  /** 用当前表单测试连接，不写配置 */
  testAiConnection: (input: AiConfigInput): Promise<AiTestResult> =>
    ipcRenderer.invoke("ai:test", input),

  /** 生成题目；headings 批量或 item 单题 */
  generateAiQuestions: (input: AiGenerateInput): Promise<AiQuestion[]> =>
    ipcRenderer.invoke("ai:generate", input),

  /** 取消正在进行的生成 */
  cancelAi: (): void => ipcRenderer.send("ai:cancel"),

  /** 分块扫描进度 */
  onAiProgress: (callback: (progress: { done: number; total: number }) => void): (() => void) => {
    const handler = (_event: unknown, progress: { done: number; total: number }): void =>
      callback(progress);
    ipcRenderer.on("ai:progress", handler);
    return () => ipcRenderer.removeListener("ai:progress", handler);
  },

  /** 打开 AI 设置窗口 */
  openSettings: (): void => ipcRenderer.send("ai:open-settings"),

  /** 隐藏当前窗口 */
  hideWindow: (): void => ipcRenderer.send("window:hide"),

  /** 请求把当前窗口高度改为指定值（单词录入需要更高） */
  resizeWindow: (height: number): void => ipcRenderer.send("window:resize", height),

  /** 打开录入窗 / 复习窗 / 讲义窗 */
  openQuickAdd: (): void => ipcRenderer.send("window:open-quick-add"),
  openReview: (): void => ipcRenderer.send("window:open-review"),
  openPractice: (): void => ipcRenderer.send("window:open-practice"),
  openImport: (): void => ipcRenderer.send("window:open-import"),
  openManage: (): void => ipcRenderer.send("window:open-manage"),

  /** 打开数据目录，整体备份 PDF 与页图时用 */
  openDataDir: (): void => ipcRenderer.send("app:open-data-dir"),

  /** 条目变化时刷新界面，返回取消订阅函数 */
  onItemsChanged: (callback: () => void): (() => void) => {
    const handler = (): void => callback();
    ipcRenderer.on("items:changed", handler);
    return () => ipcRenderer.removeListener("items:changed", handler);
  },

  /** 录入窗重新打开时清空输入 */
  onReset: (callback: () => void): (() => void) => {
    const handler = (): void => callback();
    ipcRenderer.on("window:reset", handler);
    return () => ipcRenderer.removeListener("window:reset", handler);
  },
};

contextBridge.exposeInMainWorld("ebbinghaus", api);
