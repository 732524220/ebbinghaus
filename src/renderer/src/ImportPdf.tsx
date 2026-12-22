// 讲义窗：导入 PDF / Word / Markdown、核对/修正标题、勾选本次学习范围并加入复习
import { useEffect, useMemo, useRef, useState } from "react";
import type { Heading, Source } from "../../lib/types.ts";
import {
  analyzeLines,
  buildUnits,
  type HeadingUnit,
  type OutlineHeading,
  type TextLine,
} from "../../lib/pdf-headings.ts";
import { extractLines, openPdf, renderPageJpeg, type PdfHandle } from "./pdf.ts";
import { parseDocxFile } from "./docx.ts";
import { importMarkdown, toHeadingDrafts } from "../../lib/markdown-import.ts";
import {
  applyHeadingPages,
  readMineruArchive,
  readPageHeadings,
} from "../../lib/mineru-archive.ts";
import { PageAnnotator } from "./PageAnnotator";
import { DEFAULT_CATEGORY, todayKey } from "../../lib/scheduler.ts";
import { planChunks, type AiQuestion, type AiQuestionType } from "../../lib/ai.ts";
import { checkAiQuestion, checksPassed, type AiCheck } from "../../lib/ai-check.ts";
import { leadSentence, splitCards } from "../../lib/split.ts";

/** 界面上可编辑的标题 */
interface DraftHeading {
  id: string;
  level: 1 | 2;
  title: string;
  page: number;
  lineIndex: number;
  inline: string;
  /** PDF 重新解析失败时，保存沿用原正文 */
  content: string;
}

const EMPTY_MANUAL = { title: "", page: 1, level: 2 as 1 | 2 };

function toDraft(heading: Heading): DraftHeading {
  return {
    id: heading.id,
    level: heading.level,
    title: heading.title,
    page: heading.page,
    lineIndex: heading.lineIndex,
    inline: heading.inline,
    content: heading.content,
  };
}

export function ImportPdf() {
  const [sources, setSources] = useState<Source[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<DraftHeading[]>([]);
  const [lines, setLines] = useState<TextLine[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [unsaved, setUnsaved] = useState(false);
  // 「如何获得 .md」引导弹层：扫描版 PDF 需要先在本地用 MinerU 转成 Markdown
  const [showMdHelp, setShowMdHelp] = useState(false);
  const [learnedOn, setLearnedOn] = useState(() => todayKey());
  const [manual, setManual] = useState(EMPTY_MANUAL);
  // Markdown 讲义绑定原 PDF 后才有整页截图；存文件名只用于界面提示
  const [boundPdf, setBoundPdf] = useState<string | null>(null);
  // 新导入但还没保存的讲义，保存时需要把原始字节交给主进程
  const [pending, setPending] = useState<{
    fileName: string;
    data: Uint8Array;
    pageCount: number;
    kind: "pdf" | "docx" | "md";
  } | null>(null);

  // AI 出题：弹窗、生成状态和预览列表
  const [aiOpen, setAiOpen] = useState(false);
  const [aiType, setAiType] = useState<AiQuestionType | "split">("cloze");
  const [aiCount, setAiCount] = useState(10);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProgress, setAiProgress] = useState<{ done: number; total: number } | null>(null);
  const [aiError, setAiError] = useState("");
  const [aiQuestions, setAiQuestions] = useState<AiQuestion[] | null>(null);
  const [aiChecked, setAiChecked] = useState<Set<number>>(new Set());
  // 全库题干，用于给新题查重；打开弹窗时取一次
  const [libraryQuestions, setLibraryQuestions] = useState<string[]>([]);

  const docRef = useRef<PdfHandle | null>(null);
  // Markdown 讲义自带的内嵌图：lineIndex → data URL，加入复习时按标题挂上去
  const mdImagesRef = useRef<Map<number, string>>(new Map());
  // 防止快速切换讲义时旧解析结果覆盖新结果
  const loadToken = useRef(0);
  // 页图预览与标注
  const [previewPage, setPreviewPage] = useState(1);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [annotating, setAnnotating] = useState(false);
  // 文档打开 / 销毁时递增，通知预览重新渲染当前页
  const [docVersion, setDocVersion] = useState(0);

  const activeSource = sources.find((source) => source.id === activeId) ?? null;
  // 是否为无页码的纯文本讲义（Word / Markdown）；这类讲义没有页图和页码
  const isPlainText = ["docx", "md"].includes(pending?.kind ?? activeSource?.kind ?? "pdf");
  const pageCount = pending?.pageCount ?? activeSource?.pageCount ?? 0;

  async function refreshSources(): Promise<Source[]> {
    const list = await window.ebbinghaus.listSources();
    setSources(list);
    return list;
  }

  useEffect(() => {
    void refreshSources();
    return () => {
      void docRef.current?.destroy();
    };
  }, []);

  // 预览页图：按需渲染当前页；翻页就能看到并标注任意一页
  useEffect(() => {
    if (isPlainText || pageCount === 0) {
      setPreviewUrl("");
      return;
    }
    const doc = docRef.current;
    if (!doc) {
      setPreviewUrl("");
      return;
    }
    let cancelled = false;
    setPreviewError("");
    setPreviewUrl("");
    renderPageJpeg(doc.doc, Math.min(previewPage, pageCount))
      .then((url) => {
        if (!cancelled) {
          setPreviewUrl(url);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setPreviewError(caught instanceof Error ? caught.message : "页图渲染失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [docVersion, previewPage, pageCount, isPlainText]);

  // 换讲义后页码可能越界，拉回最后一页
  useEffect(() => {
    if (pageCount > 0 && previewPage > pageCount) {
      setPreviewPage(pageCount);
    }
  }, [pageCount, previewPage]);

  /** 换一份 PDF 时释放上一份文档 */
  async function useDocument(next: PdfHandle | null): Promise<void> {
    if (docRef.current && docRef.current !== next) {
      const previous = docRef.current;
      docRef.current = null;
      await previous.destroy().catch(() => undefined);
    }
    docRef.current = next;
    setDocVersion((value) => value + 1);
  }

  /** 切换讲义前确认，避免丢掉手工修正 */
  function confirmSwitch(): boolean {
    if (!unsaved) {
      return true;
    }
    return window.confirm("当前有未保存的标题修改，继续会丢失，确定吗？");
  }

  /** 绑定原 PDF：Markdown 讲义只有页码，要挂整页截图得回到原文件渲染 */
  async function bindPdf(): Promise<void> {
    if (busy) {
      return;
    }
    setError("");
    const picked = await window.ebbinghaus.pickSource();
    if (!picked) {
      return;
    }
    if (!picked.fileName.toLowerCase().endsWith(".pdf")) {
      setError("请选择这份讲义对应的原始 PDF");
      return;
    }
    setBusy(true);
    setStatus("正在打开原 PDF…");
    try {
      const doc = await openPdf(picked.data.slice());
      await useDocument(doc);
      setBoundPdf(picked.fileName);
      const maxPage = drafts.reduce((max, draft) => Math.max(max, draft.page), 0);
      setStatus(
        maxPage > doc.pageCount
          ? `已绑定《${picked.fileName}》，但 Markdown 里的页码最大到 ${maxPage}，超过 PDF 的 ${doc.pageCount} 页，确认是同一份文件`
          : `已绑定《${picked.fileName}》，加入复习时会为每节渲染起始页截图`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "打开 PDF 失败");
      setStatus("");
    } finally {
      setBusy(false);
    }
  }

  async function importNew(): Promise<void> {
    if (busy) {
      return;
    }
    setError("");
    const picked = await window.ebbinghaus.pickSource();
    if (!picked) {
      return;
    }
    if (!confirmSwitch()) {
      return;
    }
    const lower = picked.fileName.toLowerCase();
    const kind = lower.endsWith(".docx")
      ? "docx"
      : lower.endsWith(".pdf")
        ? "pdf"
        : lower.endsWith(".md")
          ? "md"
          : lower.endsWith(".zip")
            ? "zip"
            : "";
    if (!kind) {
      setError(
        "只支持 PDF、docx、Markdown 和 MinerU 输出包（.zip）；旧版 .doc 请用 Word/WPS 另存为 .docx 再导入",
      );
      return;
    }
    const token = ++loadToken.current;
    setBusy(true);
    try {
      if (kind === "docx") {
        setStatus("正在解析 Word 文档…");
        const analysis = parseDocxFile(picked.data);
        if (token !== loadToken.current) {
          return;
        }
        await useDocument(null);
        setLines(analysis.lines);
        setDrafts(
          analysis.headings.map((heading, index) => ({
            id: `new-${index}`,
            level: heading.level,
            title: heading.title,
            page: heading.page,
            lineIndex: heading.lineIndex,
            inline: heading.inline,
            content: "",
          })),
        );
        setPending({ fileName: picked.fileName, data: picked.data, pageCount: 0, kind });
        setActiveId(null);
        setSelected(new Set());
        setUnsaved(true);
        setPreviewPage(1);
        setPreviewUrl("");
        setAnnotating(false);
        setStatus(`《${picked.fileName}》识别出 ${analysis.headings.length} 个标题`);
        return;
      }

      if (kind === "md" || kind === "zip") {
        // Markdown 讲义：扫描版 PDF 经 MinerU 转换后的产物，标题层级与正文都在文本里。
        // zip 是 MinerU 的成包输出，额外带 middle_json.json，可以从中拿到每节的起始页
        setStatus(kind === "zip" ? "正在读取 MinerU 输出包…" : "正在解析 Markdown…");
        let text: string;
        let middleJson = "";
        let fileName = picked.fileName;
        if (kind === "zip") {
          const archive = readMineruArchive(picked.data);
          text = archive.markdown;
          middleJson = archive.middleJson;
          // 讲义本体按 Markdown 存：以后重新打开走同一条 md 分支
          fileName = picked.fileName.replace(/\.zip$/i, ".md");
        } else {
          text = new TextDecoder().decode(picked.data);
        }
        const result = importMarkdown(text);
        if (token !== loadToken.current) {
          return;
        }
        // 有 middle_json 才有页码；页码用来在复习时挂原页截图
        const pageHeadings = readPageHeadings(middleJson);
        const matched = pageHeadings.length > 0 ? applyHeadingPages(result, pageHeadings) : 0;
        const headingDrafts = toHeadingDrafts(result);
        if (headingDrafts.length === 0) {
          setError("没有识别出标题，请确认文件里包含「# 第1章」这类章节标题行");
          return;
        }
        await useDocument(null);
        // 记下每节第一张图，等加入复习时挂到对应条目上（现有条目只有单张页图字段）
        mdImagesRef.current = new Map();
        for (const draft of headingDrafts) {
          const first = draft.images[0];
          if (first !== undefined) {
            const dataUrl = result.images[first - 1];
            if (dataUrl) mdImagesRef.current.set(draft.lineIndex, dataUrl);
          }
        }
        // Markdown 没有页数，lines 留空；正文直接用草稿里带过来的内容
        setLines([]);
        setDrafts(
          headingDrafts.map((draft, index) => ({
            id: `new-${index}`,
            level: draft.level,
            title: draft.title,
            page: draft.page,
            lineIndex: draft.lineIndex,
            inline: draft.inline,
            content: draft.content,
          })),
        );
        setPending({
          fileName,
          data: new TextEncoder().encode(text),
          pageCount: 0,
          kind: "md",
        });
        // 换了讲义就作废上一次绑定的原 PDF
        setBoundPdf(null);
        setActiveId(null);
        setSelected(new Set());
        setUnsaved(true);
        setPreviewPage(1);
        setPreviewUrl("");
        setAnnotating(false);
        const imageNote =
          result.images.length > 0
            ? `，内含 ${result.images.length} 张图（每节取第一张随条目显示）`
            : "";
        const pageNote =
          matched > 0
            ? `，已取到 ${matched} 个标题的原页码（可绑定原 PDF 挂整页截图）`
            : "";
        const gammaNote =
          result.stats.suspiciousGamma > 0
            ? `，${result.stats.suspiciousGamma} 处公式可疑（γ 可能应为 y，导入后可手改）`
            : "";
        setStatus(
          `《${fileName}》识别出 ${headingDrafts.length} 个标题${imageNote}${pageNote}${gammaNote}`,
        );
        return;
      }

      setStatus("正在打开 PDF…");
      // pdf.js 会转移 buffer，传副本，原始字节留给保存
      const doc = await openPdf(picked.data.slice());
      if (token !== loadToken.current) {
        await doc.destroy();
        return;
      }
      const extracted = await extractLines(doc.doc, (page, total) => {
        if (token === loadToken.current) {
          setStatus(`正在解析 ${page}/${total} 页…`);
        }
      });
      if (token !== loadToken.current) {
        await doc.destroy();
        return;
      }
      await useDocument(doc);
      const analysis = analyzeLines(extracted);
      setLines(analysis.lines);
      setDrafts(
        analysis.headings.map((heading, index) => ({
          id: `new-${index}`,
          level: heading.level,
          title: heading.title,
          page: heading.page,
          lineIndex: heading.lineIndex,
          inline: heading.inline,
          content: "",
        })),
      );
      setPending({
        fileName: picked.fileName,
        data: picked.data,
        pageCount: doc.pageCount,
        kind: "pdf",
      });
      setActiveId(null);
      setSelected(new Set());
      setUnsaved(true);
      setPreviewPage(1);
      setPreviewUrl("");
      setAnnotating(false);
      setStatus(
        `《${picked.fileName}》共 ${doc.pageCount} 页，识别出 ${analysis.headings.length} 个标题`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "讲义解析失败");
      setStatus("");
    } finally {
      setBusy(false);
    }
  }

  async function openSource(source: Source): Promise<void> {
    if (busy || (source.id === activeId && !pending)) {
      return;
    }
    if (!confirmSwitch()) {
      return;
    }
    const token = ++loadToken.current;
    setError("");
    setBusy(true);
    setStatus(`正在打开《${source.fileName}》…`);
    setActiveId(source.id);
    setPending(null);
    setSelected(new Set());
    try {
      const stored = await window.ebbinghaus.listHeadings(source.id);
      setDrafts(stored.map(toDraft));
      // 已保存的讲义图片早就落盘了，避免和上一本 Markdown 的缓存串味
      mdImagesRef.current = new Map();
      setBoundPdf(null);
      setUnsaved(false);
      setPreviewPage(stored[0]?.page ?? 1);
      setPreviewUrl("");
      setPreviewError("");
      setAnnotating(false);

      const bytes = await window.ebbinghaus.readSource(source.id);
      if ((source.kind ?? "pdf") === "docx") {
        const analysis = parseDocxFile(bytes);
        if (token !== loadToken.current) {
          return;
        }
        await useDocument(null);
        setLines(analysis.lines);
        setStatus(`${stored.length} 个标题 · 可直接勾选标题加入复习`);
        return;
      }

      if (source.kind === "md") {
        // Markdown 讲义无需重新解析标题，内容已随标题一起存在；lines 留空即可
        await useDocument(null);
        setLines([]);
        setStatus(`${stored.length} 个标题 · 可直接勾选标题加入复习`);
        return;
      }

      const doc = await openPdf(bytes.slice());
      if (token !== loadToken.current) {
        await doc.destroy();
        return;
      }
      const extracted = await extractLines(doc.doc, (page, total) => {
        if (token === loadToken.current) {
          setStatus(`正在解析 ${page}/${total} 页…`);
        }
      });
      if (token !== loadToken.current) {
        await doc.destroy();
        return;
      }
      await useDocument(doc);
      setLines(extracted);
      setStatus(`${stored.length} 个标题 · ${source.pageCount} 页 · 可直接勾选标题加入复习`);
    } catch (cause) {
      // 原文件打不开时仍可使用已保存的标题和正文
      await useDocument(null);
      setLines([]);
      setStatus("讲义无法重新解析，仍可使用已保存的标题与正文");
      setError(cause instanceof Error ? cause.message : "读取讲义失败");
    } finally {
      setBusy(false);
    }
  }

  const orderedDrafts = useMemo(
    () => [...drafts].sort((left, right) => left.lineIndex - right.lineIndex),
    [drafts],
  );

  // 带真实页码的标题数：大于 0 才值得去绑定原 PDF 挂截图
  const draftsWithPage = useMemo(
    () => drafts.filter((draft) => draft.page > 0).length,
    [drafts],
  );

  const units = useMemo(
    () =>
      buildUnits(
        lines,
        orderedDrafts.map<OutlineHeading>((draft) => ({
          level: draft.level,
          title: draft.title,
          page: draft.page,
          lineIndex: draft.lineIndex,
          inline: draft.inline,
        })),
      ),
    [lines, orderedDrafts],
  );

  /** 标题 id -> 切分结果，用于显示正文长度 */
  const unitByDraft = useMemo(() => {
    const map = new Map<string, HeadingUnit>();
    orderedDrafts.forEach((draft, index) => {
      const unit = units[index];
      if (unit) {
        map.set(draft.id, unit);
      }
    });
    return map;
  }, [orderedDrafts, units]);

  // 选中内容的切块计划：超过单次上限自动分块扫描
  const aiPlan = useMemo(() => {
    const parts = orderedDrafts
      .filter((draft) => selected.has(draft.id))
      .map((draft) => ({
        title: draft.title,
        content: (unitByDraft.get(draft.id)?.content ?? draft.content).trim(),
      }))
      .filter((part) => part.content);
    return {
      parts,
      chunks: planChunks(parts),
      chars: parts.reduce((sum, part) => sum + part.content.length, 0),
      splitCount: parts.reduce((sum, part) => sum + splitCards(part.content).length, 0),
    };
  }, [orderedDrafts, selected, unitByDraft]);

  useEffect(
    () => window.ebbinghaus.onAiProgress((progress) => setAiProgress(progress)),
    [],
  );

  // 校验用的原文：与实际发给模型的正文一致
  const aiSourceText = useMemo(
    () => aiPlan.parts.map((part) => part.content).join("\n"),
    [aiPlan],
  );

  // 打开 AI 弹窗时取一次全库题干，供查重；取不到就不查重
  useEffect(() => {
    if (!aiOpen) {
      return;
    }
    let cancelled = false;
    window.ebbinghaus
      .listItems()
      .then((list) => {
        if (!cancelled) {
          setLibraryQuestions(list.map((item) => item.question));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [aiOpen]);

  // 每题的风险标记；分段卡是本地切分，不校验
  const aiChecks: AiCheck[][] | null = useMemo(() => {
    if (!aiQuestions || aiType === "split") {
      return null;
    }
    return aiQuestions.map((question) =>
      checkAiQuestion(question, {
        type: aiType,
        sourceText: aiSourceText,
        existing: libraryQuestions,
      }),
    );
  }, [aiQuestions, aiType, aiSourceText, libraryQuestions]);

  // 分块提示：只有选中内容超过单次上限时才出现
  const aiChunkHint =
    aiPlan.chunks.length > 1 ? (
      <p className="panel-hint">
        选中正文约 {aiPlan.chars} 字，超过单次上限，将分 {aiPlan.chunks.length} 段依次扫描，
        每段单独出题后合并去重。段数越多越慢，中途可以取消。
      </p>
    ) : null;

  // 每个标题按层级归到所属大标题下
  const groups = useMemo(() => {
    const result: Array<{ chapter: DraftHeading | null; items: DraftHeading[] }> = [];
    for (const draft of orderedDrafts) {
      if (draft.level === 1) {
        result.push({ chapter: draft, items: [] });
      } else {
        const last = result[result.length - 1];
        if (last) {
          last.items.push(draft);
        } else {
          result.push({ chapter: null, items: [draft] });
        }
      }
    }
    return result;
  }, [orderedDrafts]);

  function markEdited(): void {
    setUnsaved(true);
  }

  function updateDraft(id: string, patch: Partial<DraftHeading>): void {
    setDrafts((current) =>
      current.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)),
    );
    markEdited();
  }

  function deleteDraft(id: string): void {
    setDrafts((current) => current.filter((draft) => draft.id !== id));
    setSelected((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    markEdited();
  }

  function toggleLevel(id: string): void {
    const current = drafts.find((draft) => draft.id === id);
    const nextLevel = current?.level === 1 ? 2 : 1;
    setDrafts((list) =>
      list.map((draft) => (draft.id === id ? { ...draft, level: nextLevel } : draft)),
    );
    // 变成大标题后不能作为单元勾选，清掉遗留的勾选状态
    if (nextLevel === 1) {
      setSelected((list) => {
        const next = new Set(list);
        next.delete(id);
        return next;
      });
    }
    markEdited();
  }

  function toggleSelected(id: string, checked: boolean): void {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  function toggleChapter(items: DraftHeading[], checked: boolean): void {
    setSelected((current) => {
      const next = new Set(current);
      for (const item of items) {
        if (checked) {
          next.add(item.id);
        } else {
          next.delete(item.id);
        }
      }
      return next;
    });
  }

  function addManual(): void {
    const title = manual.title.trim();
    if (!title) {
      return;
    }
    // 手工标题放在该页第一行之前；docx 没有页码，直接放到末尾
    const lineIndex = isPlainText
      ? lines.length
      : lines.findIndex((line) => line.page >= manual.page);
    const index = lineIndex === -1 ? lines.length : lineIndex;
    setDrafts((current) =>
      current.concat({
        id: `manual-${Date.now()}`,
        level: manual.level,
        title,
        // 手工补的标题拿不到真实页码，填 0 免得复习时去渲染第 1 页
        page: isPlainText ? 0 : Math.max(1, manual.page),
        lineIndex: index,
        inline: "",
        content: "",
      }),
    );
    setManual(EMPTY_MANUAL);
    markEdited();
  }

  /** 把当前编辑结果整理成主进程需要的 payload */
  function buildPayload() {
    return units.map((unit, index) => {
      const draft = orderedDrafts[index];
      const isNew = draft.id.startsWith("new-") || draft.id.startsWith("manual-");
      return {
        id: isNew ? undefined : draft.id,
        level: unit.level,
        title: unit.title,
        chapter:
          unit.chapter === "未分章"
            ? activeSource?.fileName.replace(/\.(pdf|docx|md)$/i, "") || "讲义"
            : unit.chapter,
        path:
          unit.chapter === "未分章"
            ? `${activeSource?.fileName.replace(/\.(pdf|docx|md)$/i, "") || "讲义"} > ${unit.title}`
            : unit.path,
        page: unit.page,
        lineIndex: unit.lineIndex,
        inline: draft.inline,
        // PDF 不可用时沿用保存过的正文，避免保存把内容清空
        content: lines.length > 0 ? unit.content : draft.content,
      };
    });
  }

  async function saveOutline(): Promise<void> {
    if (busy || drafts.length === 0) {
      return;
    }
    setBusy(true);
    setError("");
    setStatus("正在保存标题结构…");
    try {
      if (pending) {
        const result = await window.ebbinghaus.createSource({
          fileName: pending.fileName,
          data: pending.data,
          pageCount: pending.pageCount,
          headings: buildPayload(),
          kind: pending.kind,
        });
        setPending(null);
        setActiveId(result.source.id);
        setDrafts(result.headings.map(toDraft));
        await refreshSources();
      } else if (activeId) {
        const headings = await window.ebbinghaus.updateHeadings(activeId, buildPayload());
        setDrafts(headings.map(toDraft));
      }
      setUnsaved(false);
      setSelected(new Set());
      setStatus("标题结构已保存，勾选这次学到的标题后加入复习");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function addToReview(): Promise<void> {
    if (busy || !activeId || unsaved || selected.size === 0) {
      return;
    }
    const ids = [...selected];
    setBusy(true);
    setError("");
    try {
      const images: Record<string, string> = {};
      const doc = docRef.current;
      if (doc) {
        let done = 0;
        for (const id of ids) {
          const draft = drafts.find((item) => item.id === id);
          // 没有页码的标题（手工补的、docx）渲染不了页图，直接用正文
          if (!draft || draft.page <= 0) {
            continue;
          }
          setStatus(`正在生成页图 ${done + 1}/${ids.length}…`);
          try {
            images[id] = await renderPageJpeg(doc.doc, draft.page);
          } catch {
            // 单页渲染失败不影响其它单元，复习时只显示文字
          }
          done += 1;
        }
      }
      // Markdown 讲义的自带插图：绑定了原 PDF 时整页截图更可信，就不覆盖
      for (const id of ids) {
        const draft = drafts.find((item) => item.id === id);
        if (!draft || images[id]) {
          continue;
        }
        const dataUrl = mdImagesRef.current.get(draft.lineIndex);
        if (dataUrl) {
          images[id] = dataUrl;
        }
      }
      const items = await window.ebbinghaus.createUnits({
        sourceId: activeId,
        headingIds: ids,
        learnedOn,
        images,
      });
      setSelected(new Set());
      setStatus(`已加入 ${items.length} 个单元，明天开始复习`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "加入复习失败");
    } finally {
      setBusy(false);
    }
  }

  /** 把选中标题的正文汇总成出题素材 */
  function selectedMaterial(): { title: string; content: string; category: string } | null {
    const chosen = orderedDrafts.filter((draft) => selected.has(draft.id));
    if (chosen.length === 0) {
      return null;
    }
    const title = chosen
      .map((draft) => draft.title)
      .join(" / ")
      .slice(0, 200);
    const content = chosen
      .map((draft) => `${draft.title}\n${unitByDraft.get(draft.id)?.content ?? draft.content}`)
      .join("\n\n");
    let category = DEFAULT_CATEGORY;
    const firstIndex = orderedDrafts.findIndex((draft) => draft.id === chosen[0].id);
    for (let index = firstIndex; index >= 0; index -= 1) {
      if (orderedDrafts[index].level === 1) {
        category = orderedDrafts[index].title;
        break;
      }
    }
    return { title, content, category };
  }

  async function generateAi(): Promise<void> {
    if (aiBusy) {
      return;
    }
    const material = selectedMaterial();
    if (!material) {
      setAiError("先在左侧勾选要出题的标题");
      return;
    }
    if (!material.content.trim()) {
      setAiError("选中的标题没有正文，无法出题");
      return;
    }
    // 分段是本地切分，不调模型：把长正文拆成多张小卡，题面用首句
    if (aiType === "split") {
      const cards: AiQuestion[] = aiPlan.parts.flatMap((part) =>
        splitCards(part.content).map((card) => ({
          question: leadSentence(card),
          answer: card,
          source: part.title,
        })),
      );
      if (cards.length === 0) {
        setAiError("选中的标题没有可拆分的正文");
        return;
      }
      setAiError("");
      setAiQuestions(cards);
      setAiChecked(new Set(cards.map((_card, index) => index)));
      return;
    }
    setAiBusy(true);
    setAiError("");
    setAiQuestions(null);
    setAiProgress(null);
    try {
      // 选中内容超过单次上限就自动分块扫描，否则走单次请求
      const chunks = aiPlan.chunks;
      const questions = await window.ebbinghaus.generateAiQuestions(
        chunks.length > 1
          ? { kind: "scan", type: aiType, title: "", content: "", count: aiCount, chunks }
          : {
              kind: "headings",
              type: aiType,
              title: material.title,
              content: material.content,
              count: aiCount,
            },
      );
      if (questions.length === 0) {
        setAiError(
          aiType === "cloze"
            ? "这段正文里没找到能挖空的完整句子，换一段再试"
            : "这段正文里没找到可出题的知识点（可能只是教学要求或目录），换一段再试",
        );
        return;
      }
      setAiQuestions(questions);
      // 有风险标记的题默认不勾，勾不勾最终还是你自己定
      const checks = questions.map((question) =>
        checkAiQuestion(question, {
          type: aiType,
          sourceText: aiPlan.parts.map((part) => part.content).join("\n"),
          existing: libraryQuestions,
        }),
      );
      setAiChecked(
        new Set(
          questions
            .map((_question, index) => index)
            .filter((index) => checksPassed(checks[index])),
        ),
      );
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : "AI 出题失败");
    } finally {
      setAiBusy(false);
    }
  }

  function closeAi(): void {
    window.ebbinghaus.cancelAi();
    setAiOpen(false);
    setAiBusy(false);
    setAiQuestions(null);
    setAiChecked(new Set());
    setAiError("");
  }

  function updateAiQuestion(index: number, patch: Partial<AiQuestion>): void {
    setAiQuestions((list) =>
      list ? list.map((question, current) => (current === index ? { ...question, ...patch } : question)) : null,
    );
  }

  function toggleAi(index: number, checked: boolean): void {
    setAiChecked((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(index);
      } else {
        next.delete(index);
      }
      return next;
    });
  }

  async function importAi(): Promise<void> {
    if (!aiQuestions || aiChecked.size === 0) {
      return;
    }
    const material = selectedMaterial();
    const rows = aiQuestions
      .filter((_question, index) => aiChecked.has(index))
      .map((question) => ({
        // 挖空题靠题干里的 {{c1::}} 生效，答案本身可以为空
        type: (aiType === "cloze" ? "cloze" : "text") as "cloze" | "text",
        question: question.question.trim(),
        answer: aiType === "cloze" ? "" : question.answer.trim(),
        category: material?.category ?? DEFAULT_CATEGORY,
        tags: aiType === "long" ? ["AI", "大题"] : aiType === "split" ? ["分段"] : ["AI"],
        note:
          aiType === "long"
            ? "AI 生成 · 请核对答案再背"
            : aiType === "split"
              ? `由讲义正文分段生成 · 出自「${question.source ?? ""}」`
              : question.source
                ? `AI 出题 · 依据：${question.source}`
                : "AI 出题",
      }))
      .filter((row) => row.question && (row.type === "cloze" || row.answer));
    if (rows.length === 0) {
      return;
    }
    try {
      const result = await window.ebbinghaus.importItems(rows);
      setStatus(`AI 题目已加入 ${result.added} 条，跳过重复 ${result.skipped} 条`);
      closeAi();
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : "加入复习失败");
    }
  }

  async function removeSource(): Promise<void> {
    if (!activeId || busy) {
      return;
    }
    const source = sources.find((item) => item.id === activeId);
    if (!source) {
      return;
    }
    const confirmed = window.confirm(`删除《${source.fileName}》？已加入复习的条目会保留。`);
    if (!confirmed) {
      return;
    }
    await window.ebbinghaus.deleteSource(activeId);
    await useDocument(null);
    setActiveId(null);
    setDrafts([]);
    setLines([]);
    setSelected(new Set());
    setStatus("讲义已删除");
    await refreshSources();
  }

  return (
    <div className="panel import-panel">
      <header className="drag-region import-header">
        <div>
          <h1 className="panel-title">讲义</h1>
          <p className="panel-hint">
            导入一次讲义（PDF / Word / Markdown），以后按标题勾选每次学到的内容
            <button
              className="no-drag"
              style={{ marginLeft: 8, textDecoration: "underline", fontSize: 12, color: "#2563eb" }}
              onClick={() => setShowMdHelp(true)}
            >
              如何获得 .md？
            </button>
          </p>
        </div>
        <button
          className="icon-button no-drag"
          aria-label="关闭"
          onClick={() => window.ebbinghaus.hideWindow()}
        >
          ×
        </button>
      </header>

      <div className="import-body">
        <aside className="source-column no-drag">
          <button className="primary-button" onClick={() => void importNew()} disabled={busy}>
            导入讲义
          </button>

          <div className="source-list">
            {sources.length === 0 ? (
              <p className="footnote">还没有导入讲义。</p>
            ) : (
              sources.map((source) => (
                <button
                  key={source.id}
                  className={`source-item${source.id === activeId ? " active" : ""}`}
                  onClick={() => void openSource(source)}
                  disabled={busy}
                  title={source.fileName}
                >
                  <span className="source-name">{source.fileName}</span>
                  <span className="source-meta">
                    {source.kind === "docx"
                      ? "Word"
                      : source.kind === "md"
                        ? "Markdown"
                        : `${source.pageCount} 页`}
                  </span>
                </button>
              ))
            )}
          </div>

          {activeId ? (
            <button className="link-button danger no-drag" onClick={() => void removeSource()}>
              删除这份讲义
            </button>
          ) : null}
        </aside>

        <main className="outline-column no-drag">
          {drafts.length === 0 ? (
            <div className="empty">
              <p>{busy ? status : "选择左侧讲义，或导入一份新的 PDF / Word 文档。"}</p>
              {error ? <p className="error">{error}</p> : null}
            </div>
          ) : (
            <>
              <div className="outline-toolbar">
                <div>
                  <span className="outline-name">
                    {pending?.fileName ?? activeSource?.fileName ?? "未保存的讲义"}
                  </span>
                  <span className="outline-meta">
                    {drafts.length} 个标题
                    {draftsWithPage > 0 ? ` · ${draftsWithPage} 个带页码` : ""}
                    {boundPdf ? ` · 已绑定 ${boundPdf}` : ""}
                    {unsaved ? " · 有未保存的修改" : ""}
                  </span>
                </div>
                {isPlainText && draftsWithPage > 0 ? (
                  <button
                    className="reveal-button"
                    onClick={() => void bindPdf()}
                    disabled={busy}
                    title="选择这份讲义对应的原始 PDF，加入复习时按页码渲染整页截图"
                  >
                    {boundPdf ? "换原 PDF" : "绑定原 PDF"}
                  </button>
                ) : null}
                <button
                  className="reveal-button"
                  onClick={() => void saveOutline()}
                  disabled={busy || !unsaved}
                >
                  保存标题结构
                </button>
              </div>

              {status ? <p className="panel-hint">{status}</p> : null}
              {error ? <p className="error">{error}</p> : null}

              <div className="outline-list">
                {groups.map((group, groupIndex) => {
                  // 章行显示整章字数：自己的引言 + 所有小标题
                  const ownLength = group.chapter
                    ? (() => {
                        const unit = unitByDraft.get(group.chapter.id);
                        return lines.length > 0 && unit ? unit.content.length : group.chapter.content.length;
                      })()
                    : 0;
                  const childrenLength = group.items.reduce((sum, item) => {
                    const unit = unitByDraft.get(item.id);
                    return (
                      sum + (lines.length > 0 && unit ? unit.content.length : item.content.length)
                    );
                  }, 0);
                  const contentLength = ownLength + childrenLength;
                  const hasChildren = group.items.length > 0;
                  // 没有小标题的章（讲义里「第一章/第一节/一、」都算大标题）自身就是可勾选的单元
                  const allSelected = hasChildren
                    ? group.items.every((item) => selected.has(item.id))
                    : group.chapter !== null && selected.has(group.chapter.id);
                  const someSelected = hasChildren
                    ? group.items.some((item) => selected.has(item.id))
                    : allSelected;

                  return (
                    <section className="chapter-block" key={group.chapter?.id ?? `g-${groupIndex}`}>
                      {group.chapter ? (
                        <div className="chapter-row">
                          <input
                            type="checkbox"
                            checked={allSelected}
                            ref={(input) => {
                              if (input) {
                                input.indeterminate = someSelected && !allSelected;
                              }
                            }}
                            onChange={(event) =>
                              hasChildren
                                ? toggleChapter(group.items, event.target.checked)
                                : toggleSelected(group.chapter!.id, event.target.checked)
                            }
                            disabled={contentLength === 0}
                            title={
                              hasChildren
                                ? "全选本章"
                                : contentLength === 0
                                  ? "这一行没有可用的正文"
                                  : "勾选这一节的正文"
                            }
                          />
                          <button
                            className="level-button"
                            onClick={() => toggleLevel(group.chapter!.id)}
                            title="切换为大标题 / 小标题"
                          >
                            章
                          </button>
                          <input
                            className="title-input chapter-title-input"
                            value={group.chapter.title}
                            onChange={(event) =>
                              updateDraft(group.chapter!.id, { title: event.target.value })
                            }
                          />
                          <span className="row-meta">
                            {group.chapter.page > 0 ? `P${group.chapter.page} · ` : ""}
                            {contentLength} 字
                          </span>
                          <button
                            className="icon-button"
                            title="删除标题（正文并入上一节）"
                            onClick={() => deleteDraft(group.chapter!.id)}
                          >
                            ×
                          </button>
                        </div>
                      ) : null}

                      {group.items.map((item) => {
                        const unit = unitByDraft.get(item.id);
                        return (
                          <div className="heading-row" key={item.id}>
                            <input
                              type="checkbox"
                              checked={selected.has(item.id)}
                              onChange={(event) => toggleSelected(item.id, event.target.checked)}
                            />
                            <button
                              className="level-button"
                              onClick={() => toggleLevel(item.id)}
                              title="切换为大标题 / 小标题"
                            >
                              节
                            </button>
                            <input
                              className="title-input"
                              value={item.title}
                              onChange={(event) =>
                                updateDraft(item.id, { title: event.target.value })
                              }
                            />
                            <span className="row-meta">
                              {item.page > 0 ? `P${item.page} · ` : ""}
                              {lines.length > 0 && unit ? unit.content.length : item.content.length} 字
                            </span>
                            <button
                              className="icon-button"
                              title="删除标题（正文并入上一节）"
                              onClick={() => deleteDraft(item.id)}
                            >
                              ×
                            </button>
                          </div>
                        );
                      })}
                    </section>
                  );
                })}
              </div>

              <div className="manual-add">
                <span className="footnote">漏识别？手动补一个：</span>
                <select
                  value={manual.level}
                  onChange={(event) =>
                    setManual((current) => ({
                      ...current,
                      level: Number(event.target.value) === 1 ? 1 : 2,
                    }))
                  }
                >
                  <option value={2}>小标题</option>
                  <option value={1}>大标题</option>
                </select>
                <input
                  className="title-input"
                  placeholder="标题文字"
                  value={manual.title}
                  onChange={(event) =>
                    setManual((current) => ({ ...current, title: event.target.value }))
                  }
                />
                {isPlainText ? null : (
                  <input
                    className="page-input"
                    type="number"
                    min={1}
                    max={pending?.pageCount ?? activeSource?.pageCount ?? 9999}
                    value={manual.page}
                    onChange={(event) =>
                      setManual((current) => ({
                        ...current,
                        page: Number(event.target.value) || 1,
                      }))
                    }
                  />
                )}
                <button className="reveal-button" onClick={addManual}>
                  添加
                </button>
              </div>

              <footer className="import-footer">
                <span className="panel-hint">
                  已选 {selected.size} 个标题
                  {unsaved ? " · 加入复习前先保存结构（AI 出题不受影响）" : ""}
                </span>
                <label className="date-field">
                  <span>学习日期</span>
                  <input
                    className="date-input"
                    type="date"
                    value={learnedOn}
                    max={todayKey()}
                    onChange={(event) => setLearnedOn(event.target.value)}
                  />
                </label>
                <button
                  className="reveal-button no-drag"
                  onClick={() => {
                    setAiOpen(true);
                    setAiQuestions(null);
                    setAiError("");
                  }}
                  // 出题只读内存里的正文，不写库，所以不要求先保存标题结构
                  disabled={busy || selected.size === 0}
                  title={unsaved ? "出题不会写入数据，不需要先保存结构" : ""}
                >
                  AI 出题
                </button>
                <button
                  className="primary-button"
                  onClick={() => void addToReview()}
                  disabled={busy || unsaved || !activeId || selected.size === 0}
                >
                  加入复习
                </button>
              </footer>
            </>
          )}
        </main>

        {isPlainText || (!pending && !activeId) ? null : (
          <aside className="preview-column no-drag">
            <div className="preview-toolbar">
              <button
                className="preview-nav"
                title="上一页"
                onClick={() => setPreviewPage((value) => Math.max(1, value - 1))}
                disabled={previewPage <= 1}
              >
                ‹
              </button>
              <input
                className="preview-page-input"
                type="number"
                min={1}
                max={pageCount || 1}
                value={previewPage}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isInteger(value) && value >= 1) {
                    setPreviewPage(Math.min(pageCount || 1, value));
                  }
                }}
              />
              <span className="meta">/ {pageCount || "?"} 页</span>
              <button
                className="preview-nav"
                title="下一页"
                onClick={() => setPreviewPage((value) => Math.min(pageCount || value, value + 1))}
                disabled={pageCount === 0 || previewPage >= pageCount}
              >
                ›
              </button>
              {activeId && previewUrl ? (
                <button
                  className="link-button no-drag"
                  onClick={() => setAnnotating((value) => !value)}
                >
                  {annotating ? "完成标注" : "标注"}
                </button>
              ) : null}
            </div>

            {previewUrl ? (
              activeId ? (
                <PageAnnotator
                  sourceId={activeId}
                  page={previewPage}
                  imageUrl={previewUrl}
                  editable={annotating}
                  onDone={() => setAnnotating(false)}
                />
              ) : (
                <div className="preview-unsaved">
                  <img
                    className="page-image"
                    src={previewUrl}
                    alt={`第 ${previewPage} 页`}
                  />
                  <p className="footnote">先保存标题结构，再给页图标注</p>
                </div>
              )
            ) : (
              <div className="preview-empty">
                <p className="footnote">
                  {previewError || (busy ? status || "正在解析讲义…" : "正在渲染页图…")}
                </p>
              </div>
            )}
          </aside>
        )}
      </div>

      {aiOpen ? (
        <div className="modal-backdrop no-drag">
          <div className="modal ai-modal">
            <header className="modal-head">
              <h2>AI 出题</h2>
              <button
                className="icon-button"
                aria-label="关闭并丢弃未加入的题目"
                title="关闭并丢弃未加入的题目"
                onClick={closeAi}
              >
                ×
              </button>
            </header>

            {aiQuestions ? (
              <>
                <p className="panel-hint">
                  共 {aiQuestions.length} 道。这些题目还没有保存：关闭窗口或重新生成会直接丢弃，
                  只有点「加入复习」才会写入。
                  {aiType === "cloze" ? "挖空题看题干即可，{{c1::}} 里的内容就是复习时要补的空。" : ""}
                  {aiChecks ? "带黄色标记的题没有自动勾选，核对后再勾。" : ""}
                </p>
                <div className="ai-question-list">
                  {aiQuestions.map((question, index) => (
                    <div className="ai-question" key={index}>
                      <label className="ai-question-check">
                        <input
                          type="checkbox"
                          checked={aiChecked.has(index)}
                          onChange={(event) => toggleAi(index, event.target.checked)}
                        />
                        <span>第 {index + 1} 题</span>
                      </label>
                      <input
                        className="text-input"
                        value={question.question}
                        onChange={(event) =>
                          updateAiQuestion(index, { question: event.target.value })
                        }
                      />
                      <textarea
                        className="note-input ai-answer-input"
                        value={question.answer}
                        onChange={(event) =>
                          updateAiQuestion(index, { answer: event.target.value })
                        }
                      />
                      {question.source ? (
                        <small className="ai-source">依据：{question.source}</small>
                      ) : null}
                      {aiChecks?.[index]?.some((check) => !check.passed) ? (
                        <div className="ai-check-list">
                          {aiChecks[index]
                            .filter((check) => !check.passed)
                            .map((check) => (
                              <span className="ai-check-badge" key={check.name}>
                                {check.message}
                              </span>
                            ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
                {aiError ? <p className="error-text">{aiError}</p> : null}
                <footer className="modal-actions">
                  <button className="link-button" onClick={() => setAiQuestions(null)}>
                    重新生成
                  </button>
                  <button
                    className="primary-button"
                    onClick={() => void importAi()}
                    disabled={aiChecked.size === 0}
                  >
                    加入复习（{aiChecked.size}）
                  </button>
                </footer>
              </>
            ) : (
              <>
                <p className="panel-hint">
                  {aiType === "split"
                    ? "分段在本地切分，不联网、不调模型：按句子把长正文拆成每张不超过 400 字的小卡，题面用首句。"
                    : "选中标题的正文会发送给已配置的模型，只生成所选题型。生成结果仅用于预览，不会自动保存；没有配置时先点「AI 设置」。"}
                </p>
                <label className="form-field">
                  <span>题型</span>
                  <select
                    className="text-input"
                    value={aiType}
                    onChange={(event) =>
                      setAiType(event.target.value as AiQuestionType | "split")
                    }
                  >
                    <option value="split">分段（本地切分，不调模型）</option>
                    <option value="cloze">挖空（背定义、公式）</option>
                    <option value="qa">问答（背概念）</option>
                    <option value="long">大题（计算、证明）</option>
                  </select>
                </label>
                {aiType === "split" ? (
                  <p className="panel-hint">
                    {aiPlan.parts.length} 个标题的正文约 {aiPlan.chars} 字，
                    预计拆成 {aiPlan.splitCount} 张卡。
                  </p>
                ) : (
                  <>
                    <label className="form-field">
                      <span>题量</span>
                      <select
                        className="text-input"
                        value={aiCount}
                        onChange={(event) => setAiCount(Number(event.target.value))}
                      >
                        <option value={5}>5 道</option>
                        <option value={10}>10 道</option>
                        <option value={15}>15 道</option>
                      </select>
                    </label>
                    {aiChunkHint}
                  </>
                )}
                {aiError ? <p className="error-text">{aiError}</p> : null}
                {aiBusy ? (
                  <p className="panel-hint">
                    {aiProgress
                      ? `正在逐段扫描：${aiProgress.done}/${aiProgress.total} 段…`
                      : "正在请求模型，请稍候…"}
                  </p>
                ) : null}
                <footer className="modal-actions">
                  {aiType === "split" ? null : (
                    <button
                      className="link-button"
                      onClick={() => window.ebbinghaus.openSettings()}
                    >
                      AI 设置
                    </button>
                  )}
                  <button
                    className="link-button"
                    onClick={() => window.ebbinghaus.cancelAi()}
                    disabled={!aiBusy}
                  >
                    取消
                  </button>
                  <button
                    className="primary-button"
                    onClick={() => void generateAi()}
                    disabled={aiBusy}
                  >
                    {aiType === "split"
                      ? "生成分段预览"
                      : aiBusy
                        ? aiProgress
                          ? `扫描中 ${aiProgress.done}/${aiProgress.total}`
                          : "生成中…"
                        : "开始生成"}
                  </button>
                </footer>
              </>
            )}
          </div>
        </div>
      ) : null}
      {showMdHelp && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 60,
          }}
          onClick={() => setShowMdHelp(false)}
        >
          <div
            className="no-drag"
            style={{
              width: 580,
              maxHeight: "82vh",
              overflow: "auto",
              background: "#fff",
              borderRadius: 12,
              padding: "20px 22px",
              fontSize: 13,
              lineHeight: 1.75,
              boxShadow: "0 18px 48px rgba(0,0,0,.28)",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 15 }}>如何获得可导入的 Markdown？</strong>
              <button className="icon-button" aria-label="关闭" onClick={() => setShowMdHelp(false)}>
                ✕
              </button>
            </div>
            <p style={{ margin: "10px 0 6px" }}>
              「学！」只负责导入 .md。扫描版 PDF（整页图片、没有文字层）需要先用 MinerU 在本地转成 Markdown。
            </p>
            <p style={{ margin: "10px 0 4px", fontWeight: 600 }}>步骤</p>
            <ol style={{ paddingLeft: 20, margin: 0 }}>
              <li>安装 Python 3.11 或 3.12（3.13 暂不支持）</li>
              <li>
                安装依赖与模型（模型约 2GB，只需下载一次）：
                <pre
                  style={{
                    background: "#f1f5f9",
                    padding: 10,
                    borderRadius: 8,
                    fontSize: 12,
                    overflowX: "auto",
                    margin: "6px 0",
                  }}
                >
                  {`pip install torch --index-url https://download.pytorch.org/whl/cu124
pip install "mineru[core]"
mineru-kit models download --source modelscope --tier standard`}
                </pre>
              </li>
              <li>
                转换讲义（`-f zip` 会同时给出 Markdown 和每节的页码）：
                <pre
                  style={{
                    background: "#f1f5f9",
                    padding: 10,
                    borderRadius: 8,
                    fontSize: 12,
                    overflowX: "auto",
                    margin: "6px 0",
                  }}
                >
                  {`mineru-kit parse 讲义.pdf -o 讲义.zip -f zip --tier standard`}
                </pre>
              </li>
              <li>
                回到这里点「导入讲义」，选择生成的 .zip（也可以直接选 .md，但那样没有页码，
                复习时挂不上原页截图）
              </li>
              <li>
                导入后若提示「N 个带页码」，再点「绑定原 PDF」选同一份 PDF，
                加入复习时就会把每节起始页截成图挂到条目上
              </li>
            </ol>
            <p style={{ margin: "10px 0 0", color: "#64748b" }}>
              需要 NVIDIA 显卡（6GB 以上显存），300 页约 25 分钟。若 PDF 本身有文字层，直接用 PDF 导入更快，无需转换。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
