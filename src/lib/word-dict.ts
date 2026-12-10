// 项目：艾宾浩斯 —— 离线词库访问层
// 词库由 scripts/build-dict.mjs 从 ECDICT（MIT）裁剪生成，随应用打包，不联网。
// 用 ?raw 读入再解析，避免 TypeScript 为八千条词生成巨大的字面量类型。
import rawText from "./word-dict.json?raw";
import type { Item, WordEntry } from "./types.ts";

/** 完整词库，按字母顺序 */
export const WORDS: WordEntry[] = JSON.parse(rawText) as WordEntry[];

/** 单词到词条的索引，查询是 O(1) */
const byWord = new Map<string, WordEntry>();
for (const entry of WORDS) {
  byWord.set(entry.word, entry);
}

/** 查词；忽略大小写与首尾空格 */
export function lookupWord(term: string): WordEntry | undefined {
  return byWord.get(term.trim().toLowerCase());
}

/**
 * 把一条单词复习条目还原成出题用的词库结构。
 * 用户手动改过释义时以条目里的释义为准，词性与词频仍从词库补。
 */
export function entryForItem(item: Item): WordEntry {
  const found = lookupWord(item.question);
  const meaning = item.answer.trim();
  return {
    word: item.question.trim().toLowerCase(),
    phonetic: item.phonetic ?? found?.phonetic ?? "",
    translation: meaning || found?.translation || "",
    pos: found?.pos ?? "",
    freq: found?.freq ?? 0,
    variant: found?.variant,
  };
}
