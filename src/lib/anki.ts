// 项目：艾宾浩斯 —— Anki .apkg 导入的纯转换逻辑
// 只取文字内容：字段 1 当问题，其余字段当答案；标签保留，牌组名当分类；不导入图片/音频/排期。

import { hasCloze } from "./cloze.ts";
import { stripHtml, type ImportRow } from "./csv.ts";

/** 从 Anki 库里读出的一条笔记 */
export interface AnkiNote {
  fields: string[];
  tags: string[];
  deck: string;
}

/** Anki 的字段分隔符是 \x1f */
export function splitAnkiFields(flds: string): string[] {
  return flds.split("\x1f");
}

/** 去掉 Anki 的挖空提示 {{c1::答案::提示}}，保留我们认识的 {{c1::答案}} */
export function normalizeAnkiCloze(text: string): string {
  return text.replace(/\{\{c(\d+)::([\s\S]*?)\}\}/g, (_match, index: string, body: string) => {
    // 提示在第一个 :: 之后，本程序不支持提示，直接丢掉
    const answer = body.split("::")[0];
    return `{{c${index}::${answer}}}`;
  });
}

/** 清理字段里的 HTML、声音、图片与填空输入标记 */
export function cleanAnkiText(value: string): string {
  return stripHtml(
    value
      .replace(/<img[^>]*>/gi, "[图片]")
      .replace(/\[sound:[^\]]*\]/gi, " ")
      .replace(/\[\[type:([^\]]*)\]\]/gi, "$1"),
  ).trim();
}

/** 把一条笔记转成导入行；整条都为空时返回 null */
export function noteToImportRow(note: AnkiNote): ImportRow | null {
  const cleaned = note.fields.map(cleanAnkiText);
  const first = cleaned[0] ?? "";
  const normalized = normalizeAnkiCloze(first);
  const cloze = hasCloze(normalized);
  const question = cloze ? normalized : first;
  const answer = cloze
    ? ""
    : cleaned
        .slice(1)
        .filter((value) => value !== "")
        .join("\n\n");
  if (!question && !answer) {
    return null;
  }
  return {
    type: cloze ? "cloze" : "text",
    question,
    answer,
    category: note.deck.trim(),
    tags: note.tags.map((tag) => tag.trim()).filter(Boolean),
  };
}

/** 解析 col.decks 里的 JSON（旧版 Anki 的牌组表） */
export function parseAnkiDecks(json: string): Map<number, string> {
  const decks = new Map<number, string>();
  try {
    const parsed = JSON.parse(json) as Record<string, { name?: unknown }>;
    for (const [key, value] of Object.entries(parsed)) {
      const id = Number(key);
      if (Number.isFinite(id) && typeof value?.name === "string" && value.name) {
        decks.set(id, value.name);
      }
    }
  } catch {
    // 坏数据就当没有牌组，导入到未分类
  }
  return decks;
}
