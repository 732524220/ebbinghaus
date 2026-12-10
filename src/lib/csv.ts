// 项目：艾宾浩斯 —— CSV 导入
// 支持逗号或 Tab 分隔，能吃 Anki 导出的纯文本；表头允许中英文别名。

import { hasCloze } from "./cloze.ts";

export interface ImportRow {
  type: "text" | "word" | "cloze";
  question: string;
  answer: string;
  category: string;
  tags: string[];
  phonetic?: string;
  note?: string;
}

export interface ImportError {
  /** 从 1 开始的行号，表头是第 1 行 */
  line: number;
  message: string;
}

export interface ImportResult {
  rows: ImportRow[];
  errors: ImportError[];
  /** 数据行总数，不含表头 */
  total: number;
}

/** 表头别名，统一转小写后匹配 */
const HEADER_ALIASES: Record<string, string[]> = {
  type: ["type", "kind", "类型"],
  question: ["question", "front", "正面", "问题", "单词"],
  answer: ["answer", "back", "背面", "答案", "释义"],
  category: ["category", "deck", "分类"],
  tags: ["tags", "tag", "标签"],
  phonetic: ["phonetic", "音标"],
  note: ["note", "notes", "笔记"],
};

/** 判断第一行更像逗号还是 Tab 分隔 */
export function detectDelimiter(text: string): string {
  const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  return tabs > commas ? "\t" : ",";
}

/** 解析 CSV/TSV，支持引号包裹、字段内换行和双引号转义 */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const input = text.replace(/^\uFEFF/, "");
  const delim = delimiter ?? detectDelimiter(input);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delim) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") {
        index += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

/** 去掉 Anki 字段里的 HTML，保留换行 */
export function stripHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<(p|div|li|tr|h\d)[^>]*>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 标签用逗号、顿号分隔，去空去重 */
export function splitTags(value: string): string[] {
  const tags: string[] = [];
  for (const raw of value.split(/[,，、]/)) {
    const tag = raw.trim();
    if (tag && !tags.includes(tag)) {
      tags.push(tag);
    }
  }
  return tags;
}

function normalizeType(value: string, question: string): ImportRow["type"] {
  const type = value.trim().toLowerCase();
  if (type === "word" || type === "单词") {
    return "word";
  }
  if (type === "cloze" || type === "填空" || type === "挖空") {
    return "cloze";
  }
  // 没写类型但带挖空标记时，按挖空处理
  return hasCloze(question) ? "cloze" : "text";
}

/** 找表头列号；没有返回 -1 */
function findColumn(headers: string[], field: string): number {
  const aliases = HEADER_ALIASES[field];
  return headers.findIndex((header) => aliases.includes(header));
}

/** 解析导入文本；表头缺失或挖空格式不对会记到 errors 里 */
export function parseImportCsv(text: string): ImportResult {
  const table = parseCsv(text);
  if (table.length === 0) {
    return { rows: [], errors: [{ line: 0, message: "文件是空的" }], total: 0 };
  }

  const headers = table[0].map((header) => header.trim().toLowerCase());
  const columns = {
    type: findColumn(headers, "type"),
    question: findColumn(headers, "question"),
    answer: findColumn(headers, "answer"),
    category: findColumn(headers, "category"),
    tags: findColumn(headers, "tags"),
    phonetic: findColumn(headers, "phonetic"),
    note: findColumn(headers, "note"),
  };

  if (columns.question === -1) {
    return {
      rows: [],
      errors: [{ line: 1, message: "缺少表头 question（或 front / 正面 / 问题）" }],
      total: 0,
    };
  }

  const rows: ImportRow[] = [];
  const errors: ImportError[] = [];
  const dataRows = table.slice(1);

  dataRows.forEach((cells, index) => {
    const line = index + 2;
    const pick = (column: number): string =>
      column >= 0 ? stripHtml(cells[column] ?? "") : "";
    const question = pick(columns.question);
    const answer = pick(columns.answer);
    if (!question && !answer) {
      return;
    }
    const type = normalizeType(pick(columns.type), question);
    if (type === "cloze" && !hasCloze(question)) {
      errors.push({ line, message: "类型是 cloze，但问题里没有 {{c1::…}} 标记" });
      return;
    }
    rows.push({
      type,
      question,
      answer,
      category: pick(columns.category),
      tags: splitTags(pick(columns.tags)),
      phonetic: pick(columns.phonetic) || undefined,
      note: pick(columns.note) || undefined,
    });
  });

  return { rows, errors, total: dataRows.length };
}

function escapeField(value: string): string {
  if (/[",\r\n\t]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** 导入模板，列名和导出保持一致 */
export function csvTemplate(): string {
  const lines = [
    ["type", "question", "answer", "category", "tags", "phonetic", "note"],
    [
      "text",
      "什么是闭包？",
      "函数和词法作用域的组合",
      "编程",
      "JavaScript,前端",
      "",
      "面试常问：闭包会导致变量常驻内存",
    ],
    [
      "cloze",
      "细胞是生命活动的{{c1::基本单位}}",
      "",
      "生物",
      "医学/细胞",
      "",
      "",
    ],
    [
      "word",
      "abandon",
      "vt. 放弃；遗弃",
      "英语单词",
      "四级",
      "/əˈbændən/",
      "词根 a- + bandon",
    ],
  ];
  return lines.map((line) => line.map(escapeField).join(",")).join("\r\n");
}
