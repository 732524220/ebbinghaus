// 项目：艾宾浩斯 —— 主进程解析 Anki .apkg
// .apkg 是 zip：collection.anki2（老版 SQLite）、collection.anki21（2.1 旧格式）或
// collection.anki21b（新版，zstd 压缩的 SQLite）。只读文字字段，不碰图片与排期。

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { decompress } from "fzstd";
import { unzipSync } from "fflate";
import initSqlJs from "sql.js";
import { noteToImportRow, parseAnkiDecks, splitAnkiFields } from "../lib/anki.ts";
import type { ImportResult } from "../lib/csv.ts";

type SqlJs = Awaited<ReturnType<typeof initSqlJs>>;
type SqlDatabase = InstanceType<SqlJs["Database"]>;

const require = createRequire(import.meta.url);

let sqlPromise: Promise<SqlJs> | null = null;

/** sql.js 的 wasm 只加载一次；直接读文件，避免 file:// 下 fetch 受限 */
function loadSql(): Promise<SqlJs> {
  sqlPromise ??= initSqlJs({
    wasmBinary: new Uint8Array(
      readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")),
    ).buffer,
  });
  return sqlPromise;
}

/** 牌组 id → 名称；新版取 decks 表，旧版退回 col.decks JSON */
function readDecks(db: SqlDatabase): Map<number, string> {
  const decks = new Map<number, string>();
  try {
    const result = db.exec("SELECT id, name FROM decks");
    for (const row of result[0]?.values ?? []) {
      const id = Number(row[0]);
      const name = String(row[1] ?? "");
      if (Number.isFinite(id) && name) {
        decks.set(id, name);
      }
    }
  } catch {
    // 旧库没有独立的 decks 表
  }
  if (decks.size > 0) {
    return decks;
  }
  try {
    const result = db.exec("SELECT decks FROM col LIMIT 1");
    const json = result[0]?.values[0]?.[0];
    if (typeof json === "string") {
      return parseAnkiDecks(json);
    }
  } catch {
    // 读不到就全部归到未分类
  }
  return decks;
}

/** 解析牌组文件；格式不对时抛出可读的错误 */
export async function parseAnkiApkg(data: Uint8Array): Promise<ImportResult> {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data);
  } catch {
    throw new Error("不是有效的 .apkg 文件");
  }
  const compressed = files["collection.anki21b"];
  const entry = compressed ?? files["collection.anki21"] ?? files["collection.anki2"];
  if (!entry) {
    throw new Error("这个 .apkg 里没有 Anki 数据集，可能不是牌组文件");
  }

  const sqlite = compressed ? decompress(entry) : entry;
  const SQL = await loadSql();
  const db = new SQL.Database(sqlite);
  try {
    const decks = readDecks(db);
    let noteRows: unknown[][] = [];
    try {
      const result = db.exec(
        "SELECT n.tags, n.flds, (SELECT did FROM cards WHERE nid = n.id ORDER BY ord LIMIT 1) AS did FROM notes n",
      );
      noteRows = result[0]?.values ?? [];
    } catch {
      throw new Error("Anki 数据里读不到笔记表，文件可能已损坏");
    }

    const rows: ImportResult["rows"] = [];
    for (const row of noteRows) {
      const tags = String(row[0] ?? "")
        .split(/\s+/)
        .filter(Boolean);
      const fields = splitAnkiFields(String(row[1] ?? ""));
      const deck = decks.get(Number(row[2] ?? 0)) ?? "";
      const importRow = noteToImportRow({ fields, tags, deck });
      if (importRow) {
        rows.push(importRow);
      }
    }
    return { rows, errors: [], total: noteRows.length };
  } finally {
    db.close();
  }
}
