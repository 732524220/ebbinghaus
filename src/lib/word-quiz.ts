// 项目：艾宾浩斯 —— 单词出题器
// 纯函数：给定单词、词库与随机源，产出固定的四选一题目，方便单测。
// 两种题型：英译中（给英文选中文）、中译英（给中文选英文）。

import type { WordEntry } from "./types.ts";

/** 题型 */
export type QuizKind = "en-to-zh" | "zh-to-en";

/** 一道四选一题目 */
export interface QuizQuestion {
  kind: QuizKind;
  /** 题干：英译中给英文单词，中译英给中文释义 */
  prompt: string;
  /** 正确选项的文字（不是下标，界面直接比对文字） */
  answerText: string;
  /** 打乱后的四个选项 */
  options: string[];
}

/** 可注入的随机源，返回 [0, 1) */
export type RandomSource = () => number;

/** 字符串哈希，用作随机种子 */
function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * 用字符串种子生成确定性随机源。
 * 同一张卡片每次打开选项顺序一致，避免界面重渲染时选项乱跳。
 */
export function seededRandom(seed: string): RandomSource {
  let state = hashSeed(seed) || 1;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates 洗牌，返回新数组，不修改原数组 */
function shuffle<T>(list: T[], random: RandomSource): T[] {
  const result = [...list];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1));
    [result[index], result[target]] = [result[target], result[index]];
  }
  return result;
}

/** 拼音释义里的汉字集合 */
function hanChars(text: string): Set<string> {
  return new Set(text.match(/[\u4e00-\u9fa5]/g) ?? []);
}

/**
 * 判断两个中文释义是否过于相似。
 * 共享汉字达到 2 个、且占较短释义的一半以上时，视为同一个词的不同说法，不能拿来当干扰项。
 */
export function meaningsTooSimilar(left: string, right: string): boolean {
  if (left.trim() === right.trim()) {
    return true;
  }
  const leftChars = hanChars(left);
  const rightChars = hanChars(right);
  if (leftChars.size === 0 || rightChars.size === 0) {
    return false;
  }
  let shared = 0;
  for (const char of rightChars) {
    if (leftChars.has(char)) {
      shared += 1;
    }
  }
  return shared >= 2 && shared / Math.min(leftChars.size, rightChars.size) >= 0.5;
}

/** 词频未知时按这个值处理，避免除以 0 或排在最前 */
const UNKNOWN_FREQ = 20000;

function effectiveFreq(entry: WordEntry): number {
  return entry.freq > 0 ? entry.freq : UNKNOWN_FREQ;
}

/** 从候选池里挑出干扰项，尽量同词性、词频接近、释义不撞车 */
function pickDistractors(
  entry: WordEntry,
  pool: WordEntry[],
  kind: QuizKind,
  count: number,
  random: RandomSource,
): string[] {
  const used = new Set<string>();
  used.add(kind === "en-to-zh" ? entry.translation : entry.word.toLowerCase());

  const isUsable = (candidate: WordEntry): boolean => {
    if (candidate.word.toLowerCase() === entry.word.toLowerCase()) {
      return false;
    }
    if (kind === "en-to-zh") {
      if (!candidate.translation) {
        return false;
      }
      if (meaningsTooSimilar(candidate.translation, entry.translation)) {
        return false;
      }
      return !used.has(candidate.translation);
    }
    if (!candidate.word) {
      return false;
    }
    // 中译英时，近义词在中文提示下也可能算对，必须排除
    if (
      candidate.translation &&
      entry.translation &&
      meaningsTooSimilar(candidate.translation, entry.translation)
    ) {
      return false;
    }
    return !used.has(candidate.word.toLowerCase());
  };

  const samePos = entry.pos
    ? pool.filter((candidate) => candidate.pos === entry.pos && isUsable(candidate))
    : [];
  // 先在同词性里按词频接近程度取前 24 个，再随机抽，兼顾难度和变化
  const close = [...samePos]
    .sort(
      (left, right) =>
        Math.abs(effectiveFreq(left) - effectiveFreq(entry)) -
        Math.abs(effectiveFreq(right) - effectiveFreq(entry)),
    )
    .slice(0, 24);

  const result: string[] = [];
  const take = (candidates: WordEntry[]): void => {
    for (const candidate of shuffle(candidates, random)) {
      if (result.length >= count) {
        return;
      }
      if (!isUsable(candidate)) {
        continue;
      }
      const text = kind === "en-to-zh" ? candidate.translation : candidate.word;
      const key = kind === "en-to-zh" ? text : text.toLowerCase();
      if (used.has(key)) {
        continue;
      }
      used.add(key);
      result.push(text);
    }
  };

  take(close);
  if (result.length < count) {
    // 同词性不够时退回全词库，保证选择题始终有四个选项（词库很小时除外）
    take(pool);
  }
  return result.slice(0, count);
}

/**
 * 生成一道四选一题目。
 * entry 是被考的单词；pool 是完整词库；optionCount 默认 4。
 */
export function buildWordQuiz(input: {
  entry: WordEntry;
  kind: QuizKind;
  pool: WordEntry[];
  optionCount?: number;
  random?: RandomSource;
}): QuizQuestion {
  const { entry, kind, pool } = input;
  const optionCount = input.optionCount ?? 4;
  const random = input.random ?? Math.random;

  const answerText = kind === "en-to-zh" ? entry.translation : entry.word;
  if (!answerText) {
    throw new Error("单词缺少释义，无法出题");
  }

  const distractors = pickDistractors(entry, pool, kind, optionCount - 1, random);
  const options = shuffle([answerText, ...distractors], random);

  return {
    kind,
    prompt: kind === "en-to-zh" ? entry.word : entry.translation,
    answerText,
    options,
  };
}

/** 统一默写答案：忽略大小写、首尾空白和多余空格 */
export function normalizeSpelling(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** 默写是否与标准答案或词库里的英美变体一致（忽略大小写与首尾空格） */
export function isDictationCorrect(
  expected: string,
  input: string,
  variant?: string,
): boolean {
  const value = normalizeSpelling(input);
  if (value === normalizeSpelling(expected)) {
    return true;
  }
  // 只认词库明确互链的变体，不做 -or/-our 之类的规则猜测
  return variant ? value === normalizeSpelling(variant) : false;
}
