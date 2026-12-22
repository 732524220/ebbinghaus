// 项目：艾宾浩斯 —— MinerU 输出包与页码映射测试
// 关键行为：zip 里的图片要内联成 data URL（和 `-f markdown` 的产物等价）、
// middle_json 的 page_idx 从 0 数要变成从 1 数的页码、章标题被拆成两行也要能对上。

import test from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { applyHeadingPages, readMineruArchive, readPageHeadings } from "./mineru-archive.ts";
import { importMarkdown } from "./markdown-import.ts";

const SAMPLE_MD = `# 第1章

# 绪论

人工智能的起源可以追溯到 1956 年的达特茅斯会议。

![](images/page_0_image_1.jpg)

## 1.2 可计算载体:形式化与机械化

图灵提出了现代计算机的理论模型。

# 第2章

# 知识表达与推理

## 2.2 命题逻辑

命题变元可以用 $\\alpha$、$\\beta$ 表示。
`;

/** 只保留页码映射需要的字段，其余与 MinerU 的 middle_json 结构一致 */
const SAMPLE_MIDDLE = JSON.stringify({
  schema: "docvortex.middle",
  pages: [
    {
      page_idx: 0,
      blocks: [
        { type: "header", content: [{ type: "text", content: "1.2 可计算载体" }] },
        { type: "paragraph_title", content: [{ type: "text", content: "第1章" }] },
        { type: "paragraph_title", content: [{ type: "text", content: "绪论" }] },
      ],
    },
    {
      page_idx: 1,
      blocks: [
        { type: "paragraph_title", content: [{ type: "text", content: "1.2 可计算载体：形式化与机械化" }] },
        { type: "text", content: [{ type: "text", content: "图灵提出了现代计算机的理论模型。" }] },
      ],
    },
    {
      page_idx: 2,
      blocks: [
        { type: "paragraph_title", content: [{ type: "text", content: "第2章" }] },
        { type: "paragraph_title", content: [{ type: "text", content: "知识表达与推理" }] },
      ],
    },
    {
      page_idx: 3,
      blocks: [{ type: "paragraph_title", content: [{ type: "text", content: "2.2 命题逻辑" }] }],
    },
  ],
});

test("readMineruArchive 把 zip 里的图片内联成 data URL", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const zip = zipSync({
    "markdown.md": strToU8(SAMPLE_MD),
    "middle_json.json": strToU8(SAMPLE_MIDDLE),
    "images/page_0_image_1.jpg": jpeg,
  });
  const archive = readMineruArchive(zip);
  assert.equal(archive.imageCount, 1);
  assert.ok(archive.markdown.includes("data:image/jpeg;base64,"));
  assert.ok(!archive.markdown.includes("images/page_0_image_1.jpg"));
  assert.ok(archive.middleJson.includes("docvortex.middle"));
});

test("readMineruArchive 找不到 markdown.md 时报错", () => {
  const zip = zipSync({ "other.txt": strToU8("x") });
  assert.throws(() => readMineruArchive(zip), /markdown\.md/);
});

test("readPageHeadings 把 page_idx 换成从 1 开始的页码", () => {
  const headings = readPageHeadings(SAMPLE_MIDDLE);
  assert.deepEqual(headings, [
    { title: "第1章", page: 1 },
    { title: "绪论", page: 1 },
    { title: "1.2 可计算载体：形式化与机械化", page: 2 },
    { title: "第2章", page: 3 },
    { title: "知识表达与推理", page: 3 },
    { title: "2.2 命题逻辑", page: 4 },
  ]);
  assert.deepEqual(readPageHeadings(""), []);
});

test("applyHeadingPages 按文档顺序把页码填进章与节", () => {
  const result = importMarkdown(SAMPLE_MD);
  const matched = applyHeadingPages(result, readPageHeadings(SAMPLE_MIDDLE));
  assert.equal(matched, 4);
  assert.equal(result.chapters[0].title, "第1章 绪论");
  assert.equal(result.chapters[0].page, 1);
  assert.equal(result.chapters[0].sections[0].page, 2);
  assert.equal(result.chapters[1].page, 3);
  assert.equal(result.chapters[1].sections[0].page, 4);
});

test("applyHeadingPages 对不上的节退到章首页", () => {
  const result = importMarkdown(SAMPLE_MD);
  applyHeadingPages(result, [{ title: "第1章 绪论", page: 6 }]);
  assert.equal(result.chapters[0].page, 6);
  assert.equal(result.chapters[0].sections[0].page, 6, "没对上的节用章首页兜底");
});
