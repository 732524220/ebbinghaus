// 公式解析与渲染的单测

import assert from "node:assert/strict";
import test from "node:test";
import { renderFormula, splitLatex } from "./latex.ts";

test("没有公式时返回原文", () => {
  assert.deepEqual(splitLatex("普通文本"), [
    { source: "普通文本", text: "普通文本", math: false, display: false },
  ]);
});

test("拆出行内公式，source 保留定界符", () => {
  assert.deepEqual(splitLatex("设 $x^2$ 为正"), [
    { source: "设 ", text: "设 ", math: false, display: false },
    { source: "$x^2$", text: "x^2", math: true, display: false },
    { source: " 为正", text: " 为正", math: false, display: false },
  ]);
});

test("双美元符是独立公式", () => {
  assert.deepEqual(splitLatex("$$\\forall x$$"), [
    { source: "$$\\forall x$$", text: "\\forall x", math: true, display: true },
  ]);
});

test("转义的美元符不当定界符", () => {
  assert.deepEqual(splitLatex("\\$5 和 $x$"), [
    { source: "\\$5 和 ", text: "\\$5 和 ", math: false, display: false },
    { source: "$x$", text: "x", math: true, display: false },
  ]);
});

test("不闭合的美元符按普通文本处理", () => {
  assert.deepEqual(splitLatex("价格 $5 元"), [
    { source: "价格 $5 元", text: "价格 $5 元", math: false, display: false },
  ]);
});

test("空公式不当作公式", () => {
  assert.deepEqual(splitLatex("$ $"), [
    { source: "$ $", text: "$ $", math: false, display: false },
  ]);
});

test("正常 LaTeX 渲染成 HTML", () => {
  const html = renderFormula("\\neg immortal(x)", false);
  assert.ok(html && html.includes("katex"));
});

test("LaTeX 有错时返回 null，让调用方显示原文", () => {
  assert.equal(renderFormula("\\frac{1}{", false), null);
});
