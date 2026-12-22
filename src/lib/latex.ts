// 项目：艾宾浩斯 —— 正文里的 LaTeX 公式
// 只认 $...$（行内）与 $$...$$（独立）；\$ 是转义美元符；不闭合的按普通文本处理。
// 讲义是 MinerU 从扫描件转出来的，公式常有手误（y 被认成 \gamma），渲染失败就退回原文让用户改。

import katex from "katex";

export interface LatexSegment {
  /** 原文切片：公式段含定界符，普通文本就是原文 */
  source: string;
  /** 公式段是去掉定界符的 TeX，普通文本等于 source */
  text: string;
  math: boolean;
  display: boolean;
}

/** 某个位置前面连续的反斜杠数，用来判断 $ 是否被转义 */
function backslashesBefore(text: string, index: number): number {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) {
    count += 1;
  }
  return count;
}

/** 从 from 开始找配对的收尾定界符；找不到返回 -1 */
function findCloser(text: string, from: number, closer: string): number {
  let index = from;
  while (index <= text.length - closer.length) {
    const next = text.indexOf(closer, index);
    if (next < 0) {
      return -1;
    }
    // 前面是奇数个反斜杠说明这个美元符被转义了，不算定界符
    if (backslashesBefore(text, next) % 2 === 0) {
      return next;
    }
    index = next + 1;
  }
  return -1;
}

/** 把文本切成普通文本与公式片段，按原顺序返回 */
export function splitLatex(text: string): LatexSegment[] {
  const segments: LatexSegment[] = [];
  let plainStart = 0;
  let index = 0;

  const pushPlain = (end: number): void => {
    if (end > plainStart) {
      const chunk = text.slice(plainStart, end);
      segments.push({ source: chunk, text: chunk, math: false, display: false });
    }
  };

  while (index < text.length) {
    if (text[index] !== "$" || backslashesBefore(text, index) % 2 === 1) {
      index += 1;
      continue;
    }
    const display = text[index + 1] === "$";
    const openLength = display ? 2 : 1;
    const closer = display ? "$$" : "$";
    const closeAt = findCloser(text, index + openLength, closer);
    if (closeAt < 0) {
      index += openLength;
      continue;
    }
    const inner = text.slice(index + openLength, closeAt);
    // 空公式（$ $）不当公式，避免把价格之类的写法误伤
    if (inner.trim() === "") {
      index = closeAt + closer.length;
      continue;
    }
    pushPlain(index);
    segments.push({
      source: text.slice(index, closeAt + closer.length),
      text: inner,
      math: true,
      display,
    });
    index = closeAt + closer.length;
    plainStart = index;
  }
  pushPlain(text.length);

  if (segments.length === 0) {
    segments.push({ source: text, text, math: false, display: false });
  }
  return segments;
}

/** 渲染公式成 HTML；渲染失败返回 null，由调用方显示原文 */
export function renderFormula(latex: string, display: boolean): string | null {
  try {
    return katex.renderToString(latex, {
      displayMode: display,
      throwOnError: true,
      strict: false,
      trust: false,
    });
  } catch {
    return null;
  }
}
