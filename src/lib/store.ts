// 项目：艾宾浩斯 —— 本地存储
// 单文件 JSON + 原子写入：先写 .tmp，再 rename 覆盖正式文件，避免写到一半断电导致数据全丢。

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Grade, Heading, Item, Source, StoreData } from "./types.ts";
import { addDaysToKey, applyReview, cleanTags, createItem, DEFAULT_CATEGORY, dueItems, toDateKey, todayKey, type CreateItemInput } from "./scheduler.ts";

/** 全新的空库结构 */
function emptyData(): StoreData {
  return { version: 4, items: [], categories: [], sources: [], headings: [] };
}

/** 把任意来源的数据补齐成当前版本；结构不对时抛错 */
function normalizeData(parsed: StoreData): StoreData {
  if (!parsed || !Array.isArray(parsed.items)) {
    throw new Error("数据结构不正确");
  }
  if (!parsed.items.every((item) => item && typeof item.id === "string")) {
    throw new Error("条目数据不正确");
  }
  return {
    version: 4,
    // 旧版本数据没有 category 字段，读取时统一补成「未分类」
    items: parsed.items.map((item) => ({
      ...item,
      category:
        typeof item.category === "string" && item.category.trim()
          ? item.category
          : DEFAULT_CATEGORY,
      // 旧条目没有类型，按普通知识点处理
      kind: item.kind === "word" ? "word" : item.kind === "cloze" ? "cloze" : "text",
      tags: Array.isArray(item.tags)
        ? cleanTags(item.tags.filter((tag) => typeof tag === "string"))
        : [],
      note: typeof item.note === "string" && item.note.trim() ? item.note : undefined,
    })),
    categories: Array.isArray(parsed.categories)
      ? parsed.categories.filter((name) => typeof name === "string" && name.trim())
      : [],
    // 旧版本没有讲义字段，缺失时补空数组即可
    sources: Array.isArray(parsed.sources)
      ? parsed.sources.filter((source) => source && typeof source.id === "string")
      : [],
    headings: Array.isArray(parsed.headings)
      ? parsed.headings
          .filter((heading) => heading && typeof heading.id === "string")
          .map((heading) => ({
            ...heading,
            inline: typeof heading.inline === "string" ? heading.inline : "",
          }))
      : [],
  };
}

/** 解析备份文件内容；损坏或结构不对时抛错 */
export function parseStoreData(raw: string): StoreData {
  return normalizeData(JSON.parse(raw) as StoreData);
}

/** 条目仓库：内存中持有一份数据，显式调用 save() 才落盘 */
export class ItemStore {
  private readonly filePath: string;
  private data: StoreData;
  // 把多次保存排成串行队列，避免并发写入互相覆盖
  private saveChain: Promise<void> = Promise.resolve();

  private constructor(filePath: string, data: StoreData) {
    this.filePath = filePath;
    this.data = data;
  }

  /**
   * 打开数据文件；文件不存在时创建空库。
   * 文件损坏时先备份成 .corrupt-时间戳，再以空库启动，绝不静默覆盖用户数据。
   */
  static async open(filePath: string): Promise<ItemStore> {
    await mkdir(dirname(filePath), { recursive: true });

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      // 首次启动没有文件，属于正常情况
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return new ItemStore(filePath, emptyData());
      }
      throw error;
    }

    try {
      const parsed = parseStoreData(raw);
      return new ItemStore(filePath, parsed);
    } catch {
      const backupPath = `${filePath}.corrupt-${Date.now()}`;
      await rename(filePath, backupPath);
      return new ItemStore(filePath, emptyData());
    }
  }

  /** 当前数据文件路径，测试和日志用 */
  get path(): string {
    return this.filePath;
  }

  /** 全部条目 */
  list(): Item[] {
    return this.data.items;
  }

  /** 按 id 取条目 */
  get(id: string): Item | undefined {
    return this.data.items.find((item) => item.id === id);
  }

  /** 修改条目的内容、答案或分类；复习历史和排期保持不变 */
  update(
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
  ): Item {
    const index = this.data.items.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new Error(`条目不存在：${id}`);
    }
    const current = this.data.items[index];
    const question = (patch.question ?? current.question).trim();
    const answer = (patch.answer ?? current.answer).trim();
    if (!question && !answer) {
      throw new Error("条目内容不能为空");
    }
    const category = (patch.category ?? current.category).trim() || DEFAULT_CATEGORY;
    const updated: Item = { ...current, question, answer, category };
    if (patch.phonetic !== undefined) {
      updated.phonetic = patch.phonetic.trim();
    }
    if (patch.tags !== undefined) {
      updated.tags = cleanTags(patch.tags);
    }
    if (patch.note !== undefined) {
      updated.note = patch.note.trim() || undefined;
    }
    if (patch.suspended !== undefined) {
      updated.suspended = patch.suspended;
    }
    this.data.items[index] = updated;
    this.ensureCategory(category);
    return updated;
  }

  /** 手动把到期日推到 N 天后；不改间隔和历史 */
  postpone(id: string, days: number, now: Date = new Date()): Item {
    const index = this.data.items.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new Error(`条目不存在：${id}`);
    }
    const dueDate = addDaysToKey(todayKey(now), Math.max(1, Math.floor(days)));
    const updated: Item = { ...this.data.items[index], dueDate };
    this.data.items[index] = updated;
    return updated;
  }

  /** 用一份快照整体覆盖条目；撤销上一步用，找不到时报错 */
  restore(item: Item): Item {
    const index = this.data.items.findIndex((current) => current.id === item.id);
    if (index === -1) {
      throw new Error(`条目不存在：${item.id}`);
    }
    this.data.items[index] = item;
    this.ensureCategory(item.category);
    return item;
  }

  /** 删除条目；不存在时报错 */
  delete(id: string): void {
    const index = this.data.items.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new Error(`条目不存在：${id}`);
    }
    this.data.items.splice(index, 1);
  }

  /** 导出用的完整快照 */
  snapshot(): StoreData {
    return this.data;
  }

  /** 用备份覆盖当前全部数据；调用方负责先备份原文件 */
  replaceAll(data: StoreData): void {
    this.data = normalizeData(data);
  }

  /** 新建并加入一条，返回新条目；记得随后调用 save() */
  add(input: CreateItemInput): Item {
    const item = createItem(input);
    this.data.items.push(item);
    // 条目带着新分类进来时，自动把它登记到分类表
    this.ensureCategory(item.category);
    return item;
  }

  /** 创建一个分类（可以没有条目）；已存在则忽略，返回全部分类 */
  createCategory(name: string): string[] {
    this.ensureCategory(name.trim());
    return this.data.categories;
  }

  /** 全部分类，不含隐式的「未分类」 */
  listCategories(): string[] {
    return this.data.categories;
  }

  private ensureCategory(name: string): void {
    if (name && name !== DEFAULT_CATEGORY && !this.data.categories.includes(name)) {
      this.data.categories.push(name);
    }
  }

  /** 全部讲义 */
  listSources(): Source[] {
    return this.data.sources;
  }

  /** 取一份讲义 */
  getSource(id: string): Source | undefined {
    return this.data.sources.find((source) => source.id === id);
  }

  /** 登记一份新讲义 */
  addSource(source: Source): void {
    this.data.sources.push(source);
  }

  /** 删除讲义及其标题；已经生成的复习条目保留，不影响复习 */
  removeSource(id: string): void {
    this.data.sources = this.data.sources.filter((source) => source.id !== id);
    this.data.headings = this.data.headings.filter((heading) => heading.sourceId !== id);
  }

  /** 某份讲义的全部标题，按解析顺序排列 */
  listHeadings(sourceId: string): Heading[] {
    return this.data.headings
      .filter((heading) => heading.sourceId === sourceId)
      .sort((left, right) => left.lineIndex - right.lineIndex);
  }

  /** 用人工修正后的标题整体替换一份讲义的识别结果 */
  replaceHeadings(sourceId: string, headings: Heading[]): void {
    this.data.headings = this.data.headings
      .filter((heading) => heading.sourceId !== sourceId)
      .concat(headings);
  }

  /** 按标题 id 取标题 */
  getHeading(id: string): Heading | undefined {
    return this.data.headings.find((heading) => heading.id === id);
  }

  /** 应用一次复习评价，返回更新后的条目；找不到 id 时报错 */
  review(id: string, grade: Grade, now: Date = new Date()): Item {
    const index = this.data.items.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new Error(`条目不存在：${id}`);
    }
    const updated = applyReview(this.data.items[index], grade, now);
    this.data.items[index] = updated;
    return updated;
  }

  /** 今天该复习的条目 */
  due(now: Date = new Date()): Item[] {
    return dueItems(this.data.items, now);
  }

  /** 今日待复习数量 */
  countDue(now: Date = new Date()): number {
    return this.due(now).length;
  }

  /** 今天新录入的单词，用于当天练习；按创建时间排序 */
  listTodayWords(now: Date = new Date()): Item[] {
    const today = todayKey(now);
    return this.data.items
      .filter((item) => item.kind === "word" && toDateKey(new Date(item.createdAt)) === today)
      .sort((left, right) => (left.createdAt < right.createdAt ? -1 : 1));
  }

  /** 原子写入：tmp 文件写完后 rename 覆盖，任何时刻磁盘上都有完整文件 */
  save(): Promise<void> {
    this.saveChain = this.saveChain.then(() => this.writeAtomic());
    return this.saveChain;
  }

  private async writeAtomic(): Promise<void> {
    const tmpPath = `${this.filePath}.tmp`;
    const json = JSON.stringify(this.data, null, 2);
    await writeFile(tmpPath, json, "utf8");
    await rename(tmpPath, this.filePath);
  }
}
