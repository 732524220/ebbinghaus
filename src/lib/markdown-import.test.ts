// 项目：艾宾浩斯 —— Markdown 讲义导入测试
// 用合成 Markdown 覆盖 355 页扫描件实测出来的每条规则：
// 目录要剔除但先取章名表、拆开的章标题要合并、伪标题要降级、
// 表格与公式整块成卡、y 被识别成 \gamma 时只标可疑不自动改。

import test from "node:test";
import assert from "node:assert/strict";
import { importMarkdown, toHeadingDrafts } from "./markdown-import.ts";

// 模拟 MinerU 产出：封面/版权、目录、章标题被拆成两行、英文引语冒充章标题
const SAMPLE = `# 人工智能引论

吴飞 潘云鹤 编著

定价56.00元

## 目录

- 第1章 绪论 1
- 1.1 人工智能的起源 3
- 第2章 知识表达与推理 21
- 第8章 人工智能伦理与安全 201

## 第1章

## 绪论

人工智能的起源可以追溯到 1956 年的达特茅斯会议，这次会议首次提出了“人工智能”这一术语，标志着人工智能作为一门独立学科的诞生，此后六十余年间经历了数次高潮与低谷。

## 1.2 可计算载体:形式化与机械化

图灵提出了现代计算机的理论模型。

$$ f(x) = \\left\\{ \\begin{array}{l l} 0, x < 0 \\\\ x, x \\geqslant 0 \\end{array} \\right. $$

| 推理方法 | 说明 |
| --- | --- |
| 归纳推理 | 从若干事实出发推理出一般性规律 |

# 第2章

# 知识表达与推理

## 2.2 命题逻辑

命题变元可以用 $\\alpha$、$\\beta$ 和 $\\gamma$ 表示，三段论写作 $(\\alpha \\land \\beta) \\land \\gamma$。

# Neurons that fire together, wire together.

## 5.1 人工神经网络概述

监督学习要让 $f(x_{i})$ 与 $\\gamma_{i}$ 之间的差值越小越好。

# 人工智能伦理与安全

## 8.1 可信人工智能

可信人工智能需要兼顾公平性与可解释性。
`;

test("剔除目录区，并用目录里的章名表给丢号的章补章号", () => {
  const result = importMarkdown(SAMPLE);

  // 第八章的章名在正文里没有「第8章」前缀，只能靠目录表认出它属于第 8 章
  const chapter = result.chapters.find((c) => c.title.includes("人工智能伦理与安全"));
  assert.ok(chapter, "应识别出人工智能伦理与安全这一章");
  assert.equal(chapter.title, "第8章 人工智能伦理与安全");
  assert.equal(chapter.inferred, true);

  // 目录本身不能变成章节
  assert.ok(!result.chapters.some((c) => c.title === "目录"));
  assert.ok(result.stats.droppedLines > 0);
});

test("合并被拆成两行的章标题", () => {
  const result = importMarkdown(SAMPLE);
  const titles = result.chapters.map((c) => c.title);

  assert.ok(titles.includes("第1章 绪论"), `第一章标题应合并，实际：${titles.join(" / ")}`);
  assert.ok(titles.includes("第2章 知识表达与推理"), "第二章标题应合并");
});

test("英文引语这类伪章标题降级为正文，不抢走章号", () => {
  const result = importMarkdown(SAMPLE);

  // 这句话不能成为独立一章
  assert.ok(!result.chapters.some((c) => c.title.includes("Neurons")));
  assert.ok(result.stats.demotedTitles >= 1);

  // 第 5 章的小节要挂在章下，而不是被引语带偏成新章
  const hasSection = result.chapters.some((c) =>
    c.sections.some((s) => s.title.includes("人工神经网络概述")),
  );
  assert.ok(hasSection, "5.1 应作为节挂在某章下");
});

test("表格与独立公式整块成卡，不被句号切开", () => {
  const result = importMarkdown(SAMPLE);
  const all = result.chapters.flatMap((c) => [
    ...c.cards,
    ...c.sections.flatMap((s) => s.cards),
  ]);

  const formula = all.find((c) => c.kind === "formula");
  assert.ok(formula, "应存在公式卡");
  assert.ok(formula.text.includes("\\begin{array}"), "公式卡要保留完整 LaTeX 数组");
  assert.ok(formula.text.includes("\\geqslant"), "公式卡不能被截断");

  const table = all.find((c) => c.kind === "table");
  assert.ok(table, "应存在表格卡");
  assert.ok(table.text.includes("| 归纳推理 |"), "表格卡要保留完整表格行");
});

test("\\gamma 只在缺少 α/β 上下文时标可疑", () => {
  const result = importMarkdown(SAMPLE);
  const all = result.chapters.flatMap((c) => [
    ...c.cards,
    ...c.sections.flatMap((s) => s.cards),
  ]);

  // 命题逻辑那句同时出现 α、β、γ，γ 是真的，不该标可疑
  const logic = all.find((c) => c.text.includes("命题变元"));
  assert.ok(logic, "应找到命题逻辑那段");
  assert.equal(logic.suspiciousGamma, 0);

  // 监督学习那句只有 γ_i，实际应为 y_i，要标可疑
  const ml = all.find((c) => c.text.includes("监督学习"));
  assert.ok(ml, "应找到监督学习那段");
  assert.ok(ml.suspiciousGamma >= 1, "孤立的 \\gamma 应被标记");
});

test("base64 图片抽成独立数组，正文不再保留占位符", () => {
  // 假图要超过 30KB 的过滤门槛，否则会被当成二维码丢掉
  const img = `data:image/jpeg;base64,${"A".repeat(50000)}`;
  const md = `# 第1章 绪论

正文说明。

![插图](${img})

## 1.1 小节

小节正文。`;
  const result = importMarkdown(md);

  assert.equal(result.images.length, 1);
  assert.equal(result.images[0], img);
  const all = result.chapters.flatMap((c) => [...c.cards, ...c.sections.flatMap((s) => s.cards)]);
  // 图片未落盘，占位符不应混入正文，否则复习时全是「[[图片 n]]」
  assert.ok(!all.some((c) => c.text.includes("[[图片")), "正文不应包含图片占位符");
});

test("超长段落按句切分，短卡并邻", () => {  const long = "这是一句用来测试切分的正文内容。".repeat(40); // 约 640 字
  const md = `# 第1章 测试

${long}

短。

## 1.1 小节

另一段正文，长度足以单独成卡，用来确认短卡会被并入相邻卡片而不是单独留下一条碎片，这句话还需要再长一点点才能过线。`;

  const result = importMarkdown(md);
  const all = result.chapters.flatMap((c) => [...c.cards, ...c.sections.flatMap((s) => s.cards)]);

  assert.ok(all.length >= 2, "应切出多张卡");
  for (const card of all) {
    assert.ok(card.text.length <= 400 + 40, `单卡不应远超上限，实际 ${card.text.length}`);
  }
});

test("章节点不承载正文，缺失的首节标题从目录补回", () => {
  const result = importMarkdown(SAMPLE);
  const ch1 = result.chapters.find((c) => c.title === "第1章 绪论");
  assert.ok(ch1, "应找到第1章");
  // 章首页正文在 PDF 里没有 1.1 标题行，整节会掉进章节点（实测堆到 5 万字）
  assert.equal(ch1.cards.length, 0, "章节点不应承载正文");
  assert.ok(
    ch1.sections.some((s) => s.title.startsWith("1.1")),
    `首节标题应从目录补回，实际：${ch1.sections.map((s) => s.title).join(" / ")}`,
  );
});

test("过小的内嵌图（二维码/图标）不记录，也不占「每节第一张」的位置", () => {
  const big = `data:image/jpeg;base64,${"A".repeat(50000)}`;
  const small = `data:image/jpeg;base64,${"A".repeat(8000)}`;
  const md = `# 第1章 测试

## 1.1 含图小节

正文一。

![](${small})

正文二。

![](${big})

正文三。
`;
  const result = importMarkdown(md);
  assert.equal(result.images.length, 1, "小于 30KB 的图应被丢弃");
  assert.equal(result.images[0], big);
  const section = result.chapters[0].sections[0];
  assert.deepEqual(section.images, [1], "丢图后序号应重新连续编号");
});

test("标题草稿：章不拆分，超长节按上限拆成多段", () => {
  // 造一节明显超过 800 字的正文
  const paragraph = "这是一句用来把这一节撑长的正文内容，需要重复很多遍才能超过上限。";
  const longSection = Array.from({ length: 60 }, () => paragraph).join("\n\n");
  const md = `# 第1章 测试

## 1.1 短节

短节正文。

## 1.2 长节

${longSection}`;

  const drafts = toHeadingDrafts(importMarkdown(md));

  // 章节点是容器，即使内容长也不拆
  const chapters = drafts.filter((d) => d.level === 1);
  assert.equal(chapters.length, 1);
  assert.ok(!chapters[0].title.includes("（1/"), "章标题不应带拆分序号");

  // 长节被拆开，标题带 (1/n)
  const longParts = drafts.filter((d) => d.title.startsWith("1.2 长节"));
  assert.ok(longParts.length > 1, `长节应拆成多段，实际 ${longParts.length}`);
  assert.equal(longParts[0].title, "1.2 长节（1/" + longParts.length + "）");

  // 每段正文都不应远超上限
  for (const part of longParts) {
    assert.ok(part.content.length <= 800 + 400, `单段正文过长：${part.content.length}`);
    assert.equal(part.page, 0, "Markdown 没有页码");
    assert.ok(part.path.startsWith("第1章 测试 > "), "path 要带章名");
  }
});
