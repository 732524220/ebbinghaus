// 项目：艾宾浩斯 —— 原文标记
// 语法：==高亮==、++下划线++；不支持嵌套，未闭合的标记按普通文本显示。

export type MarkKind = "highlight" | "underline";

export interface MarkSegment {
  text: string;
  mark?: MarkKind;
}

const MARK_PATTERN = /==([\s\S]+?)==|\+\+([\s\S]+?)\+\+/g;

/** 把带标记的文本拆成普通、高亮、下划线片段 */
export function parseMarks(text: string): MarkSegment[] {
  const segments: MarkSegment[] = [];
  let lastIndex = 0;
  MARK_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(MARK_PATTERN)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, index) });
    }
    if (match[1] !== undefined) {
      segments.push({ text: match[1], mark: "highlight" });
    } else if (match[2] !== undefined) {
      segments.push({ text: match[2], mark: "underline" });
    }
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex) });
  }
  if (segments.length === 0) {
    segments.push({ text });
  }
  return segments;
}

/** 去掉标记，只留文字；用于纯文本预览 */
export function marksToPlain(text: string): string {
  return parseMarks(text)
    .map((segment) => segment.text)
    .join("");
}

/**
 * 渲染后的文字里划出选区时，选区下标是按「去掉标记」的文本算的，
 * 这里把渲染下标换算回原文下标，才能把标记加到正确的位置。
 * 未闭合的标记会被原样算进渲染文本，与 parseMarks 的行为保持一致。
 */
export function renderedToSourceOffset(text: string, renderedOffset: number): number {
  const pattern = new RegExp(MARK_PATTERN.source, "g");
  let sourceIndex = 0;
  let rendered = 0;
  let match: RegExpExecArray | null = pattern.exec(text);
  while (match) {
    const plainChunk = text.slice(sourceIndex, match.index);
    if (rendered + plainChunk.length > renderedOffset) {
      return sourceIndex + (renderedOffset - rendered);
    }
    rendered += plainChunk.length;
    const inner = match[1] ?? match[2] ?? "";
    if (rendered + inner.length > renderedOffset) {
      // 落在标记内部：原文从开标记之后开始
      return match.index + 2 + (renderedOffset - rendered);
    }
    rendered += inner.length;
    sourceIndex = match.index + match[0].length;
    match = pattern.exec(text);
  }
  return sourceIndex + (renderedOffset - rendered);
}
