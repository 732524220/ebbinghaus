// 项目：艾宾浩斯 —— 讲义标题识别测试
// 用合成行模拟 PDF 提取结果，覆盖用户讲义的真实排版：
// 大标题单独成行、小标题冒号接正文、注/例不是标题、水印与页码要过滤。

import test from "node:test";
import assert from "node:assert/strict";
import { analyzeLines, buildUnits, type TextLine } from "./pdf-headings.ts";

const BODY = 10.5;

test("识别中文数字大标题与冒号小标题", () => {
  const lines: TextLine[] = [
    { page: 4, text: "二、函数的基本性质", fontSize: 16 },
    { page: 4, text: "3.单调性：设函数 f(x) 在区间 I 上有定义。", fontSize: BODY },
    { page: 5, text: "注：1）考研试题中的“单调增加”通常指严格单调。", fontSize: BODY },
    { page: 5, text: "【例1.5】判断 f(x) 的单调性。", fontSize: BODY },
    { page: 5, text: "4.有界性：若存在 M>0 使 |f(x)|≤M，则称 f 有界。", fontSize: BODY },
    { page: 5, text: "5", fontSize: 9 },
  ];

  const result = analyzeLines(lines);
  assert.deepEqual(
    result.headings.map((heading) => [heading.level, heading.title]),
    [
      [1, "二、函数的基本性质"],
      [2, "3.单调性"],
      [2, "4.有界性"],
    ],
  );

  const units = buildUnits(result.lines, result.headings);
  assert.equal(units[1].path, "二、函数的基本性质 > 3.单调性");
  // 小标题冒号后的文字要计入正文
  assert.ok(units[1].content.startsWith("设函数 f(x) 在区间 I 上有定义。"));
  // 「注：」「【例」不是标题，应留在正文里
  assert.ok(units[1].content.includes("注：1）"));
  assert.ok(units[1].content.includes("【例1.5】"));
  // 页码不进正文
  assert.ok(!units[2].content.includes("\n5"));
});

test("没有横线、字号也没提取出来时，短大标题仍能识别", () => {
  const lines: TextLine[] = [
    { page: 1, text: "正文第一段，介绍函数的基本概念与性质。", fontSize: BODY },
    { page: 1, text: "二、函数的基本性质", fontSize: BODY },
    { page: 1, text: "1.奇偶性：设函数定义域关于原点对称。", fontSize: BODY },
  ];

  const result = analyzeLines(lines);
  assert.equal(result.headings[0].level, 1);
  assert.equal(result.headings[0].title, "二、函数的基本性质");
});

test("每页重复的水印会被过滤掉", () => {
  const lines: TextLine[] = [
    { page: 1, text: "B站：一高数", fontSize: 40 },
    { page: 1, text: "1.极限的定义：设数列 {a_n} 满足条件。", fontSize: BODY },
    { page: 2, text: "B 站：一高数", fontSize: 40 },
    { page: 2, text: "2.极限的性质：唯一性、有界性。", fontSize: BODY },
    { page: 3, text: "B站：一高数", fontSize: 40 },
    { page: 3, text: "正文继续。", fontSize: BODY },
    { page: 4, text: "B站：一高数", fontSize: 40 },
    { page: 4, text: "正文继续。", fontSize: BODY },
  ];

  const result = analyzeLines(lines);
  assert.ok(result.lines.every((line) => !line.text.includes("一高数")));
  assert.equal(result.headings.length, 2);
});

test("每页重复出现的大标题只保留第一次", () => {
  const lines: TextLine[] = [];
  for (let page = 1; page <= 4; page += 1) {
    lines.push({ page, text: "二、函数的基本性质", fontSize: 16 });
    lines.push({ page, text: `第 ${page} 页的正文内容，用来占位。`, fontSize: BODY });
  }

  const result = analyzeLines(lines);
  assert.equal(
    result.headings.filter((heading) => heading.level === 1).length,
    1,
  );
  assert.equal(result.lines.filter((line) => line.text === "二、函数的基本性质").length, 1);
});

test("删掉一个标题后，正文并入上一个单元", () => {
  const lines: TextLine[] = [
    { page: 1, text: "一、函数", fontSize: 16 },
    { page: 1, text: "1.定义：函数的定义。", fontSize: BODY },
    { page: 1, text: "2.表示法：列表法、图像法。", fontSize: BODY },
    { page: 1, text: "3.性质：单调性。", fontSize: BODY },
  ];
  const result = analyzeLines(lines);
  // 人工删除「2.表示法」这个标题
  const kept = result.headings.filter((heading) => heading.title !== "2.表示法");
  const units = buildUnits(result.lines, kept);
  const first = units.find((unit) => unit.title === "1.定义");
  assert.ok(first?.content.includes("2.表示法：列表法、图像法。"));
  // 「3.性质」本身还是标题，不会被并进上一个单元
  assert.ok(units.some((unit) => unit.title === "3.性质"));
});

test("章节标题在页眉重复且每页带不同页码时，只保留第一次", () => {
  const lines: TextLine[] = [];
  for (let page = 1; page <= 4; page += 1) {
    lines.push({ page, text: `第一章 函数、极限与连续 ${page}`, fontSize: 16 });
    lines.push({ page, text: `第 ${page} 页的正文内容。`, fontSize: BODY });
  }

  const result = analyzeLines(lines);
  const level1 = result.headings.filter((heading) => heading.level === 1);
  assert.equal(level1.length, 1);
  assert.equal(level1[0].title, "第一章 函数、极限与连续");
});

test("只出现一次的超大水印也不会混进正文", () => {
  const lines: TextLine[] = [
    { page: 1, text: "B站：一高数", fontSize: 46 },
    { page: 1, text: "2.极限的性质：唯一性、有界性。", fontSize: BODY },
  ];
  const result = analyzeLines(lines);
  assert.ok(result.lines.every((line) => !line.text.includes("一高数")));
  const units = buildUnits(result.lines, result.headings);
  assert.ok(units[0].content.includes("唯一性"));
});

test("「第 X 章」写法也能识别，并与小节组成路径", () => {
  const lines: TextLine[] = [
    { page: 1, text: "第一章 函数与极限", fontSize: 18 },
    { page: 1, text: "1.函数的概念：设 x 与 y 是两个变量。", fontSize: BODY },
  ];
  const result = analyzeLines(lines);
  assert.equal(result.headings[0].title, "第一章 函数与极限");
  const units = buildUnits(result.lines, result.headings);
  assert.equal(units[1].path, "第一章 函数与极限 > 1.函数的概念");
});
