// 项目：艾宾浩斯 —— PDF 提取（渲染进程）
// 用 pdf.js 在 Chromium 里解析和渲染，避免引入原生 canvas 依赖。
// 这里只负责把 PDF 变成「视觉行」和页图，标题规则在 lib/pdf-headings.ts。

import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import type { TextLine } from "../../lib/pdf-headings.ts";
import { normalizeLine } from "../../lib/pdf-headings.ts";

// pdf.js 的解析 worker：用 Vite 打包出的 worker，打包后也能在 file:// 下工作
GlobalWorkerOptions.workerPort = new PdfWorker();

/** 打开后的 PDF：文档、页数和释放方法 */
export interface PdfHandle {
  doc: PDFDocumentProxy;
  pageCount: number;
  /** 销毁加载任务与 worker */
  destroy(): Promise<void>;
}

/** 打开 PDF；data 会被 pdf.js 转移，调用方需要保留自己的副本 */
export async function openPdf(data: Uint8Array): Promise<PdfHandle> {
  const task = getDocument({ data });
  const doc = await task.promise;
  return {
    doc,
    pageCount: doc.numPages,
    destroy: () => task.destroy(),
  };
}

/** 一页里的文字片段（pdf.js 的 TextItem 子集） */
interface Piece {
  text: string;
  x: number;
  y: number;
  size: number;
  width: number;
}

/** 把一页的文字片段按基线合并成视觉行 */
function piecesToLines(pieces: Piece[], page: number): TextLine[] {
  if (pieces.length === 0) {
    return [];
  }
  // PDF 原点在左下角：y 越大越靠上
  const sorted = [...pieces].sort((left, right) => {
    if (Math.abs(right.y - left.y) > 0.5) {
      return right.y - left.y;
    }
    return left.x - right.x;
  });

  const lines: TextLine[] = [];
  let group: Piece[] = [];
  let groupY = sorted[0].y;
  let groupSize = sorted[0].size;

  const flush = (): void => {
    if (group.length === 0) {
      return;
    }
    group.sort((left, right) => left.x - right.x);
    let text = "";
    let previousEnd = 0;
    let maxSize = 0;
    for (const piece of group) {
      maxSize = Math.max(maxSize, piece.size);
      if (!text) {
        text = piece.text;
      } else {
        // 片段之间有明显空隙时补一个空格，中文正文通常紧挨着
        const gap = piece.x - previousEnd;
        text += gap > Math.max(piece.size, 1) * 0.3 ? ` ${piece.text}` : piece.text;
      }
      previousEnd = piece.x + piece.width;
    }
    const trimmed = normalizeLine(text);
    if (trimmed) {
      lines.push({ page, text: trimmed, fontSize: Number(maxSize.toFixed(1)) });
    }
    group = [];
  };

  for (const piece of sorted) {
    const tolerance = Math.max(3, Math.max(piece.size, groupSize) * 0.4);
    if (Math.abs(piece.y - groupY) <= tolerance) {
      group.push(piece);
      groupSize = Math.max(groupSize, piece.size);
    } else {
      flush();
      group = [piece];
      groupY = piece.y;
      groupSize = piece.size;
    }
  }
  flush();
  return lines;
}

/** 逐页提取视觉行；onProgress 用于界面显示进度 */
export async function extractLines(
  doc: PDFDocumentProxy,
  onProgress?: (page: number, total: number) => void,
): Promise<TextLine[]> {
  const all: TextLine[] = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    const pieces: Piece[] = [];

    for (const item of content.items) {
      if (!("str" in item)) {
        continue;
      }
      const text = item.str;
      if (!text.trim()) {
        continue;
      }
      const transform = item.transform as number[];
      const x = Number(transform[4]) || 0;
      const y = Number(transform[5]) || 0;
      // 字号的常见算法：取变换矩阵的纵向缩放
      const size = Math.hypot(Number(transform[2]) || 0, Number(transform[3]) || 0) || item.height || 10;
      pieces.push({
        text,
        x,
        y,
        size,
        width: Number(item.width) || 0,
      });
    }

    all.push(...piecesToLines(pieces, pageNumber));
    page.cleanup();
    onProgress?.(pageNumber, doc.numPages);
  }
  return all;
}

/** 把某一页画成 JPEG data URL，宽度约 1100px，够看清公式和图像 */
export async function renderPageJpeg(
  doc: PDFDocumentProxy,
  pageNumber: number,
  maxWidth = 1100,
): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, Math.max(1, maxWidth / base.width));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("无法创建画布");
  }
  await page.render({ canvasContext: context, viewport, background: "#ffffff" }).promise;
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  page.cleanup();
  return dataUrl;
}
