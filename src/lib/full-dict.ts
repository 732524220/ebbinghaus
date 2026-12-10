// 项目：艾宾浩斯 —— 全量词库查询
// 全量词库是 TAB 分隔、按 ASCII 升序排列的文本，放在主进程内存里做二分查找。
// 这样 58MB 的词库不用进渲染层，启动和常用查词都不受影响。

import type { WordEntry } from "./types.ts";

/** 在已排序的词库缓冲区里查找；找不到返回 null */
export function lookupFullDictionary(buffer: Buffer, term: string): WordEntry | null {
  const word = term.trim().toLowerCase();
  if (!word || buffer.length === 0) {
    return null;
  }

  let low = 0;
  let high = buffer.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    // mid 可能正好落在换行符上，往后挪一格再取整行
    const probe = buffer[mid] === 0x0a && mid + 1 < buffer.length ? mid + 1 : mid;
    const start = probe === 0 ? 0 : buffer.lastIndexOf(0x0a, probe - 1) + 1;
    const lineEnd = buffer.indexOf(0x0a, probe);
    const end = lineEnd === -1 ? buffer.length : lineEnd;
    const line = buffer.toString("utf8", start, end);
    const tab = line.indexOf("\t");
    const lineWord = tab === -1 ? line : line.slice(0, tab);

    if (lineWord === word) {
      const fields = line.split("\t");
      return {
        word: fields[0],
        phonetic: fields[1] ?? "",
        translation: fields[2] ?? "",
        pos: fields[3] ?? "",
        freq: Number(fields[4]) || 0,
      };
    }

    if (lineWord < word) {
      low = Math.max(end + 1, mid + 1);
    } else {
      high = Math.min(start - 1, mid - 1);
    }
  }
  return null;
}
