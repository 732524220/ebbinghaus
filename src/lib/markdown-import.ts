// 项目：艾宾浩斯 —— Markdown 讲义导入（纯函数）
// 输入 MinerU 这类版面分析工具产出的 Markdown，输出「章 → 节 → 卡片」结构。
// 规则来自 355 页扫描件的实测结论（见 MEMORY.md「扫描版 PDF 的识别」）：
//   1. 前置内容（封面/版权页/前言）与目录区要整段丢弃，但目录要先解析成「章号 → 章名」表；
//   2. 章标题常被拆成两行（「# 第2章」+「# 知识表达与推理」），要合并；
//   3. 第 8、9 章丢了章号，用目录表回填；第 5 章章首的英文引语被误识别成章标题，要降级为正文；
//   4. 表格与整段公式必须整块成卡，按句号切会把 LaTeX 数组或表格结构切坏；
//   5. y 会被系统性识别成 \gamma，这里只标出可疑位置，改不改由人决定。
// 不碰文件、不依赖 Electron，方便单测与后续移植。

/** 一张卡片：正文 + 块类型 + 可疑公式数 */
export interface MarkdownCard {
  /** 卡片正文，保留 Markdown 与 LaTeX 原文 */
  text: string;
  /** 块类型：普通正文、整段公式、表格、图片 */
  kind: "text" | "formula" | "table" | "image";
  /** 可疑的 \gamma 处数；很可能原文是 y，需要人工确认 */
  suspiciousGamma: number;
}

/** 一节：标题 + 该节切出的卡片 */
export interface MarkdownSection {
  title: string;
  cards: MarkdownCard[];
  /** 本节包含的图片序号（对应 importMarkdown 返回的 images 数组，从 1 开始） */
  images: number[];
  /** 本节在原 PDF 里的起始页（从 1 开始）；0 表示没拿到页码 */
  page: number;
}

/** 一章：标题 + 章节点直属卡片（X.1 小节标题常丢，内容会落在这里）+ 各节 */
export interface MarkdownChapter {
  title: string;
  /** 标题是否由规则推断补全（章号是猜的） */
  inferred: boolean;
  cards: MarkdownCard[];
  sections: MarkdownSection[];
  /** 章节点直属卡片里包含的图片序号 */
  images: number[];
  /** 本章在原 PDF 里的起始页（从 1 开始）；0 表示没拿到页码 */
  page: number;
}

/** 导入结果 */
export interface MarkdownImportResult {
  chapters: MarkdownChapter[];
  /** 从 base64 里抽出来的图片 data URL，卡片正文只留「[[图片 n]]」占位 */
  images: string[];
  stats: {
    /** 丢弃的前置 + 目录行数 */
    droppedLines: number;
    /** 合并的拆开章标题数 */
    mergedTitles: number;
    /** 靠目录补回章号的章数 */
    inferredChapters: number;
    /** 被降级成正文的伪一级标题数 */
    demotedTitles: number;
    chapters: number;
    sections: number;
    cards: number;
    suspiciousGamma: number;
  };
}

/** 交给主进程建讲义用的标题草稿，字段与现有 PDF/Word 导入保持一致 */
export interface MarkdownHeadingDraft {
  level: 1 | 2;
  title: string;
  chapter: string;
  path: string;
  page: number;
  lineIndex: number;
  inline: string;
  /** 图片序号，1 对应 importMarkdown 返回的 images[0] */
  images: number[];
  content: string;
}

/** 单卡最大字数，与复习「分段」题的规则保持一致 */
const CARD_MAX = 400;
/** 低于此字数的卡并入相邻卡，避免出现只剩一条图注的碎片卡 */
const CARD_MIN = 120;
/** 判断 \gamma 上下文时向两侧看的字符数 */
const GREEK_CTX = 60;

/** 章标题：第N章 / 附录 / 模块 */
const CHAPTER_LIKE = /^(第\s*\d+\s*章|附\s*录|模\s*块)/;
/** 目录里的章条，形如「- 第2章 知识表达与推理 21」 */
const TOC_CHAPTER = /^-\s*第\s*(\d+)\s*章\s*(.+?)\s*\d{1,3}$/;
/** 节号，形如「## 4.2.1 经验风险与期望风险」 */
const SECTION_NO = /^#{2,3}\s*(\d+)\.\d+/;
/** 图片：MinerU 会把插图内联成 base64 */
const INLINE_IMAGE = /!\[[^\]]*\]\(data:image\/[a-z]+;base64,[^)]+\)/g;

/** 小于这个字节数的图基本是二维码、图标，丢掉以免占用「每节第一张」的位置 */
const MIN_IMAGE_BYTES = 30 * 1024;

/** 按空行切成段落块，丢掉空白行 */
function toBlocks(md: string): { blocks: string[]; images: string[] } {
  const images: string[] = [];
  // 先把 base64 图片抽出来换成占位符，避免几十 MB 的字符串参与后续切分
  const replaced = md.replace(INLINE_IMAGE, (whole) => {
    const dataUrl = whole.slice(whole.indexOf("(") + 1, -1);
    // base64 每 4 个字符还原 3 字节，够判断大小即可
    const bytes = Math.floor(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);
    if (bytes < MIN_IMAGE_BYTES) {
      return "";
    }
    images.push(dataUrl);
    return `[[图片 ${images.length}]]`;
  });
  const blocks = replaced
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  // 连续的「|」行属于同一张 Markdown 表格，合成一个块，否则表头和分隔行会被拆散
  const merged: string[] = [];
  for (const line of blocks) {
    const last = merged[merged.length - 1];
    if (line.startsWith("|") && last !== undefined && last.startsWith("|")) {
      merged[merged.length - 1] = `${last}\n${line}`;
      continue;
    }
    merged.push(line);
  }
  return { blocks: merged, images };
}

/** 判断一行是不是目录项：以「- 」开头，或「标题 + 页码」结尾 */
function isTocLine(line: string): boolean {
  if (line.startsWith("- ")) return true;
  return /^(\d+(\.\d+)*|第\s*\d+\s*章)\s*\S.*\s\d{1,3}$/.test(line);
}

/** 丢弃前置内容与目录区，同时把目录解析成「章号 → 章名」与「章号 → 首节标题」两张表 */
function stripFrontMatter(
  lines: string[],
): {
  body: string[];
  tocChapters: Map<number, string>;
  tocFirstSections: Map<number, string>;
  dropped: number;
} {
  const tocChapters = new Map<number, string>();
  // 每章第一个小节的标题：正文里经常整行丢失，只能在目录里找到
  const tocFirstSections = new Map<number, string>();

  // 找「目录」标题的位置
  let tocStart = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^#{1,3}\s*目\s*录$/.test(lines[i])) {
      tocStart = i;
      break;
    }
  }

  // 正文起点 = 目录之后第一个「第N章」标题；没有目录时从头找
  let bodyStart = -1;
  const from = tocStart >= 0 ? tocStart : 0;
  for (let i = from; i < lines.length; i++) {
    if (/^#{1,3}\s*第\s*\d+\s*章/.test(lines[i])) {
      bodyStart = i;
      break;
    }
  }
  if (bodyStart < 0) {
    return { body: lines, tocChapters, tocFirstSections, dropped: 0 };
  }

  // 目录区里的章条先收进表，再整段丢弃
  for (let i = 0; i < bodyStart; i++) {
    const m = lines[i].match(TOC_CHAPTER);
    if (m) tocChapters.set(Number(m[1]), m[2].trim());

    // 「- 1.1 人工智能的起源 3」这类条目，只取每章的第一个小节
    const sec = lines[i].match(/^-\s*(\d+)\.1\s+(.+?)\s*\d{1,3}$/);
    if (sec) {
      const chapterNo = Number(sec[1]);
      if (!tocFirstSections.has(chapterNo)) {
        tocFirstSections.set(chapterNo, `${chapterNo}.1 ${sec[2].trim()}`);
      }
    }
  }
  return { body: lines.slice(bodyStart), tocChapters, tocFirstSections, dropped: bodyStart };
}

/** 合并被拆成两行的章标题：「# 第2章」+「# 知识表达与推理」 */
function mergeSplitTitles(lines: string[]): { lines: string[]; merged: number } {
  const out: string[] = [];
  let merged = 0;
  let i = 0;
  while (i < lines.length) {
    const m = lines[i].match(/^(#{1,3})\s*第\s*(\d+)\s*章\s*$/);
    if (m && i + 1 < lines.length) {
      const next = lines[i + 1].match(/^(#{1,3})\s*(\S.*)$/);
      // 下一行必须是同级标题，且本身不是另一个「第N章」
      if (next && next[1].length === m[1].length && !CHAPTER_LIKE.test(next[2])) {
        out.push(`${m[1]} 第${m[2]}章 ${next[2].trim()}`);
        merged += 1;
        i += 2;
        continue;
      }
    }
    out.push(lines[i]);
    i += 1;
  }
  return { lines: out, merged };
}

/** 给丢了章号的一级标题补章号，补不上的降级为正文 */
function normalizeChapters(
  lines: string[],
  tocChapters: Map<number, string>,
): { lines: string[]; inferred: number; demoted: number } {
  const nameToNum = new Map<string, number>();
  for (const [num, name] of tocChapters) nameToNum.set(name, num);

  const out: string[] = [];
  let inferred = 0;
  let demoted = 0;
  let prevNum = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h1 = line.match(/^#\s+(\S.*)$/);
    if (!h1) {
      const numLine = line.match(/^#\s*第\s*(\d+)\s*章/);
      if (numLine) prevNum = Number(numLine[1]);
      out.push(line);
      continue;
    }

    const title = h1[1].trim();
    if (CHAPTER_LIKE.test(title)) {
      out.push(line);
      continue;
    }

    // ① 目录精确匹配：最可靠，目录本身写着完整章名
    const byToc = nameToNum.get(title);
    if (byToc !== undefined) {
      out.push(`# 第${byToc}章 ${title}~inferred~`);
      inferred += 1;
      prevNum = byToc;
      continue;
    }

    // ② 退回节号推断：往后找第一个「## X.Y」，X 就是它所属的章
    let secChapter = -1;
    for (let j = i + 1; j < Math.min(i + 60, lines.length); j++) {
      const sm = lines[j].match(SECTION_NO);
      if (sm) {
        secChapter = Number(sm[1]);
        break;
      }
    }

    if (secChapter === prevNum + 1) {
      out.push(`# 第${secChapter}章 ${title}~inferred~`);
      inferred += 1;
      prevNum = secChapter;
    } else {
      // 既不在目录、节号又对不上 → 是引语之类的伪标题，降级为正文但内容保留
      out.push(title);
      demoted += 1;
    }
  }
  return { lines: out, inferred, demoted };
}

/** 统计一段文字里可疑的 \gamma：上下文没有 \alpha/\beta 时，很可能原文是 y */
function countSuspiciousGamma(text: string): number {
  let count = 0;
  for (const m of text.matchAll(/\\gamma/g)) {
    const at = m.index ?? 0;
    const ctx = text.slice(Math.max(0, at - GREEK_CTX), at + GREEK_CTX);
    // 命题逻辑章节里 α∧β∧γ 连用，那种 γ 是真的，跳过
    if (!ctx.includes("\\alpha") && !ctx.includes("\\beta")) count += 1;
  }
  return count;
}

/** 判断一个块的类型 */
function kindOf(block: string): MarkdownCard["kind"] {
  if (block.startsWith("[[图片 ")) return "image";
  if (block.startsWith("$$") || block.startsWith("\\[")) return "formula";
  if (block.startsWith("<table") || block.startsWith("|")) return "table";
  return "text";
}

/** 把长段落按句号切成不超过上限的几段；没有句号可切时整块返回 */
function splitLongText(text: string): string[] {
  if (text.length <= CARD_MAX) return [text];
  const parts: string[] = [];
  let buf = "";
  // 按中文句末标点切，保留标点
  for (const sentence of text.split(/(?<=[。！？；])/)) {
    if (!sentence) continue;
    if ((buf + sentence).length <= CARD_MAX) {
      buf += sentence;
    } else {
      if (buf) parts.push(buf);
      buf = sentence;
    }
  }
  if (buf) parts.push(buf);
  return parts.length > 0 ? parts : [text];
}

/** 把一节正文打包成卡片：<=400 字、短于 120 字并邻、表格与公式整块 */
function packCards(blocks: string[]): MarkdownCard[] {
  const texts: string[] = [];
  for (const block of blocks) {
    const kind = kindOf(block);
    // 图片还没落盘，占位符留在正文里会变成复习时的噪音，先跳过
    // 图片本身仍保留在 images 数组，等接入落盘后再按节挂回去
    if (kind === "image") continue;
    // 表格与整段公式整块成卡，切开会破坏结构
    if (kind === "table" || kind === "formula") {
      texts.push(block);
      continue;
    }
    texts.push(...splitLongText(block));
  }

  // 先按上限拼，再处理过短的碎片卡；表格与公式单独成卡，方便只挖公式那一段
  const packed: string[] = [];
  let buf = "";
  for (const text of texts) {
    const kind = kindOf(text);
    if (kind === "table" || kind === "formula") {
      if (buf) {
        packed.push(buf);
        buf = "";
      }
      packed.push(text);
      continue;
    }
    if (!buf) {
      buf = text;
    } else if ((buf + "\n" + text).length <= CARD_MAX) {
      buf += "\n" + text;
    } else {
      packed.push(buf);
      buf = text;
    }
  }
  if (buf) packed.push(buf);

  // 短卡并入前一张；第一张太短就并入后一张。表格与公式即使短也保持独立
  const merged: string[] = [];
  for (let i = 0; i < packed.length; i++) {
    const current = packed[i];
    const kind = kindOf(current);
    if (kind !== "text" || current.length >= CARD_MIN) {
      merged.push(current);
      continue;
    }
    if (merged.length > 0 && kindOf(merged[merged.length - 1]) === "text") {
      merged[merged.length - 1] += "\n" + current;
    } else if (i + 1 < packed.length && kindOf(packed[i + 1]) === "text") {
      // 只能并入正文卡；并入公式或表格卡会把两种类型搅在一起
      packed[i + 1] = current + "\n" + packed[i + 1];
    } else {
      merged.push(current);
    }
  }

  return merged.map((text) => ({
    text,
    kind: kindOf(text),
    suspiciousGamma: countSuspiciousGamma(text),
  }));
}

/** 把导入结果摊平成标题草稿，交给 sources:create 建讲义 */
export function toHeadingDrafts(result: MarkdownImportResult): MarkdownHeadingDraft[] {
  const drafts: MarkdownHeadingDraft[] = [];
  let lineIndex = 0;
  // 卡片之间空一行，复习时还原成段落
  const joinCards = (cards: MarkdownCard[]): string =>
    cards.map((card) => card.text).join("\n\n");

  // 单节正文超过这个字数就拆成多个标题；实测最长一节有 12309 字，整节做成条目没法复习
  const DRAFT_MAX = 800;

  // 按卡片边界累积，一组的字数接近上限就断开
  const groupCards = (cards: MarkdownCard[]): MarkdownCard[][] => {
    const groups: MarkdownCard[][] = [];
    let current: MarkdownCard[] = [];
    let length = 0;
    for (const card of cards) {
      if (current.length > 0 && length + card.text.length > DRAFT_MAX) {
        groups.push(current);
        current = [];
        length = 0;
      }
      current.push(card);
      length += card.text.length + 2;
    }
    if (current.length > 0) groups.push(current);
    // 尾部只剩几十字会变成一张没意义的碎片卡，并回前一组
    if (groups.length > 1) {
      const last = groups[groups.length - 1];
      const lastLength = last.reduce((sum, card) => sum + card.text.length + 2, 0);
      if (lastLength < 300) {
        groups[groups.length - 2].push(...last);
        groups.pop();
      }
    }
    return groups;
  };

  // 一章拆成多组时，标题后面标上「(1/3)」，方便用户对齐原书目录
  const pushGrouped = (
    level: 1 | 2,
    title: string,
    chapter: string,
    cards: MarkdownCard[],
    images: number[],
    page: number,
  ): void => {
    // 章节点是容器，不拆分；只有节会被切成多段
    const groups = level === 1 ? (cards.length > 0 ? [cards] : []) : groupCards(cards);
    if (groups.length === 0) {
      drafts.push({
        level,
        title,
        chapter,
        path: level === 1 ? title : `${chapter} > ${title}`,
        page,
        lineIndex: lineIndex++,
        inline: "",
        images,
        content: "",
      });
      return;
    }
    groups.forEach((group, index) => {
      const suffix = groups.length > 1 ? `（${index + 1}/${groups.length}）` : "";
      const partTitle = `${title}${suffix}`;
      drafts.push({
        level,
        title: partTitle,
        chapter,
        path: level === 1 ? partTitle : `${chapter} > ${partTitle}`,
        // 页码来自 middle_json，没拿到时是 0，复习时不显示「第 N 页」
        page,
        lineIndex: lineIndex++,
        inline: "",
        // 图片统一挂在第一段，后续落盘时按头条目取第一张
        images: index === 0 ? images : [],
        content: joinCards(group),
      });
    });
  };

  for (const chapter of result.chapters) {
    pushGrouped(1, chapter.title, chapter.title, chapter.cards, chapter.images, chapter.page);
    for (const section of chapter.sections) {
      pushGrouped(2, section.title, chapter.title, section.cards, section.images, section.page);
    }
  }
  return drafts;
}

/** 从一组正文块里找出图片占位符的序号，对应 importMarkdown 返回的 images 数组 */
function imageIndexes(blocks: string[]): number[] {
  const result: number[] = [];
  for (const block of blocks) {
    for (const m of block.matchAll(/\[\[图片 (\d+)\]\]/g)) {
      result.push(Number(m[1]));
    }
  }
  return result;
}

/** 主入口：Markdown 原文 → 章 / 节 / 卡片 */
export function importMarkdown(md: string): MarkdownImportResult {
  const { blocks, images } = toBlocks(md);
  const stripped = stripFrontMatter(blocks);
  const mergedTitles = mergeSplitTitles(stripped.body);
  const normalized = normalizeChapters(mergedTitles.lines, stripped.tocChapters);

  const chapters: MarkdownChapter[] = [];
  let currentChapter: MarkdownChapter | null = null;
  let currentSection: MarkdownSection | null = null;
  let buf: string[] = [];

  // 收尾：把缓冲里的正文切成卡片，挂到当前节；没有节就挂到章节点
  const finishSection = (): void => {
    if (!currentChapter || buf.length === 0) return;
    const packed = packCards(buf);
    const indexes = imageIndexes(buf);
    if (currentSection) {
      currentSection.cards = packed;
      currentSection.images = indexes;
    } else {
      currentChapter.cards = packed;
      currentChapter.images = indexes;
    }
    buf = [];
  };

  for (const line of normalized.lines) {
    const h = line.match(/^(#{1,6})\s+(\S.*)$/);
    if (h) {
      const level = h[1].length;
      const rawTitle = h[2];
      const inferred = rawTitle.includes("~inferred~");
      const title = rawTitle.replace("~inferred~", "").trim();

      if (level === 1) {
        finishSection();
        if (currentChapter) chapters.push(currentChapter);
        currentChapter = { title, inferred, cards: [], sections: [], images: [], page: 0 };
        currentSection = null;
        continue;
      }

      if (level === 2) {
        if (!currentChapter) {
          // 书的第一章就是 ## 级（第1章 绪论），升级成章
          currentChapter = { title, inferred, cards: [], sections: [], images: [], page: 0 };
          currentSection = null;
          continue;
        }
        finishSection();
        currentSection = { title, cards: [], images: [], page: 0 };
        currentChapter.sections.push(currentSection);
        continue;
      }
      // 3 级及以下当正文处理
    }

    buf.push(line);
  }

  finishSection();
  if (currentChapter) chapters.push(currentChapter);

  // 每章第一个小节（1.1、2.1）的标题在正文里常整行丢失，整节内容会落进章节点，
  // 实测第 2 章的章节点堆到 5 万字。用目录里的 X.1 标题把它还原成独立一节
  for (const chapter of chapters) {
    if (chapter.cards.length === 0) continue;
    const num = chapter.title.match(/第\s*(\d+)\s*章/);
    if (!num) continue;
    const firstSection = stripped.tocFirstSections.get(Number(num[1]));
    if (!firstSection) continue;
    chapter.sections.unshift({
      title: firstSection,
      cards: chapter.cards,
      images: chapter.images,
      // 这一节是从目录补出来的，正文起点就在章首页附近
      page: chapter.page,
    });
    chapter.cards = [];
    chapter.images = [];
  }

  // 统计直接从结果里数，避免边算边漏
  let sectionCount = 0;
  let cardCount = 0;
  let gammaCount = 0;
  for (const chapter of chapters) {
    for (const card of chapter.cards) {
      cardCount += 1;
      gammaCount += card.suspiciousGamma;
    }
    sectionCount += chapter.sections.length;
    for (const section of chapter.sections) {
      for (const card of section.cards) {
        cardCount += 1;
        gammaCount += card.suspiciousGamma;
      }
    }
  }

  return {
    chapters,
    images,
    stats: {
      droppedLines: stripped.dropped,
      mergedTitles: mergedTitles.merged,
      inferredChapters: normalized.inferred,
      demotedTitles: normalized.demoted,
      chapters: chapters.length,
      sections: sectionCount,
      cards: cardCount,
      suspiciousGamma: gammaCount,
    },
  };
}
