// 项目：艾宾浩斯 —— 间隔调度算法
// 全部是纯函数：给定输入必然得到确定的输出，不读写文件、不依赖 Electron，方便单测。

import type { Grade, Item, ReviewRecord } from "./types.ts";

/** 没有指定分类时的默认分类名 */
export const DEFAULT_CATEGORY = "未分类";

/** 新条目的初始复习间隔（天）：今天录入，明天到期 */
export const INITIAL_INTERVAL_DAYS = 1;
/** 初始难度系数，沿用 SM-2 的默认值 */
export const INITIAL_EASE = 2.5;
/** 难度系数下限，防止间隔被越压越短 */
export const MIN_EASE = 1.3;
/** 间隔上限（天），避免长期记得后间隔无限翻倍 */
export const MAX_INTERVAL_DAYS = 365;

/** 把时间格式化为本地日期键 YYYY-MM-DD */
export function toDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 今天的日期键（按本地时区） */
export function todayKey(now: Date = new Date()): string {
  return toDateKey(now);
}

/** 在日期键上加减天数，返回新的日期键 */
export function addDaysToKey(key: string, days: number): string {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

/** 新建条目的入参 */
export interface CreateItemInput {
  /** 问题或内容，必填其一 */
  question: string;
  /** 答案，可省略 */
  answer?: string;
  /** 当前时间，测试时注入固定值 */
  now?: Date;
  /** 学习日期（本地 YYYY-MM-DD），用于补录；不传则视为今天 */
  learnedOn?: string;
  /** 所属分类；不传或为空则归入「未分类」 */
  category?: string;
  /** 指定 id，测试用；正式使用时自动生成 */
  id?: string;
  /** 来自讲义时：源文件 id */
  sourceId?: string;
  /** 来自讲义时：标题 id */
  headingId?: string;
  /** 来自讲义时：起始页码 */
  page?: number;
  /** 来自讲义时：页图相对路径 */
  pageImage?: string;
  /** 条目类型：普通知识点（缺省）、单词或挖空 */
  kind?: "text" | "word" | "cloze";
  /** 单词条目的音标 */
  phonetic?: string;
  /** 标签 */
  tags?: string[];
  /** 卡片笔记 */
  note?: string;
}

/** 清理标签：去空、去重、保留顺序 */
export function cleanTags(tags: string[] | undefined): string[] {
  const result: string[] = [];
  for (const raw of tags ?? []) {
    const tag = raw.trim();
    if (tag && !result.includes(tag)) {
      result.push(tag);
    }
  }
  return result;
}

/** 校验补录日期：必须是真实存在的 YYYY-MM-DD，且不晚于今天 */
function resolveLearnedOn(learnedOn: string | undefined, now: Date): string {
  if (!learnedOn) {
    return todayKey(now);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(learnedOn)) {
    throw new Error("学习日期格式不正确");
  }
  const [year, month, day] = learnedOn.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  // 2 月 30 日这类日期会被 Date 自动顺延，用回写比对挡掉
  if (toDateKey(parsed) !== learnedOn) {
    throw new Error("学习日期不存在");
  }
  if (learnedOn > todayKey(now)) {
    throw new Error("学习日期不能晚于今天");
  }
  return learnedOn;
}

/** 创建一个新条目：到期日从学习日期起算，默认明天 */
export function createItem(input: CreateItemInput): Item {
  const question = input.question.trim();
  const answer = (input.answer ?? "").trim();
  // 内容和答案全空时无法复习，直接拒绝
  if (!question && !answer) {
    throw new Error("条目内容不能为空");
  }
  const now = input.now ?? new Date();
  const learnedOn = resolveLearnedOn(input.learnedOn, now);
  const [year, month, day] = learnedOn.split("-").map(Number);
  // 学习时间记为该日 20:00，避免 UTC 换算把日期挪到前后一天
  const learnedAt = new Date(year, month - 1, day, 20, 0);
  const category = (input.category ?? "").trim() || DEFAULT_CATEGORY;

  return {
    id: input.id ?? crypto.randomUUID(),
    question,
    answer,
    category,
    createdAt: learnedAt.toISOString(),
    dueDate: addDaysToKey(learnedOn, INITIAL_INTERVAL_DAYS),
    intervalDays: INITIAL_INTERVAL_DAYS,
    ease: INITIAL_EASE,
    reps: 0,
    lapses: 0,
    history: [],
    kind: input.kind ?? "text",
    phonetic: input.phonetic,
    tags: cleanTags(input.tags),
    note: input.note?.trim() || undefined,
    sourceId: input.sourceId,
    headingId: input.headingId,
    page: input.page,
    pageImage: input.pageImage,
  };
}

/** 把难度系数收敛到两位小数，避免浮点误差写进 JSON */
function roundEase(value: number): number {
  return Number(value.toFixed(2));
}

/**
 * 应用一次复习评价，返回更新后的新条目（不修改原对象）。
 * 记得：第一次成功复习跳到 6 天，之后按 ease 增长；
 * 模糊：间隔只小幅延长，同时降低 ease；
 * 忘了：间隔重置为 1 天，reps 归零并记一次遗忘。
 */
export function applyReview(item: Item, grade: Grade, now: Date = new Date()): Item {
  const today = todayKey(now);
  let intervalDays = item.intervalDays;
  let ease = item.ease;
  let reps = item.reps;
  let lapses = item.lapses;

  if (grade === "remembered") {
    intervalDays = reps === 0 ? 6 : Math.round(intervalDays * ease);
    reps += 1;
  } else if (grade === "fuzzy") {
    intervalDays = Math.max(1, Math.round(intervalDays * 1.2));
    ease = Math.max(MIN_EASE, ease - 0.15);
  } else {
    intervalDays = INITIAL_INTERVAL_DAYS;
    ease = Math.max(MIN_EASE, ease - 0.2);
    reps = 0;
    lapses += 1;
  }

  // 统一压到上限之内
  intervalDays = Math.min(intervalDays, MAX_INTERVAL_DAYS);

  const record: ReviewRecord = {
    at: now.toISOString(),
    grade,
    intervalDays,
  };

  return {
    ...item,
    intervalDays,
    ease: roundEase(ease),
    reps,
    lapses,
    dueDate: addDaysToKey(today, intervalDays),
    history: [...item.history, record],
  };
}

/** 判断条目是否今天到期（含逾期） */
export function isDue(item: Item, now: Date = new Date()): boolean {
  return item.dueDate <= todayKey(now);
}

/** 判断条目是否已逾期（到期日早于今天） */
export function isOverdue(item: Item, now: Date = new Date()): boolean {
  return item.dueDate < todayKey(now);
}

/** 取出今天该复习的条目，先按到期日、再按创建时间排序；暂停的条目跳过 */
export function dueItems(items: Item[], now: Date = new Date()): Item[] {
  const today = todayKey(now);
  return items
    .filter((item) => !item.suspended && item.dueDate <= today)
    .sort((left, right) => {
      if (left.dueDate !== right.dueDate) {
        return left.dueDate < right.dueDate ? -1 : 1;
      }
      return left.createdAt < right.createdAt ? -1 : 1;
    });
}

/** 今日待复习数量，供托盘角标使用 */
export function countDue(items: Item[], now: Date = new Date()): number {
  return dueItems(items, now).length;
}

/** 未来某一天的到期预测 */
export interface UpcomingDay {
  /** 日期键 YYYY-MM-DD */
  date: string;
  /** 星期几，0 = 周日 */
  weekday: number;
  /** 这一天到期的条目数 */
  count: number;
}

/**
 * 未来 N 天（从明天开始，不含今天）每天的到期数量。
 * 逾期条目已经算在今天，不再重复计入未来。
 */
export function upcomingSummary(
  items: Item[],
  days = 7,
  now: Date = new Date(),
): UpcomingDay[] {
  const today = todayKey(now);
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.suspended && item.dueDate > today) {
      counts.set(item.dueDate, (counts.get(item.dueDate) ?? 0) + 1);
    }
  }
  const result: UpcomingDay[] = [];
  for (let offset = 1; offset <= days; offset += 1) {
    const date = addDaysToKey(today, offset);
    const [year, month, day] = date.split("-").map(Number);
    result.push({
      date,
      weekday: new Date(year, month - 1, day).getDay(),
      count: counts.get(date) ?? 0,
    });
  }
  return result;
}
