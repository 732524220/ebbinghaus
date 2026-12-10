// 项目：艾宾浩斯 —— Word（docx）讲义解析（纯函数）
// docx 本质是 zip；解压交给渲染层，这里只处理 word/document.xml 与 word/styles.xml。
// 优先用 Word 的大纲级别/标题样式，缺失时退回与 PDF 相同的中文标题规则。

import {
  matchLevel1,
  matchLevel2,
  normalizeLine,
  type DetectedHeading,
  type TextLine,
} from "./pdf-headings.ts";

/** docx 里的一个段落 */
export interface DocxParagraph {
  text: string;
  /** 段落样式 id，如 Heading1；WPS 里常见为 "1"、"2" */
  styleId: string;
  /** 段落自身的大纲级别，0 = 一级标题 */
  outlineLevel?: number;
}

/** 样式表里与标题有关的信息 */
export interface DocxStyle {
  name: string;
  outlineLevel?: number;
}

/** Word 的标题身份：1 = 大标题，2 = 小标题，null = 正文 */
export type DocxLevel = 1 | 2 | null;

const STYLE_BLOCK = /<w:style\b[\s\S]*?<\/w:style>/g;

/** 还原 XML 实体，避免标题里出现 &amp; 这类原文 */
export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** 解析 word/styles.xml：styleId -> 样式名与大纲级别 */
export function parseDocxStyles(stylesXml: string): Map<string, DocxStyle> {
  const styles = new Map<string, DocxStyle>();
  for (const block of stylesXml.matchAll(STYLE_BLOCK)) {
    const xml = block[0];
    const styleId = /<w:style\b[^>]*w:styleId="([^"]+)"/.exec(xml)?.[1];
    if (!styleId) {
      continue;
    }
    const name = /<w:name\s+w:val="([^"]*)"/.exec(xml)?.[1] ?? "";
    const outlineRaw = /<w:outlineLvl\s+w:val="(\d+)"/.exec(xml)?.[1];
    styles.set(styleId, {
      name: decodeXmlEntities(name),
      outlineLevel: outlineRaw === undefined ? undefined : Number(outlineRaw),
    });
  }
  return styles;
}

/** 解析 word/document.xml，按顺序取出段落文字与样式 */
export function parseDocxParagraphs(documentXml: string): DocxParagraph[] {
  const paragraphs: DocxParagraph[] = [];
  const block = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
  for (const match of documentXml.matchAll(block)) {
    const inner = match[1];
    let text = "";
    // 按出现顺序拼接文字、Tab 和手动换行，避免相邻 run 粘在一起
    const token = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g;
    for (const piece of inner.matchAll(token)) {
      if (piece[1] !== undefined) {
        text += decodeXmlEntities(piece[1]);
      } else if (piece[0].startsWith("<w:tab")) {
        text += " ";
      } else {
        text += "\n";
      }
    }
    const styleId = /<w:pStyle\s+w:val="([^"]+)"/.exec(inner)?.[1] ?? "";
    const outlineRaw = /<w:outlineLvl\s+w:val="(\d+)"/.exec(inner)?.[1];
    paragraphs.push({
      text: normalizeLine(text),
      styleId,
      outlineLevel: outlineRaw === undefined ? undefined : Number(outlineRaw),
    });
  }
  return paragraphs;
}

/** 判断段落属于哪一级标题 */
export function resolveDocxLevel(
  paragraph: DocxParagraph,
  style: DocxStyle | undefined,
): DocxLevel {
  const outline = paragraph.outlineLevel ?? style?.outlineLevel;
  if (outline === 0) {
    return 1;
  }
  if (outline !== undefined && outline > 0) {
    // 三级及以下统一按小标题处理，避免一层层分得太碎
    return 2;
  }
  const name = `${paragraph.styleId} ${style?.name ?? ""}`;
  const heading = /heading\s*([1-9])/i.exec(name) ?? /标题\s*([1-9])/.exec(name);
  if (heading) {
    return Number(heading[1]) === 1 ? 1 : 2;
  }
  // WPS/中文 Word 常把样式 id 直接设为 "1"、"2"
  if (/^[1-9]$/.test(paragraph.styleId)) {
    return paragraph.styleId === "1" ? 1 : 2;
  }
  return null;
}

/** 小标题冒号后直接接正文时，把正文切出来 */
function splitInline(text: string): { title: string; inline: string } {
  const match = /^(.{1,24}?)[：:]\s*(.+)$/.exec(text);
  if (!match) {
    return { title: text, inline: "" };
  }
  return { title: match[1].trim(), inline: match[2].trim() };
}

/**
 * 把段落整理成可复用的「行 + 标题」。
 * 空段落会先被过滤，lineIndex 以过滤后的行数组为准，和 PDF 流程保持一致。
 */
export function buildDocxOutline(
  paragraphs: DocxParagraph[],
  styles: Map<string, DocxStyle>,
): { lines: TextLine[]; headings: DetectedHeading[] } {
  const kept = paragraphs.filter((paragraph) => paragraph.text);
  const lines: TextLine[] = kept.map((paragraph) => ({
    page: 1,
    text: paragraph.text,
    fontSize: 0,
  }));

  const headings: DetectedHeading[] = [];
  kept.forEach((paragraph, lineIndex) => {
    const level = resolveDocxLevel(paragraph, styles.get(paragraph.styleId));
    if (level) {
      const split = level === 2 ? splitInline(paragraph.text) : { title: paragraph.text, inline: "" };
      headings.push({
        level,
        title: split.title,
        page: 1,
        lineIndex,
        inline: split.inline,
      });
      return;
    }
    // 没有样式信息的段落，再按中文标题规则兜底
    const level1 = matchLevel1(paragraph.text);
    if (level1) {
      headings.push({ level: 1, title: level1.title, page: 1, lineIndex, inline: "" });
      return;
    }
    const level2 = matchLevel2(paragraph.text);
    if (level2) {
      headings.push({
        level: 2,
        title: level2.title,
        page: 1,
        lineIndex,
        inline: level2.inline,
      });
    }
  });

  return { lines, headings };
}
