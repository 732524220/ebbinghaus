// CSV 导入的单测：分隔符、引号、HTML、表头别名与挖空校验

import assert from "node:assert/strict";
import test from "node:test";
import { csvTemplate, detectDelimiter, parseCsv, parseImportCsv, splitTags, stripHtml } from "./csv.ts";

test("解析逗号 CSV，支持引号与字段内换行", () => {
  const rows = parseCsv('a,b\n"有,逗号","有""引号"""\n"多\n行",c');
  assert.deepEqual(rows, [
    ["a", "b"],
    ["有,逗号", '有"引号"'],
    ["多\n行", "c"],
  ]);
});

test("识别 Tab 分隔并解析", () => {
  const text = "question\tanswer\nabc\tdef";
  assert.equal(detectDelimiter(text), "\t");
  assert.deepEqual(parseCsv(text), [
    ["question", "answer"],
    ["abc", "def"],
  ]);
});

test("去掉 HTML 并保留换行", () => {
  assert.equal(stripHtml("第一行<br>第二行<div>第三行</div>"), "第一行\n第二行\n第三行");
  assert.equal(stripHtml("<b>重点</b>&nbsp;&amp;"), "重点 &");
});

test("标签按逗号或顿号拆分", () => {
  assert.deepEqual(splitTags("医学，解剖、骨骼, 医学"), ["医学", "解剖", "骨骼"]);
});

test("按表头别名导入，自动识别类型", () => {
  const text = [
    "Front,Back,Deck,Tags,Notes",
    "什么是闭包？,函数和词法作用域,编程,JavaScript,常考",
    "细胞是{{c1::基本单位}},,生物,医学/细胞,",
  ].join("\n");
  const result = parseImportCsv(text);
  assert.equal(result.errors.length, 0);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].type, "text");
  assert.deepEqual(result.rows[0].tags, ["JavaScript"]);
  assert.equal(result.rows[0].note, "常考");
  assert.equal(result.rows[1].type, "cloze");
  assert.equal(result.rows[1].category, "生物");
});

test("缺少表头时报错", () => {
  const result = parseImportCsv("随便一列\n内容");
  assert.equal(result.rows.length, 0);
  assert.match(result.errors[0].message, /缺少表头 question/);
});

test("cloze 类型没有挖空标记时报错", () => {
  const result = parseImportCsv("type,question\ncloze,普通文本");
  assert.equal(result.rows.length, 0);
  assert.equal(result.errors[0].line, 2);
  assert.match(result.errors[0].message, /没有/);
});

test("模板列名和导出保持一致", () => {
  const firstLine = csvTemplate().split("\r\n")[0];
  assert.equal(firstLine, "type,question,answer,category,tags,phonetic,note");
});
