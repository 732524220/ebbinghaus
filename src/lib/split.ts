// 把一段讲义正文按句子切成若干张小卡（纯函数）
// 讲义正文是按视觉行拼起来的，换行不可靠，所以这里只按句末标点和长度切。

/** 一张卡最多容纳的字符数 */
export const SPLIT_MAX_CHARS = 400;
/** 少于这个长度的卡会和相邻卡合并，避免出现一句话的碎卡 */
export const SPLIT_MIN_CHARS = 120;

/** 按句末标点切句；标点留在句尾，换行也当作断点 */
function toSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？；.!?;])\s*|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** 单句超长时硬切，避免一张卡塞进整页 */
function hardCut(sentence: string, limit: number): string[] {
  const parts: string[] = [];
  for (let start = 0; start < sentence.length; start += limit) {
    parts.push(sentence.slice(start, start + limit));
  }
  return parts;
}

/**
 * 把正文切成若干张卡。
 * - 按句号、问号、分号断句，再贪心合并到不超过 maxChars
 * - 短于 minChars 的卡并入相邻卡
 */
export function splitCards(
  content: string,
  maxChars = SPLIT_MAX_CHARS,
  minChars = SPLIT_MIN_CHARS,
): string[] {
  const text = content.replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]+/g, " ").trim();
  if (!text) {
    return [];
  }
  if (text.length <= maxChars) {
    return [text];
  }

  const cards: string[] = [];
  let buffer = "";
  const flush = (): void => {
    if (buffer) {
      cards.push(buffer);
      buffer = "";
    }
  };

  for (const sentence of toSentences(text)) {
    for (const piece of sentence.length > maxChars ? hardCut(sentence, maxChars) : [sentence]) {
      if (!buffer) {
        buffer = piece;
      } else if (buffer.length + piece.length <= maxChars) {
        buffer += piece;
      } else {
        flush();
        buffer = piece;
      }
    }
  }
  flush();

  // 过短的卡和后面的卡合并，最多放宽到 1.6 倍上限，防止越并越大
  const merged: string[] = [];
  for (const card of cards) {
    const lastIndex = merged.length - 1;
    if (
      lastIndex >= 0 &&
      merged[lastIndex].length < minChars &&
      merged[lastIndex].length + card.length <= maxChars * 1.6
    ) {
      merged[lastIndex] += card;
    } else {
      merged.push(card);
    }
  }
  return merged;
}

/** 用首句当题面：太长时截断，太短时保留原样 */
export function leadSentence(text: string, limit = 60): string {
  const first = toSentences(text)[0] ?? text.trim();
  return first.length > limit ? `${first.slice(0, limit)}…` : first;
}
