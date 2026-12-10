// 挖空解析的单测

import assert from "node:assert/strict";
import test from "node:test";
import { clozeToPlain, hasCloze, parseCloze } from "./cloze.ts";

test("识别挖空", () => {
  assert.equal(hasCloze("细胞是生命活动的{{c1::基本单位}}"), true);
  assert.equal(hasCloze("普通文本"), false);
});

test("拆分多个挖空", () => {
  const segments = parseCloze("{{c1::A}} 和 {{c2::B}} 都是重点");
  assert.deepEqual(segments, [
    { text: "A", blank: true },
    { text: " 和 ", blank: false },
    { text: "B", blank: true },
    { text: " 都是重点", blank: false },
  ]);
});

test("没有挖空时返回原文", () => {
  assert.deepEqual(parseCloze("普通文本"), [{ text: "普通文本", blank: false }]);
});

test("去掉标记后保留纯文本", () => {
  assert.equal(clozeToPlain("{{c1::细胞}}是生命活动的{{c2::基本单位}}"), "细胞是生命活动的基本单位");
});
