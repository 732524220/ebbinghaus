// 项目：艾宾浩斯 —— 挖空卡片
// 语法：{{c1::关键词}}，编号只用于标识，不参与显示。

/** 一段文本被挖空切开后的片段 */
export interface ClozeSegment {
  text: string;
  /** true 表示这里是一个挖空 */
  blank: boolean;
}

const CLOZE_PATTERN = /\{\{c\d+::(.+?)\}\}/g;

/** 文本里是否至少有一个挖空 */
export function hasCloze(text: string): boolean {
  // 全局正则带 lastIndex，每次重新创建，避免状态污染
  return /\{\{c\d+::.+?\}\}/.test(text);
}

/** 把带挖空的文本拆成普通片段与挖空片段 */
export function parseCloze(text: string): ClozeSegment[] {
  const segments: ClozeSegment[] = [];
  let lastIndex = 0;
  CLOZE_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(CLOZE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, index), blank: false });
    }
    segments.push({ text: match[1], blank: true });
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), blank: false });
  }
  // 没有挖空时也要返回原文，方便统一渲染
  if (segments.length === 0) {
    segments.push({ text, blank: false });
  }
  return segments;
}

/** 去掉挖空标记，只留纯文本；用于搜索和导出预览 */
export function clozeToPlain(text: string): string {
  return parseCloze(text)
    .map((segment) => segment.text)
    .join("");
}
