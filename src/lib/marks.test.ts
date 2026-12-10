// 原文标记解析的单测

import assert from "node:assert/strict";
import test from "node:test";
import { marksToPlain, parseMarks, renderedToSourceOffset } from "./marks.ts";

test("拆分高亮与下划线", () => {
  assert.deepEqual(parseMarks("这是==重点==，也是++考点++。"), [
    { text: "这是" },
    { text: "重点", mark: "highlight" },
    { text: "，也是" },
    { text: "考点", mark: "underline" },
    { text: "。" },
  ]);
});

test("没有标记时返回原文", () => {
  assert.deepEqual(parseMarks("普通文本"), [{ text: "普通文本" }]);
});

test("未闭合的标记按普通文本处理", () => {
  assert.deepEqual(parseMarks("==没有闭合"), [{ text: "==没有闭合" }]);
});

test("去掉标记保留文字", () => {
  assert.equal(marksToPlain("==高亮==和++下划线++"), "高亮和下划线");
});

test("渲染下标换算回原文下标", () => {
  // 渲染文本「这是重点，也是考点。」：重=2、，=4、考=7
  const text = "这是==重点==，也是++考点++。";
  assert.equal(renderedToSourceOffset(text, 2), 4); // 「重」
  assert.equal(renderedToSourceOffset(text, 4), 8); // 「，」
  assert.equal(renderedToSourceOffset(text, 7), 13); // 「考」
  // 没有标记时下标不变
  assert.equal(renderedToSourceOffset("普通文本", 2), 2);
  // 未闭合标记原样计入渲染文本
  assert.equal(renderedToSourceOffset("==没有闭合", 2), 2);
});
