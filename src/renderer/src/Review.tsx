// 项目：艾宾浩斯 —— 今日复习
// 普通知识点走「显示答案 + 三级评价」；单词卡交给 WordCard 走三关。
// 复习按队列逐条推进，一次只渲染当前卡片，避免几十张卡同时挂载。
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { Grade, Item } from "../../lib/types.ts";
import type { AiQuestion } from "../../lib/ai.ts";
import { isOverdue, type UpcomingDay } from "../../lib/scheduler.ts";
import { parseCloze } from "../../lib/cloze.ts";
import { renderedToSourceOffset } from "../../lib/marks.ts";
import { MarkedText } from "./MarkedText";
import { PageAnnotator } from "./PageAnnotator";
import { WordCard } from "./WordCard";

// 三档评价：忘了重置间隔，记得延长间隔
const GRADES: Array<{ grade: Grade; label: string; className: string }> = [
  { grade: "forgotten", label: "忘了", className: "danger" },
  { grade: "fuzzy", label: "模糊", className: "warning" },
  { grade: "remembered", label: "记得", className: "success" },
];

/** 本次复习上限，0 表示全部 */
const LIMIT_OPTIONS = [
  { value: 50, label: "50 条" },
  { value: 100, label: "100 条" },
  { value: 0, label: "全部" },
];

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 读取上次选择的本次上限，默认 50 */
function readLimit(): number {
  // 注意不要用 Number(null)：localStorage 为空时 Number(null) 是 0，会被误判成「全部」
  const raw = window.localStorage.getItem("review-limit");
  if (raw === "100") {
    return 100;
  }
  if (raw === "0") {
    return 0;
  }
  return 50;
}

/** 可标注的字段：题目 / 答案 / 笔记 */
type MarkField = "question" | "answer" | "note";

interface PendingSelection {
  field: MarkField;
  start: number;
  end: number;
}

/** 一块节点在源文本里占多少字；公式整块按 data-src-len 算 */
function sourceLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node as Text).data.length;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const srcLen = (node as HTMLElement).dataset.srcLen;
    if (srcLen !== undefined) {
      return Number(srcLen) || 0;
    }
  }
  let total = 0;
  for (const child of Array.from(node.childNodes)) {
    total += sourceLength(child);
  }
  return total;
}

/**
 * 量出选区在容器源文本里的偏移。
 * 公式渲染后的 DOM 里有大量字形节点，不能直接量渲染文本长度，
 * 带 data-src-len 的公式整块按源长度计入。
 */
function textOffset(container: HTMLElement, node: Node, offset: number): number {
  let total = 0;
  let result: number | null = null;

  const visit = (current: Node): void => {
    if (result !== null) {
      return;
    }
    if (current.nodeType === Node.ELEMENT_NODE) {
      const srcLen = (current as HTMLElement).dataset.srcLen;
      if (srcLen !== undefined) {
        total += Number(srcLen) || 0;
        // 选区落进公式本身时整体算一块：用户要划的就是这个公式
        if (current.contains(node)) {
          result = total;
        }
        return;
      }
    }
    if (current === node) {
      if (current.nodeType === Node.TEXT_NODE) {
        result = total + offset;
        return;
      }
      for (const child of Array.from(current.childNodes).slice(0, offset)) {
        total += sourceLength(child);
      }
      result = total;
      return;
    }
    if (current.nodeType === Node.TEXT_NODE) {
      total += (current as Text).data.length;
      return;
    }
    for (const child of Array.from(current.childNodes)) {
      visit(child);
    }
  };

  visit(container);
  return result ?? 0;
}

/** 按分类分组，保持原来的到期顺序 */
function groupByCategory(items: Item[]): Array<{ category: string; items: Item[] }> {  const groups: Array<{ category: string; items: Item[] }> = [];
  for (const item of items) {
    const group = groups.find((candidate) => candidate.category === item.category);
    if (group) {
      group.items.push(item);
    } else {
      groups.push({ category: item.category, items: [item] });
    }
  }
  return groups;
}

/** 挖空文本：没揭晓时显示下划线，揭晓后把答案标黄 */
function ClozeText({ text, revealed }: { text: string; revealed: boolean }) {
  return (
    <>
      {parseCloze(text).map((segment, index) =>
        segment.blank ? (
          revealed ? (
            <mark className="cloze-answer" key={index}>
              {segment.text}
            </mark>
          ) : (
            <span className="cloze-blank" key={index}>
              ____
            </span>
          )
        ) : (
          <MarkedText text={segment.text} key={index} />
        ),
      )}
    </>
  );
}

export function Review() {
  const [items, setItems] = useState<Item[]>([]);
  // 未来 7 天的到期预测，只在概览里显示
  const [upcoming, setUpcoming] = useState<UpcomingDay[]>([]);
  // 会话队列是开始复习时的快照；已复习的条目会从 items 里消失，但队列不跟着变
  const [session, setSession] = useState<Item[]>([]);
  const [index, setIndex] = useState(0);
  const [limit, setLimit] = useState(readLimit);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  // 讲义条目揭晓答案时才读取页图，避免一次性加载所有图片
  const [pageImages, setPageImages] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  // 打开窗口先看今日概览，点「开始复习」才进入队列
  const [started, setStarted] = useState(false);
  // 复习轮次：review = 正常复习并写记录；retry = 错题重练，不写记录
  const [mode, setMode] = useState<"review" | "retry">("review");
  // 本轮没记住的条目，用于完成后重练
  const [wrong, setWrong] = useState<Item[]>([]);
  // 重练轮里仍然没记住的条目，可以继续收敛
  const [retryWrong, setRetryWrong] = useState<Item[]>([]);
  const [error, setError] = useState("");
  // 当前选中的文字，用于高亮/下划线；null 表示没有选区
  const [pending, setPending] = useState<PendingSelection | null>(null);
  // 上一步可撤销的操作：评价 / 明天再来 / 暂停；只留一步
  const [undo, setUndo] = useState<{ id: string; label: string; index: number } | null>(null);
  // 笔记编辑中的草稿，null 表示不在编辑状态
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  // 页图是否处于标注编辑状态；默认只读，点「标注」才进入
  const [annotating, setAnnotating] = useState(false);
  // AI 变体题：只做即时练习，不揭晓时不写任何数据
  const [aiQuestion, setAiQuestion] = useState<AiQuestion | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiRevealed, setAiRevealed] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiNotice, setAiNotice] = useState("");
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  // 评分提交锁，防止键盘连按重复写记录
  const gradingRef = useRef(false);

  const refresh = useCallback(async () => {
    const [due, forecast] = await Promise.all([
      window.ebbinghaus.listDue(),
      window.ebbinghaus.upcomingDue(),
    ]);
    setItems(due);
    setUpcoming(forecast);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void refresh();
    const offItems = window.ebbinghaus.onItemsChanged(() => void refresh());
    // 窗口重新打开时回到概览页
    const offReset = window.ebbinghaus.onReset(() => {
      setStarted(false);
      setMode("review");
      setSession([]);
      setIndex(0);
      setUndo(null);
      setWrong([]);
      setRetryWrong([]);
      setRevealed({});
      setPageImages({});
      setError("");
      setPending(null);
      setNoteDraft(null);
    });
    return () => {
      offItems();
      offReset();
    };
  }, [refresh]);

  function changeLimit(value: number): void {
    setLimit(value);
    window.localStorage.setItem("review-limit", String(value));
  }

  function startSession(): void {
    const queue = limit === 0 ? items : items.slice(0, limit);
    setMode("review");
    setSession(queue);
    setIndex(0);
    setUndo(null);
    setWrong([]);
    setRetryWrong([]);
    setRevealed({});
    setPageImages({});
    setError("");
    setPending(null);
    setNoteDraft(null);
    setStarted(true);
  }

  /** 错题重练：只过一遍，不写复习记录，不改变间隔 */
  function startRetry(queue: Item[]): void {
    setMode("retry");
    setSession(queue);
    setIndex(0);
    setUndo(null);
    setRetryWrong([]);
    setRevealed({});
    setPageImages({});
    setError("");
    setPending(null);
    setNoteDraft(null);
    setStarted(true);
  }

  /** 回到今日概览，清掉本轮错题 */
  function backToIntro(): void {
    setStarted(false);
    setMode("review");
    setUndo(null);
    setWrong([]);
    setRetryWrong([]);
    setRevealed({});
    setPageImages({});
    setError("");
    setPending(null);
    setNoteDraft(null);
  }

  async function reveal(item: Item): Promise<void> {
    setRevealed((current) => ({ ...current, [item.id]: true }));
    if (item.pageImage && !pageImages[item.id]) {
      try {
        const dataUrl = await window.ebbinghaus.readMedia(item.pageImage);
        setPageImages((current) => ({ ...current, [item.id]: dataUrl }));
      } catch {
        // 页图丢失时只显示正文，不打断复习
      }
    }
  }

  /** 把当前条目推到明天，并从本轮队列移除，不记录评价 */
  async function skipCurrent(): Promise<void> {
    if (!current) {
      return;
    }
    setError("");
    const target = current;
    const position = index;
    try {
      await window.ebbinghaus.postponeItem(target.id, 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return;
    }
    setUndo({ id: target.id, label: "已推到明天", index: position });
    dropCurrentFromQueue();
  }

  /** 暂停当前条目，从队列和未来的到期计划里移除 */
  async function suspendCurrent(): Promise<void> {
    if (!current) {
      return;
    }
    setError("");
    const target = current;
    const position = index;
    try {
      await window.ebbinghaus.updateItem(target.id, { suspended: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return;
    }
    setUndo({ id: target.id, label: "已暂停", index: position });
    dropCurrentFromQueue();
  }

  /** 撤销上一步：数据回滚到操作前，并把卡片拉回原位 */
  async function undoLast(): Promise<void> {
    if (!undo) {
      return;
    }
    const target = undo;
    setUndo(null);
    setError("");
    try {
      const restored = await window.ebbinghaus.undoLast();
      if (!restored) {
        return;
      }
      const item = restored.item;
      setSession((queue) => {
        const exists = queue.some((entry) => entry.id === item.id);
        if (exists) {
          return queue.map((entry) => (entry.id === item.id ? item : entry));
        }
        // 被移出队列的卡片（明天再来 / 暂停）按原位置插回去
        const at = Math.min(target.index, queue.length);
        return [...queue.slice(0, at), item, ...queue.slice(at)];
      });
      const position = session.findIndex((entry) => entry.id === item.id);
      setIndex(position >= 0 ? position : Math.min(target.index, session.length));
      setRevealed((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  function dropCurrentFromQueue(): void {
    const id = current?.id;
    setSession((queue) => queue.filter((item) => item.id !== id));
    setPending(null);
    setNoteDraft(null);
    setRevealed({});
    setPageImages({});
  }

  /** 基于当前卡片让模型换一个问法，只做即时练习 */
  async function generateVariant(): Promise<void> {
    if (!current || aiBusy) {
      return;
    }
    setAiBusy(true);
    setAiError("");
    setAiNotice("");
    setAiQuestion(null);
    setAiRevealed(false);
    try {
      const questions = await window.ebbinghaus.generateAiQuestions({
        kind: "item",
        title: current.question,
        content: current.answer,
        note: current.note,
        count: 1,
      });
      if (questions.length === 0) {
        setAiNotice("这张卡里没有可换的知识点，暂时出不了新题");
        return;
      }
      setAiQuestion(questions[0] ?? null);
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : "生成失败");
    } finally {
      setAiBusy(false);
    }
  }

  /** 把变体题加入复习，打 AI 标签，按新条目明天到期 */
  async function addVariant(): Promise<void> {
    if (!current || !aiQuestion) {
      return;
    }
    try {
      const result = await window.ebbinghaus.importItems([
        {
          type: "text",
          question: aiQuestion.question,
          answer: aiQuestion.answer,
          category: current.category,
          tags: [...(current.tags ?? []), "AI"],
          note: aiQuestion.source ? `AI 出题 · 依据：${aiQuestion.source}` : "AI 出题",
        },
      ]);
      setAiNotice(result.added > 0 ? "已加入复习，明天到期" : "这道题已经在库里了");
      setAiQuestion(null);
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : "加入复习失败");
    }
  }

  async function grade(item: Item, value: Grade): Promise<void> {
    // 连续按键或双击时只提交一次
    if (gradingRef.current) {
      return;
    }
    gradingRef.current = true;
    try {
      setError("");
      if (mode === "review") {
        const position = index;
        try {
          await window.ebbinghaus.reviewItem(item.id, value);
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught));
          return;
        }
        const label = GRADES.find((entry) => entry.grade === value)?.label ?? "";
        setUndo({ id: item.id, label: `已记为「${label}」`, index: position });
        if (value !== "remembered") {
          setWrong((current) => [...current, item]);
        }
      } else if (value !== "remembered") {
        // 重练不写复习记录，只把仍然没记住的留到下一轮
        setRetryWrong((current) => [...current, item]);
      }
      // 评价后清掉这张卡的揭晓状态，下一张从新状态开始
      setRevealed((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      setPageImages((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      setIndex((current) => current + 1);
      setPending(null);
      setNoteDraft(null);
    } finally {
      gradingRef.current = false;
    }
  }

  /** 在卡片上选中文字后，记录选区位置；只在可标注区域里生效 */
  function handleMouseUp(event: ReactMouseEvent<HTMLElement>): void {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setPending(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const root = event.currentTarget;
    if (!root.contains(range.commonAncestorContainer)) {
      setPending(null);
      return;
    }
    const startElement =
      range.startContainer.nodeType === Node.TEXT_NODE
        ? range.startContainer.parentElement
        : (range.startContainer as Element);
    const holder = startElement?.closest<HTMLElement>("[data-mark-field]");
    if (
      !holder ||
      !root.contains(holder) ||
      !holder.contains(range.startContainer) ||
      !holder.contains(range.endContainer)
    ) {
      setPending(null);
      return;
    }
    const field = holder.dataset.markField as MarkField | undefined;
    if (!field) {
      setPending(null);
      return;
    }
    const start = textOffset(holder, range.startContainer, range.startOffset);
    const end = textOffset(holder, range.endContainer, range.endOffset);
    setPending(end > start ? { field, start, end } : null);
  }

  /** 把当前选区包上标记，写回条目 */
  async function applyMark(kind: "highlight" | "underline"): Promise<void> {
    if (!pending || !current) {
      return;
    }
    const source =
      pending.field === "question"
        ? current.question
        : pending.field === "answer"
          ? current.answer
          : (current.note ?? "");
    const mark = kind === "highlight" ? "==" : "++";
    // 选区下标是在「去掉标记」的渲染文本上量的，换算回原文才能插到正确位置
    const start = renderedToSourceOffset(source, pending.start);
    const end = renderedToSourceOffset(source, pending.end);
    const selected = source.slice(start, end);
    if (!selected || selected.includes(mark)) {
      setPending(null);
      return;
    }
    const next = `${source.slice(0, start)}${mark}${selected}${mark}${source.slice(end)}`;
    const patch =
      pending.field === "question"
        ? { question: next }
        : pending.field === "answer"
          ? { answer: next }
          : { note: next };
    setPending(null);
    setError("");
    try {
      const updated = await window.ebbinghaus.updateItem(current.id, patch);
      // 会话里替换成最新内容，卡片立即显示标记
      setSession((queue) => queue.map((item) => (item.id === updated.id ? updated : item)));
      window.getSelection()?.removeAllRanges();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  /** 笔记输入框里给选中文字包标记 */
  function wrapNoteSelection(mark: string): void {
    const textarea = noteRef.current;
    if (!textarea || noteDraft === null) {
      return;
    }
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start === end) {
      setError("先选中要标记的文字");
      return;
    }
    const next = `${noteDraft.slice(0, start)}${mark}${noteDraft.slice(start, end)}${mark}${noteDraft.slice(end)}`;
    setNoteDraft(next);
    setError("");
    requestAnimationFrame(() => {
      textarea.focus();
      const cursor = end + mark.length * 2;
      textarea.setSelectionRange(cursor, cursor);
    });
  }

  /** 保存笔记；空内容表示删除笔记 */
  async function saveNote(): Promise<void> {
    if (!current || noteDraft === null) {
      return;
    }
    setError("");
    try {
      const updated = await window.ebbinghaus.updateItem(current.id, { note: noteDraft.trim() });
      setSession((queue) => queue.map((item) => (item.id === updated.id ? updated : item)));
      setNoteDraft(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  const current = session[index];
  const groups = groupByCategory(items);
  const overdueTotal = items.filter((item) => isOverdue(item)).length;
  const effectiveLimit = limit === 0 ? items.length : Math.min(limit, items.length);
  const capped = limit > 0 && items.length > limit;
  const finished = started && index >= session.length;

  // 换到下一张卡时退出标注，避免把上一页的编辑状态带过去
  useEffect(() => {
    setAnnotating(false);
    setAiQuestion(null);
    setAiRevealed(false);
    setAiError("");
    setAiNotice("");
  }, [current?.id]);

  // 普通知识卡的键盘操作：空格 / Enter 揭晓，1 / 2 / 3 评价（单词卡自己处理按键）
  useEffect(() => {
    function handleKey(event: KeyboardEvent): void {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      if (!started || finished || !current || pending || noteDraft !== null || annotating) {
        return;
      }
      if (current.kind === "word" && current.answer.trim()) {
        return;
      }
      const revealedNow = Boolean(revealed[current.id]);
      const canReveal = Boolean(
        current.answer || current.pageImage || current.kind === "cloze" || current.note,
      );
      if (!revealedNow) {
        if ((event.key === " " || event.key === "Enter") && canReveal) {
          event.preventDefault();
          void reveal(current);
        }
        return;
      }
      const picked = Number(event.key) - 1;
      if (Number.isInteger(picked) && picked >= 0 && picked < GRADES.length) {
        event.preventDefault();
        void grade(current, GRADES[picked].grade);
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });

  return (
    <div className="panel review">
      <header className="drag-region review-header">
        <div>
          <h1 className="panel-title">今日复习</h1>
          <p className="panel-hint">
            {!started && items.length === 0
              ? "全部完成"
              : !started
                ? "按遗忘曲线到期"
                : finished
                  ? mode === "retry"
                    ? "重练完成"
                    : "本轮完成"
                  : `${mode === "retry" ? "错题重练 · " : ""}${index + 1} / ${session.length} 条`}
          </p>
        </div>
        <div className="header-actions">
          <button
            className="link-button no-drag"
            onClick={() => window.ebbinghaus.openPractice()}
          >
            今日单词
          </button>
          <button
            className="link-button no-drag"
            onClick={() => window.ebbinghaus.openImport()}
          >
            讲义
          </button>
          <button
            className="icon-button no-drag"
            aria-label="关闭"
            onClick={() => window.ebbinghaus.hideWindow()}
          >
            ×
          </button>
        </div>
      </header>

      {!loaded ? null : !started && items.length === 0 ? (
        <div className="empty">
          <p>今天没有要复习的内容。</p>
          <button className="primary-button no-drag" onClick={() => window.ebbinghaus.openQuickAdd()}>
            去记一条
          </button>
        </div>
      ) : !started ? (
        <div className="review-intro">
          <p className="intro-title">今天的复习内容是：</p>
          <p className="intro-total">
            {items.length}
            <span> 条</span>
          </p>
          <p className="intro-note">
            按遗忘曲线，以下内容今天到期
            {overdueTotal > 0 ? `，其中 ${overdueTotal} 条已逾期` : ""}
          </p>
          <ul className="intro-categories">
            {groups.map((group) => {
              const overdue = group.items.filter((item) => isOverdue(item)).length;
              return (
                <li key={group.category}>
                  <span>{group.category}</span>
                  <span className="intro-count">
                    {group.items.length} 条{overdue > 0 ? ` · ${overdue} 条逾期` : ""}
                  </span>
                </li>
              );
            })}
          </ul>

          <div className="intro-upcoming">
            <p className="intro-subtitle">
              接下来 7 天
              {upcoming.every((day) => day.count === 0) ? " · 暂无新到期" : ""}
            </p>
            <div className="upcoming-days">
              {upcoming.map((day, index) => (
                <div
                  className={`upcoming-day${day.count === 0 ? " is-empty" : ""}`}
                  key={day.date}
                  title={day.date}
                >
                  <span className="upcoming-weekday">
                    {index === 0 ? "明天" : WEEKDAYS[day.weekday]}
                  </span>
                  <span className="upcoming-count">{day.count}</span>
                </div>
              ))}
            </div>
          </div>

          <label className="intro-limit">
            <span>本次最多</span>
            <select
              className="intro-limit-select"
              value={limit}
              onChange={(event) => changeLimit(Number(event.target.value))}
            >
              {LIMIT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <span className="meta">
              {capped ? `本次 ${effectiveLimit} 条，剩余下次继续` : `本次 ${effectiveLimit} 条`}
            </span>
          </label>

          <button className="primary-button no-drag" onClick={startSession}>
            开始复习
          </button>
        </div>
      ) : finished ? (
        <>
          {undo ? (
            <p className="undo-bar">
              <span>{undo.label}</span>
              <button className="link-button no-drag" onClick={() => void undoLast()}>
                撤销
              </button>
            </p>
          ) : null}
          {mode === "retry" ? (
          <div className="empty">
            <p>错题重练完成。</p>
            <p className="meta">
              {retryWrong.length > 0
                ? `还有 ${retryWrong.length} 条没记住。`
                : "这轮错题都记住了。"}
            </p>
            <div className="header-actions">
              {retryWrong.length > 0 ? (
                <button
                  className="primary-button no-drag"
                  onClick={() => startRetry(retryWrong)}
                >
                  再练这 {retryWrong.length} 条
                </button>
              ) : null}
              <button className="reveal-button no-drag" onClick={backToIntro}>
                回到概览
              </button>
            </div>
          </div>
        ) : (
          <div className="empty">
            <p>本轮复习完成。</p>
            <p className="meta">
              {wrong.length > 0 ? `本轮有 ${wrong.length} 条没记住。` : ""}
              {items.length > 0 ? `还有 ${items.length} 条到期。` : "今天的内容都过完了。"}
            </p>
            <div className="header-actions">
              {wrong.length > 0 ? (
                <button
                  className="primary-button no-drag"
                  onClick={() => startRetry(wrong)}
                >
                  再练这 {wrong.length} 条
                </button>
              ) : null}
              {items.length > 0 ? (
                <button
                  className={wrong.length > 0 ? "reveal-button no-drag" : "primary-button no-drag"}
                  onClick={startSession}
                >
                  再来一轮
                </button>
              ) : null}
              <button className="reveal-button no-drag" onClick={backToIntro}>
                回到概览
              </button>
            </div>
          </div>
          )}
        </>
      ) : current ? (
        <div className="card-list single-card-list">
          <div className="single-card-head">
            <p className="single-card-meta">
              {mode === "retry" ? "错题重练 · " : ""}
              {current.category} · {index + 1} / {session.length}
            </p>
            {mode === "review" ? (
              <div className="single-card-actions">
                <button className="link-button no-drag" onClick={() => void skipCurrent()}>
                  明天再来
                </button>
                <button className="link-button no-drag" onClick={() => void suspendCurrent()}>
                  暂停
                </button>
              </div>
            ) : null}
          </div>
          {undo ? (
            <p className="undo-bar">
              <span>{undo.label}</span>
              <button className="link-button no-drag" onClick={() => void undoLast()}>
                撤销
              </button>
            </p>
          ) : null}
          {error ? <p className="error-text">{error}</p> : null}

          {current.kind === "word" && current.answer.trim() ? (
            <WordCard key={current.id} item={current} onGrade={grade} practice={mode === "retry"} />
          ) : (
            <article className="card" key={current.id} onMouseUp={handleMouseUp}>
              {/* cloze 题干显示的是挖空/答案，和原文下标对不上，不开放划线 */}
              <p className="question" data-mark-field={current.kind === "cloze" ? undefined : "question"}>
                {current.kind === "cloze" ? (
                  <ClozeText text={current.question} revealed={Boolean(revealed[current.id])} />
                ) : (
                  <MarkedText text={current.question} />
                )}
              </p>
              {current.tags && current.tags.length > 0 ? (
                <div className="tag-list">
                  {current.tags.map((tag) => (
                    <span className="tag-chip" key={tag}>
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}
              {/* 重练不写复习记录，间隔信息没有意义 */}
              {mode === "review" ? (
                <p className="meta">
                  间隔 {current.intervalDays} 天 · 已复习 {current.history.length} 次
                  {current.lapses > 0 ? ` · 遗忘 ${current.lapses} 次` : ""}
                  {current.page ? ` · 第 ${current.page} 页` : ""}
                </p>
              ) : null}

              {current.answer || current.pageImage || current.kind === "cloze" || current.note ? (
                revealed[current.id] ? (
                  <div className={`unit-compare${current.pageImage ? " with-image" : ""}`}>
                    {current.answer ? (
                      <p className="answer" data-mark-field="answer">
                        <MarkedText text={current.answer} />
                      </p>
                    ) : null}
                    {current.pageImage ? (
                      pageImages[current.id] ? (
                        current.sourceId && current.page ? (
                          <div className="page-annotator-block">
                            <div className="page-annotator-head">
                              <span className="meta">第 {current.page} 页</span>
                              {annotating ? null : (
                                <button
                                  className="link-button no-drag"
                                  onClick={() => setAnnotating(true)}
                                >
                                  标注
                                </button>
                              )}
                            </div>
                            <PageAnnotator
                              sourceId={current.sourceId}
                              page={current.page}
                              imageUrl={pageImages[current.id]}
                              editable={annotating}
                              onDone={() => setAnnotating(false)}
                            />
                          </div>
                        ) : (
                          <img
                            className="page-image"
                            src={pageImages[current.id]}
                            alt={`第 ${current.page ?? ""} 页`}
                          />
                        )
                      ) : (
                        <p className="meta">页图加载中…</p>
                      )
                    ) : null}
                    {current.note ? (
                      <div className="card-note">
                        <b>笔记</b>
                        <p data-mark-field="note">
                          <MarkedText text={current.note} />
                        </p>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <button
                    className="reveal-button no-drag"
                    onClick={() => void reveal(current)}
                  >
                    显示答案
                  </button>
                )
              ) : null}

              {revealed[current.id] ? (
                <div className="ai-variant">
                  {aiQuestion ? (
                    <>
                      <p className="ai-variant-question">{aiQuestion.question}</p>
                      {aiRevealed ? (
                        <p className="answer">{aiQuestion.answer}</p>
                      ) : (
                        <button
                          className="reveal-button no-drag"
                          onClick={() => setAiRevealed(true)}
                        >
                          显示答案
                        </button>
                      )}
                      {aiRevealed && aiQuestion.source ? (
                        <p className="meta">依据：{aiQuestion.source}</p>
                      ) : null}
                      <p className="panel-hint">
                        这只是临时练习，不会自动保存；关闭或评分当前卡后就会丢弃。
                      </p>
                      <div className="format-toolbar">
                        <button className="link-button no-drag" onClick={() => void addVariant()}>
                          加入复习
                        </button>
                        <button
                          className="link-button no-drag"
                          onClick={() => setAiQuestion(null)}
                        >
                          关闭（丢弃）
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      className="reveal-button no-drag"
                      onClick={() => void generateVariant()}
                      disabled={aiBusy}
                    >
                      {aiBusy ? "AI 生成中…" : "再来一题"}
                    </button>
                  )}
                  {aiError ? (
                    <p className="error-text">
                      {aiError}
                      <button
                        className="link-button"
                        onClick={() => window.ebbinghaus.openSettings()}
                      >
                        打开 AI 设置
                      </button>
                    </p>
                  ) : null}
                  {aiNotice ? <p className="panel-hint">{aiNotice}</p> : null}
                </div>
              ) : null}

              {noteDraft !== null ? (
                <div className="note-editor">
                  <textarea
                    ref={noteRef}
                    className="note-input no-drag"
                    autoFocus
                    placeholder="给这张卡补一条笔记，可选中文字后加高亮/下划线"
                    value={noteDraft}
                    onChange={(event) => setNoteDraft(event.target.value)}
                  />
                  <div className="format-toolbar">
                    <button className="link-button no-drag" onClick={() => wrapNoteSelection("==")}>
                      高亮选中
                    </button>
                    <button className="link-button no-drag" onClick={() => wrapNoteSelection("++")}>
                      下划线选中
                    </button>
                    <button className="primary-button no-drag" onClick={() => void saveNote()}>
                      保存笔记
                    </button>
                    <button className="link-button no-drag" onClick={() => setNoteDraft(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <button className="note-button no-drag" onClick={() => setNoteDraft(current.note ?? "")}>
                  {current.note ? "编辑笔记" : "加笔记"}
                </button>
              )}

              {pending ? (
                <div className="format-toolbar">
                  <span className="meta">已选 {pending.end - pending.start} 字</span>
                  <button className="link-button no-drag" onClick={() => void applyMark("highlight")}>
                    高亮
                  </button>
                  <button className="link-button no-drag" onClick={() => void applyMark("underline")}>
                    下划线
                  </button>
                  <button
                    className="link-button no-drag"
                    onClick={() => {
                      setPending(null);
                      window.getSelection()?.removeAllRanges();
                    }}
                  >
                    取消
                  </button>
                </div>
              ) : null}

              <div className="grades">
                {GRADES.map(({ grade: value, label, className }) => (
                  <button
                    key={value}
                    className={`grade-button ${className} no-drag`}
                    onClick={() => void grade(current, value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="meta keyboard-hint">
                空格 / Enter 揭晓 · 1 忘了 · 2 模糊 · 3 记得
              </p>
            </article>
          )}
        </div>
      ) : null}
    </div>
  );
}
