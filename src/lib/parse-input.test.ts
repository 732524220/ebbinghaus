// 项目：艾宾浩斯 —— 录入解析测试
// 覆盖分类行、默认分类、问答分隔，以及「冒号不在行尾」这类容易误判的情况。

import test from "node:test";
import assert from "node:assert/strict";
import { parseInput } from "./parse-input.ts";

test("分类行会新建分类，后续条目归入该分类", () => {
  const parsed = parseInput("计算机：\nTCP 三次握手的目的\n高数：\n洛必达法则");
  assert.deepEqual(parsed.categories, ["计算机", "高数"]);
  assert.deepEqual(
    parsed.entries.map((entry) => [entry.category, entry.question]),
    [
      ["计算机", "TCP 三次握手的目的"],
      ["高数", "洛必达法则"],
    ],
  );
});

test("没有分类行时归入未分类", () => {
  const parsed = parseInput("闭包的定义");
  assert.equal(parsed.categories.length, 0);
  assert.equal(parsed.entries[0].category, "未分类");
});

test("行内 Tab 或 || 分隔问题与答案", () => {
  const parsed = parseInput(
    "计算机：\nTCP 三次握手\t确认双方收发能力\n闭包||函数与其捕获环境",
  );
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0].answer, "确认双方收发能力");
  assert.equal(parsed.entries[1].answer, "函数与其捕获环境");
});

test("冒号不在行尾时按普通内容处理", () => {
  const parsed = parseInput("计算机：TCP 三次握手");
  assert.equal(parsed.categories.length, 0);
  assert.equal(parsed.entries[0].question, "计算机：TCP 三次握手");
  assert.equal(parsed.entries[0].category, "未分类");
});

test("空行被忽略", () => {
  const parsed = parseInput("\n\n  \n");
  assert.equal(parsed.entries.length, 0);
  assert.equal(parsed.categories.length, 0);
});

test("只写分类不写内容也会创建分类", () => {
  const parsed = parseInput("计算机：\n高数：");
  assert.deepEqual(parsed.categories, ["计算机", "高数"]);
  assert.equal(parsed.entries.length, 0);
});

test("标签行作用于后续条目", () => {
  const parsed = parseInput("标签：医学, 解剖\n心脏的结构\n标签：高数、极限\n洛必达法则");
  assert.deepEqual(parsed.entries[0].tags, ["医学", "解剖"]);
  assert.deepEqual(parsed.entries[1].tags, ["高数", "极限"]);
  // 「标签：」本身不会被当成分类
  assert.equal(parsed.categories.length, 0);
});
