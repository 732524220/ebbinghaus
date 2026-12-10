// docx 解析纯函数的单测

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDocxOutline,
  decodeXmlEntities,
  parseDocxParagraphs,
  parseDocxStyles,
  resolveDocxLevel,
} from "./docx.ts";

const DOCUMENT_XML = `<w:document><w:body>
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>二、函数的基本性质</w:t></w:r></w:p>
  <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>3.单调性：设函数在区间上</w:t></w:r></w:p>
  <w:p><w:r><w:t>正文第一段</w:t></w:r></w:p>
  <w:p><w:r><w:t></w:t></w:r></w:p>
  <w:p><w:r><w:t>正文第二段</w:t><w:tab/><w:t>带 Tab</w:t></w:r><w:r><w:t xml:space="preserve"> &amp; 实体</w:t></w:r></w:p>
</w:body></w:document>`;

const STYLES_XML = `<w:styles>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:outlineLvl w:val="0"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:outlineLvl w:val="1"/></w:style>
  <w:style w:type="paragraph" w:styleId="1"><w:name w:val="标题 1"/></w:style>
</w:styles>`;

test("解析样式表", () => {
  const styles = parseDocxStyles(STYLES_XML);
  assert.equal(styles.get("Heading1")?.outlineLevel, 0);
  assert.equal(styles.get("Heading2")?.name, "heading 2");
  assert.equal(styles.get("1")?.name, "标题 1");
});

test("按段落提取文字与样式", () => {
  const paragraphs = parseDocxParagraphs(DOCUMENT_XML);
  assert.equal(paragraphs.length, 5);
  assert.equal(paragraphs[0].styleId, "Heading1");
  assert.equal(paragraphs[0].text, "二、函数的基本性质");
  assert.equal(paragraphs[3].text, "");
  assert.equal(paragraphs[4].text, "正文第二段 带 Tab & 实体");
});

test("标题级别优先看大纲，其次看样式名", () => {
  const styles = parseDocxStyles(STYLES_XML);
  assert.equal(resolveDocxLevel({ text: "a", styleId: "Heading1" }, styles.get("Heading1")), 1);
  assert.equal(resolveDocxLevel({ text: "a", styleId: "Heading2" }, styles.get("Heading2")), 2);
  assert.equal(resolveDocxLevel({ text: "a", styleId: "1" }, styles.get("1")), 1);
  assert.equal(resolveDocxLevel({ text: "a", styleId: "Normal" }, undefined), null);
});

test("按样式生成标题与小标题正文", () => {
  const styles = parseDocxStyles(STYLES_XML);
  const { lines, headings } = buildDocxOutline(parseDocxParagraphs(DOCUMENT_XML), styles);
  // 空段落被过滤，行索引从 0 开始连续
  assert.equal(lines.length, 4);
  assert.deepEqual(
    headings.map((heading) => [heading.level, heading.title, heading.lineIndex, heading.inline]),
    [
      [1, "二、函数的基本性质", 0, ""],
      [2, "3.单调性", 1, "设函数在区间上"],
    ],
  );
});

test("没有样式信息时退回中文标题规则", () => {
  const documentXml = `<w:document><w:body>
    <w:p><w:r><w:t>三、极限的定义</w:t></w:r></w:p>
    <w:p><w:r><w:t>正文</w:t></w:r></w:p>
    <w:p><w:r><w:t>2.性质：局部有界性</w:t></w:r></w:p>
  </w:body></w:document>`;
  const { headings } = buildDocxOutline(parseDocxParagraphs(documentXml), new Map());
  assert.deepEqual(
    headings.map((heading) => [heading.level, heading.title]),
    [
      [1, "三、极限的定义"],
      [2, "2.性质"],
    ],
  );
});

test("还原 XML 实体", () => {
  assert.equal(decodeXmlEntities("a &amp; b &lt;c&gt; &#65; &#x42;"), "a & b <c> A B");
});
