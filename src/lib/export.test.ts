// 导出格式的单测：引号、逗号、换行都要能被 Excel 正确识别

import assert from "node:assert/strict";
import test from "node:test";
import { backupFileName, escapeCsv, itemsToCsv } from "./export.ts";
import type { Item } from "./types.ts";

function item(overrides: Partial<Item> = {}): Item {
  return {
    id: "id-1",
    question: "问题",
    answer: "答案",
    category: "未分类",
    createdAt: "2026-12-08T12:00:00.000Z",
    dueDate: "2026-12-09",
    intervalDays: 1,
    ease: 2.5,
    reps: 0,
    lapses: 0,
    history: [],
    ...overrides,
  };
}

test("CSV 字段转义", () => {
  assert.equal(escapeCsv("普通文本"), "普通文本");
  assert.equal(escapeCsv("有,逗号"), '"有,逗号"');
  assert.equal(escapeCsv('有"引号"'), '"有""引号"""');
  assert.equal(escapeCsv("有\n换行"), '"有\n换行"');
});

test("条目导出成 CSV", () => {
  const csv = itemsToCsv([
    item({ question: 'what is "closure"?', answer: "闭包, 函数加作用域", tags: ["编程", "前端"] }),
    item({ id: "id-2", kind: "word", question: "win", answer: "vt. 赢得", phonetic: "/wɪn/" }),
    item({ id: "id-3", kind: "cloze", question: "细胞是{{c1::基本单位}}" }),
  ]);
  const lines = csv.split("\r\n");
  assert.equal(lines.length, 4);
  assert.equal(lines[0], "type,question,answer,category,tags,phonetic,note");
  assert.ok(lines[1].includes('"what is ""closure""?"'));
  assert.ok(lines[1].includes('"闭包, 函数加作用域"'));
  assert.ok(lines[1].includes('"编程,前端"'));
  assert.ok(lines[2].includes("word"));
  assert.ok(lines[2].includes("/wɪn/"));
  assert.ok(lines[3].includes("cloze"));
});

test("备份文件名带日期", () => {
  assert.equal(backupFileName(new Date(2026, 11, 8), "json"), "学！-备份-2026-12-08.json");
  assert.equal(backupFileName(new Date(2026, 0, 2), "csv"), "学！-备份-2026-01-02.csv");
});
