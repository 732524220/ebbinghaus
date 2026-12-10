// 项目：艾宾浩斯 —— 导出
// CSV 只用于人工查看和 Excel 打开；完整备份用 JSON。

import type { Item } from "./types.ts";

const HEADERS = ["type", "question", "answer", "category", "tags", "phonetic", "note"];

/** 含逗号、引号、换行时用双引号包起来，内部引号翻倍 */
export function escapeCsv(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** 把条目导出成 CSV 文本，不含 BOM；写文件时再加 */
export function itemsToCsv(items: Item[]): string {
  const lines = [HEADERS.join(",")];
  for (const item of items) {
    const type = item.kind === "word" ? "word" : item.kind === "cloze" ? "cloze" : "text";
    lines.push(
      [
        type,
        item.question,
        item.answer,
        item.category,
        (item.tags ?? []).join(","),
        item.phonetic ?? "",
        item.note ?? "",
      ]
        .map(escapeCsv)
        .join(","),
    );
  }
  return lines.join("\r\n");
}

/** 备份文件名：学！-备份-2026-12-08.json */
export function backupFileName(date: Date, extension: "json" | "csv"): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `学！-备份-${year}-${month}-${day}.${extension}`;
}
