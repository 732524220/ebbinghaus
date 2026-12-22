// 项目：艾宾浩斯 —— MinerU 输出包（zip）读取与页码映射
// MinerU 用 `-f zip` 会把一次解析打成包：markdown.md（图片按路径引用）、
// middle_json.json（每个 block 带 page_idx）、images/。
// Markdown 本身没有页码，而扫描件的识别结果不是 100% 可信（y 会被认成 \gamma），
// 所以要把「每节从原 PDF 第几页开始」取出来，复习时挂上整页截图对照。
// 不碰文件系统，只处理内存里的字节，方便单测。

import { unzipSync } from "fflate";
import type { MarkdownImportResult } from "./markdown-import.ts";

/** 一个解析包拆出来的东西 */
export interface MineruArchive {
  /** 图片已替换成 data URL 的 Markdown，等价于 `-f markdown` 的产物 */
  markdown: string;
  /** middle_json 原文；包里没有就是空串（页码就无从得知） */
  middleJson: string;
  /** 包里带了几张图，界面用来提示 */
  imageCount: number;
}

/** 小标题的起始页 */
export interface PageHeading {
  title: string;
  /** 原 PDF 页码，从 1 开始 */
  page: number;
}

const IMAGE_NAME = /\.(jpe?g|png|webp)$/i;
/** Markdown 里的图片引用：![图注](路径) */
const IMAGE_LINK = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

/** 按扩展名取 MIME，MinerU 只吐 jpg/png */
function mimeOf(name: string): string {
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.webp$/i.test(name)) return "image/webp";
  return "image/jpeg";
}

/** 二进制转 base64；分块处理，避免几十 MB 的图片撑爆参数上限 */
function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** 读一个 MinerU 输出包；找不到 markdown.md 时直接报错 */
export function readMineruArchive(bytes: Uint8Array): MineruArchive {
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  const mdName =
    names.find((name) => /(^|\/)markdown\.md$/i.test(name)) ??
    names.find((name) => name.toLowerCase().endsWith(".md"));
  if (!mdName) {
    throw new Error("压缩包里没有 markdown.md，确认是用 mineru-kit parse -f zip 生成的包");
  }
  const middleName = names.find((name) => /(^|\/)middle_json\.json$/i.test(name));

  // 图片按文件名索引：Markdown 里的路径可能带目录前缀，用文件名兜底
  const images = new Map<string, string>();
  for (const name of names) {
    if (!IMAGE_NAME.test(name)) continue;
    const slash = name.lastIndexOf("/");
    images.set(slash >= 0 ? name.slice(slash + 1) : name, toBase64(files[name]));
  }

  const raw = new TextDecoder().decode(files[mdName]);
  const markdown = raw.replace(IMAGE_LINK, (whole, alt: string, path: string) => {
    // 已经是 data URL 的保持原样（旧版 `-f markdown` 的产物）
    if (path.startsWith("data:")) return whole;
    const baseName = path.slice(path.lastIndexOf("/") + 1);
    const base64 = images.get(baseName);
    if (!base64) return whole;
    return `![${alt}](data:${mimeOf(baseName)};base64,${base64})`;
  });

  return {
    markdown,
    middleJson: middleName ? new TextDecoder().decode(files[middleName]) : "",
    imageCount: images.size,
  };
}

/** 拼出一个 block 的纯文本：content 可能是字符串，也可能是 [{type, content}] */
function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : blockText((part as { content?: unknown })?.content)))
      .join("");
  }
  if (content && typeof content === "object") {
    const inner = (content as { content?: unknown }).content;
    return typeof inner === "string" ? inner : "";
  }
  return "";
}

/** 从 middle_json 取出所有小标题及其页码（MinerU 的 page_idx 从 0 开始） */
export function readPageHeadings(middleJson: string): PageHeading[] {
  if (!middleJson.trim()) return [];
  let doc: { pages?: Array<{ page_idx?: number; blocks?: Array<{ type?: string; content?: unknown }> }> };
  try {
    doc = JSON.parse(middleJson);
  } catch {
    return [];
  }
  const headings: PageHeading[] = [];
  for (const page of doc.pages ?? []) {
    const pageNo = (page.page_idx ?? 0) + 1;
    for (const block of page.blocks ?? []) {
      // 标题类 block：paragraph_title 是小节标题，其余两种是封面/章名
      if (block.type !== "paragraph_title" && block.type !== "title" && block.type !== "doc_title") {
        continue;
      }
      const title = blockText(block.content).trim();
      if (title) headings.push({ title, page: pageNo });
    }
  }
  return headings;
}

/** 比对标题时去掉空白与中英文标点，只留文字和数字 */
function normalizeTitle(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\-—–_·:：.。、,，;；(（)）[\]【】{}"'“”‘’!！?？/\\]/g, "");
}

/**
 * 把页码填进导入结果，返回对上了几个标题。
 * 两边都来自同一次 OCR，文字一致，按文档顺序往后找即可；
 * 章标题被拆成两行时（「第2章」+「知识表达与推理」）用包含关系就能对上。
 */
export function applyHeadingPages(
  result: MarkdownImportResult,
  headings: PageHeading[],
): number {
  const targets: Array<{ title: string; set: (page: number) => void }> = [];
  for (const chapter of result.chapters) {
    targets.push({ title: chapter.title, set: (page) => (chapter.page = page) });
    for (const section of chapter.sections) {
      targets.push({ title: section.title, set: (page) => (section.page = page) });
    }
  }
  const pool = headings
    .map((heading) => ({ norm: normalizeTitle(heading.title), page: heading.page }))
    .filter((heading) => heading.norm.length >= 2);

  let cursor = 0;
  let matched = 0;
  for (const target of targets) {
    const norm = normalizeTitle(target.title);
    if (!norm) continue;
    // 只在后面几项里找：识别偶尔多出/少掉标题，窗口太小会一路错位
    const end = Math.min(cursor + 4, pool.length);
    for (let i = cursor; i < end; i++) {
      const candidate = pool[i].norm;
      if (candidate.includes(norm) || norm.includes(candidate)) {
        target.set(pool[i].page);
        matched += 1;
        cursor = i + 1;
        break;
      }
    }
  }

  // 没对上页码的节退到章首页：目录补出来的 X.1 小节标题在正文里本来就找不到
  for (const chapter of result.chapters) {
    if (chapter.page === 0) continue;
    for (const section of chapter.sections) {
      if (section.page === 0) section.page = chapter.page;
    }
  }
  return matched;
}
