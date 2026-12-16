// 分段切卡的单测
import test from "node:test";
import assert from "node:assert/strict";
import { leadSentence, splitCards } from "./split.ts";

test("短正文原样成为一张卡", () => {
  assert.deepEqual(splitCards("函数在某点连续，需要极限值等于函数值。", 400), [
    "函数在某点连续，需要极限值等于函数值。",
  ]);
});

test("空正文不产生卡片", () => {
  assert.deepEqual(splitCards("   \n  "), []);
});

test("长正文按句子切成多张，且不超过上限", () => {
  const sentence = "函数在某点连续的充要条件是函数在该点的极限值等于函数值。";
  const content = Array.from({ length: 40 }, () => sentence).join("");
  const cards = splitCards(content, 200);
  assert.ok(cards.length > 1);
  assert.ok(cards.every((card) => card.length <= 200));
  assert.equal(cards.join(""), content);
});

test("单句超长时硬切", () => {
  const content = "长".repeat(1000);
  const cards = splitCards(content, 300);
  assert.ok(cards.length >= 4);
  assert.ok(cards.every((card) => card.length <= 300));
});

test("过短的卡会并入相邻卡", () => {
  const content = `${"甲".repeat(300)}。短句。${"乙".repeat(300)}。`;
  const cards = splitCards(content, 320, 120);
  assert.ok(cards.every((card) => card.length >= 120));
});

test("leadSentence 取首句并截断", () => {
  assert.equal(leadSentence("第一句。第二句。"), "第一句。");
  assert.equal(leadSentence(`${"长".repeat(80)}。后面的内容。`, 20), `${"长".repeat(20)}…`);
});
