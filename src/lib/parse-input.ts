// 项目：艾宾浩斯 —— 录入文本解析
// 规则：
//   1. 单独一行以「：」或「:」结尾，视为分类名，后面的条目都归入该分类；
//   2. 单独一行「标签：医学, 解剖」设置后续条目的标签；
//   3. 行内用 Tab 或 || 分隔问题与答案；
//   4. 其余非空行各算一条。

import { cleanTags, DEFAULT_CATEGORY } from "./scheduler.ts";

/** 一条待保存的条目 */
export interface ParsedEntry {
  question: string;
  answer: string;
  category: string;
  tags: string[];
}

/** 解析结果：新建的分类 + 待保存的条目 */
export interface ParsedInput {
  categories: string[];
  entries: ParsedEntry[];
}

// 只匹配「整行就是一个分类名」，行尾冒号前面必须有内容
const CATEGORY_LINE = /^(.+?)[：:]\s*$/;
// 「标签：医学, 解剖」；标签用逗号或顿号分隔
const TAG_LINE = /^标签\s*[：:]\s*(.*)$/;

/** 把多行输入解析成分类与条目 */
export function parseInput(text: string, defaultCategory: string = DEFAULT_CATEGORY): ParsedInput {
  let currentCategory = defaultCategory;
  let currentTags: string[] = [];
  const categories: string[] = [];
  const entries: ParsedEntry[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    const tagLine = TAG_LINE.exec(line);
    if (tagLine) {
      currentTags = cleanTags(tagLine[1].split(/[,，、]/));
      continue;
    }

    const header = CATEGORY_LINE.exec(line);
    if (header) {
      const name = header[1].trim();
      if (name) {
        currentCategory = name;
        if (!categories.includes(name)) {
          categories.push(name);
        }
      }
      continue;
    }

    const [head, tail] = line.split(/\t|\|\|/);
    const question = head.trim();
    const answer = (tail ?? "").trim();
    if (question || answer) {
      entries.push({ question, answer, category: currentCategory, tags: currentTags });
    }
  }

  return { categories, entries };
}
