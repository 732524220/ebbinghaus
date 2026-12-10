// 项目：艾宾浩斯 —— 讲义标题识别（纯函数）
// 输入 PDF 提取出的「视觉行」，输出标题列表和每个标题下的正文。
// 规则来自用户的讲义排版：
//   大标题：单独成行、加粗、字号更大、中文数字序号，如「二、函数的基本性质」；
//   小标题：段首「3.单调性：」加粗，冒号后直接接正文，需要按冒号切开。
// 不依赖 pdf.js、不碰文件，方便单测。

/** PDF 里的一行：同一水平线的文字已经拼接完成 */
export interface TextLine {
  /** 页码，从 1 开始 */
  page: number;
  /** 拼接后的整行文字 */
  text: string;
  /** 该行最大字号（pt），用于区分标题和正文 */
  fontSize: number;
}

/** 自动识别出的标题 */
export interface DetectedHeading {
  /** 1 = 大标题，2 = 小标题 */
  level: 1 | 2;
  /** 规范化标题，如「二、函数的基本性质」「3.单调性」 */
  title: string;
  /** 起始页码 */
  page: number;
  /** 在过滤后行数组中的下标 */
  lineIndex: number;
  /** 小标题冒号后同一行的正文；大标题为空 */
  inline: string;
}

/** 分析结果：过滤噪声后的行 + 标题 */
export interface AnalyzeResult {
  lines: TextLine[];
  headings: DetectedHeading[];
}

/** 人工修正后的标题（界面里可以改标题、改层级、删除、补录） */
export interface OutlineHeading {
  level: 1 | 2;
  title: string;
  page: number;
  lineIndex: number;
  inline?: string;
}

/** 切分好的一个单元 */
export interface HeadingUnit {
  level: 1 | 2;
  title: string;
  /** 所属大标题；自身是大标题时等于 title */
  chapter: string;
  /** 大标题 > 小标题 */
  path: string;
  page: number;
  lineIndex: number;
  /** 该标题下的正文 */
  content: string;
}

// 大标题的两种写法：中文数字 + 顿号，或「第 X 章 / 节」
const LEVEL1_NUMERAL = /^([一二三四五六七八九十百零]{1,4})\s*[、.．]\s*(.+)$/;
const LEVEL1_CHAPTER = /^(第\s*[一二三四五六七八九十百零\d]{1,4}\s*[章节篇])\s*(.*)$/;
// 小标题：数字编号 + 标题 + 冒号，冒号后是同一行的正文
const LEVEL2 = /^(\d{1,2})\s*[.．、]\s*([^：:]{1,16})[：:]\s*(.*)$/;
// 标题里出现这些符号说明更像正文或公式，不是标题
const NOT_TITLE = /[，。；！？,;!?=<>≤≥∫∑∞]/;
// 页码、页脚
const PAGE_NUMBER = /^[-–—\s]*\d{1,4}[-–—\s]*$/;
const PAGE_LABEL = /^第\s*\d+\s*页(\s*共\s*\d+\s*页)?$/;

/** 去掉不间断空格、全角空格，压缩连续空白 */
export function normalizeLine(text: string): string {
  return text.replace(/[\u00a0\u3000]/g, " ").replace(/\s+/g, " ").trim();
}

/** 去掉行尾页码，例如「第一章 函数 5」「第一章 函数 · 5」 */
function stripTrailingPageNumber(text: string): string {
  return text.replace(/[\s·•|/\-–—]+\d{1,3}\s*$/, "").trim();
}

/** 同一行的去空白签名，用来识别每页重复的水印和页眉 */
function signature(text: string): string {
  return stripTrailingPageNumber(text).replace(/\s+/g, "");
}

/** 是不是页码 / 页脚 */
function isPageChrome(text: string): boolean {
  return PAGE_NUMBER.test(text) || PAGE_LABEL.test(text);
}

/** 识别大标题；不是则返回 null */
export function matchLevel1(text: string): { title: string } | null {
  const numeral = LEVEL1_NUMERAL.exec(text);
  if (numeral) {
    const rest = stripTrailingPageNumber(numeral[2]);
    if (!rest || NOT_TITLE.test(rest) || rest.length > 28) {
      return null;
    }
    return { title: `${numeral[1]}、${rest}` };
  }

  const chapter = LEVEL1_CHAPTER.exec(text);
  if (chapter) {
    const rest = stripTrailingPageNumber(chapter[2]);
    if (rest.length > 28 || NOT_TITLE.test(rest)) {
      return null;
    }
    return { title: rest ? `${chapter[1]} ${rest}` : chapter[1] };
  }

  return null;
}

/** 识别小标题并切出冒号后的正文；不是则返回 null */
export function matchLevel2(text: string): { title: string; inline: string } | null {
  const match = LEVEL2.exec(text);
  if (!match) {
    return null;
  }
  // 标题必须足够短，且不能像一句话或公式
  const inlineTitle = match[2].trim();
  if (!inlineTitle || inlineTitle.length > 14 || NOT_TITLE.test(inlineTitle)) {
    return null;
  }
  return {
    title: `${match[1]}.${inlineTitle}`,
    inline: match[3].trim(),
  };
}

/** 带权重的字号中位数：长行更能代表正文字号 */
function bodyFontSize(lines: TextLine[]): number {
  const samples: number[] = [];
  for (const line of lines) {
    if (line.fontSize <= 0) {
      continue;
    }
    // 长行最多计 20 票，避免超长段落完全压过标题行
    const weight = Math.min(20, Math.max(1, Math.floor(line.text.length / 4)));
    for (let i = 0; i < weight; i += 1) {
      samples.push(line.fontSize);
    }
  }
  if (samples.length === 0) {
    return 0;
  }
  samples.sort((left, right) => left - right);
  return samples[Math.floor(samples.length / 2)];
}

/**
 * 过滤每页重复出现的水印 / 页眉，并识别标题。
 * 重复出现的大标题只保留第一次，其余当页眉丢掉。
 */
export function analyzeLines(rawLines: TextLine[]): AnalyzeResult {
  const pageCount = new Set(rawLines.map((line) => line.page)).size || 1;
  const pagesBySignature = new Map<string, Set<number>>();
  for (const line of rawLines) {
    const sig = signature(normalizeLine(line.text));
    if (!sig) {
      continue;
    }
    const pages = pagesBySignature.get(sig) ?? new Set<number>();
    pages.add(line.page);
    pagesBySignature.set(sig, pages);
  }

  // 出现页数达到 30%（至少 3 页）且很短的，视为水印或页眉；
  // 跳过「解：」「注：」这类以冒号结尾的正文引导词，避免误删
  const repeated = new Set<string>();
  const threshold = Math.max(3, Math.ceil(pageCount * 0.3));
  for (const [sig, pages] of pagesBySignature) {
    if (sig.length >= 5 && sig.length <= 30 && pages.size >= threshold && !/[：:]$/.test(sig)) {
      repeated.add(sig);
    }
  }

  const lines: TextLine[] = [];
  const seenLevel1Titles = new Set<string>();
  // 先用全部正常行估一个正文字号，用来挡掉超大水印
  const preliminary = bodyFontSize(
    rawLines
      .map((line) => ({ ...line, text: normalizeLine(line.text) }))
      .filter((line) => line.text && !isPageChrome(line.text)),
  );
  for (const raw of rawLines) {
    const text = normalizeLine(raw.text);
    if (!text || isPageChrome(text)) {
      continue;
    }

    // 字号超过正文 2.5 倍、又不是标题的，基本可以断定是水印或装饰字
    if (preliminary > 0 && raw.fontSize >= preliminary * 2.5) {
      if (!matchLevel1(text) && !matchLevel2(text)) {
        continue;
      }
    }

    const sig = signature(text);
    const level1 = matchLevel1(text);
    if (level1) {
      // 同一章的标题常在每页页眉重复；按标题去重，只保留第一次，
      // 不管它出现在多少页，也不管后面有没有跟页码
      const titleKey = stripTrailingPageNumber(level1.title).replace(/\s+/g, "");
      if (seenLevel1Titles.has(titleKey)) {
        continue;
      }
      seenLevel1Titles.add(titleKey);
    } else if (repeated.has(sig)) {
      // 非标题的重复行（水印、页眉）直接丢掉
      continue;
    }

    lines.push({ page: raw.page, text, fontSize: raw.fontSize });
  }

  // 正文行抽出来算字号，避免标题字号把基准抬高
  const size = bodyFontSize(lines);

  const headings: DetectedHeading[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const level1 = matchLevel1(line.text);
    if (level1) {
      // 字号明显更大，或者标题很短，二者满足其一即可
      if (size === 0 || line.fontSize >= size * 1.12 || level1.title.length <= 20) {
        headings.push({
          level: 1,
          title: level1.title,
          page: line.page,
          lineIndex,
          inline: "",
        });
        continue;
      }
    }

    const level2 = matchLevel2(line.text);
    if (level2) {
      headings.push({
        level: 2,
        title: level2.title,
        page: line.page,
        lineIndex,
        inline: level2.inline,
      });
    }
  }

  return { lines, headings };
}

/**
 * 按标题切分正文。标题是分界点：每个标题的正文从它的下一行开始，
 * 到下一个标题的前一行结束；小标题冒号后同一行的文字也算正文。
 */
export function buildUnits(lines: TextLine[], headings: OutlineHeading[]): HeadingUnit[] {
  const sorted = [...headings].sort((left, right) => left.lineIndex - right.lineIndex);
  let chapter = "";
  const units: HeadingUnit[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const heading = sorted[i];
    if (heading.level === 2 && !chapter) {
      // 还没有大标题时，用第一份讲义兜底
      chapter = "未分章";
    }
    if (heading.level === 1) {
      chapter = heading.title;
    }
    const end = sorted[i + 1]?.lineIndex ?? lines.length;
    const parts: string[] = [];
    if (heading.level === 2 && heading.inline) {
      parts.push(heading.inline);
    }
    for (let index = heading.lineIndex + 1; index < end; index += 1) {
      const text = normalizeLine(lines[index]?.text ?? "");
      if (text) {
        parts.push(text);
      }
    }

    units.push({
      level: heading.level,
      title: heading.title,
      chapter: heading.level === 1 ? heading.title : chapter,
      path: heading.level === 1 ? heading.title : `${chapter} > ${heading.title}`,
      page: heading.page,
      lineIndex: heading.lineIndex,
      content: parts.join("\n").trim(),
    });
  }

  return units;
}
