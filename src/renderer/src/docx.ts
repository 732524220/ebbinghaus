// 渲染层：解压 docx 并调用纯函数解析讲义结构
// 解压用 fflate，解析逻辑全部在 src/lib/docx.ts，方便单测。

import { unzipSync } from "fflate";
import {
  buildDocxOutline,
  parseDocxParagraphs,
  parseDocxStyles,
  type DocxStyle,
} from "../../lib/docx.ts";
import type { DetectedHeading, TextLine } from "../../lib/pdf-headings.ts";

export interface DocxOutline {
  lines: TextLine[];
  headings: DetectedHeading[];
}

export function parseDocxFile(data: Uint8Array): DocxOutline {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data);
  } catch {
    throw new Error("不是有效的 docx 文件");
  }
  const documentXml = files["word/document.xml"];
  if (!documentXml) {
    throw new Error("docx 里找不到正文（word/document.xml）");
  }
  const decoder = new TextDecoder("utf-8");
  const paragraphs = parseDocxParagraphs(decoder.decode(documentXml));
  const stylesFile = files["word/styles.xml"];
  const styles = stylesFile ? parseDocxStyles(decoder.decode(stylesFile)) : new Map<string, DocxStyle>();
  return buildDocxOutline(paragraphs, styles);
}
