// 快速录入窗：单条录入 + 多行粘贴批量导入 + 补录历史日期 + 单词批量录入
import { useEffect, useMemo, useRef, useState } from "react";
import { todayKey } from "../../lib/scheduler.ts";
import { parseInput } from "../../lib/parse-input.ts";
import { hasCloze } from "../../lib/cloze.ts";
import { lookupWord } from "../../lib/word-dict.ts";
import type { WordEntry } from "../../lib/types.ts";

/** 单词条目统一归到这个分类，复习时便于和普通知识点分开 */
const WORD_CATEGORY = "英语单词";

type Mode = "text" | "word";

/** 把粘贴内容切成去重后的单词：换行、逗号、分号、Tab 都算分隔符 */
function splitWordTerms(text: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const chunk of text.split(/[\n,，;；\t]+/)) {
    const term = chunk.trim();
    const key = term.toLowerCase();
    if (!term || seen.has(key)) {
      continue;
    }
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

export function QuickAdd() {
  const [mode, setMode] = useState<Mode>("text");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [showAnswer, setShowAnswer] = useState(false);
  // 默认今天；改成过去的日期即可补录当天学的内容
  const [learnedOn, setLearnedOn] = useState(() => todayKey());
  const [error, setError] = useState("");
  const questionRef = useRef<HTMLTextAreaElement | null>(null);

  // 单词模式：粘贴的原文 + 用户手动补的释义（key 为小写单词）
  const [wordText, setWordText] = useState("");
  const [meanings, setMeanings] = useState<Record<string, string>>({});
  // 核心词库没有的词，异步从全量词库补齐
  const [extraWords, setExtraWords] = useState<Record<string, WordEntry>>({});
  const [pendingLookups, setPendingLookups] = useState(0);
  const requestedWords = useRef<Set<string>>(new Set());

  useEffect(() => {
    questionRef.current?.focus();
    // 窗口每次重新打开时清空上一轮输入
    return window.ebbinghaus.onReset(() => {
      setMode("text");
      setQuestion("");
      setAnswer("");
      setShowAnswer(false);
      setLearnedOn(todayKey());
      setError("");
      setWordText("");
      setMeanings({});
      setExtraWords({});
      setPendingLookups(0);
      requestedWords.current.clear();
      questionRef.current?.focus();
    });
  }, []);

  // 单词模式内容更多，请求主进程把窗口调高
  useEffect(() => {
    window.ebbinghaus.resizeWindow(mode === "word" ? 580 : 360);
  }, [mode]);

  /** 解析单词输入：先查核心词库，查不到再用全量词库补 */
  const wordRows = useMemo(() => {
    return splitWordTerms(wordText).map((term) => {
      const key = term.toLowerCase();
      const entry = extraWords[key] ?? lookupWord(term);
      const custom = meanings[key];
      return {
        term,
        phonetic: entry?.phonetic ?? "",
        pos: entry?.pos ?? "",
        meaning: custom ?? entry?.translation ?? "",
        known: Boolean(entry),
        variant: entry?.variant,
      };
    });
  }, [wordText, meanings, extraWords]);

  // 全量词库在后台补全生僻词；已请求过的词不重复查
  useEffect(() => {
    const missing = splitWordTerms(wordText)
      .map((term) => term.toLowerCase())
      .filter((key) => !lookupWord(key) && !requestedWords.current.has(key));
    if (missing.length === 0) {
      return;
    }
    for (const key of missing) {
      requestedWords.current.add(key);
    }
    setPendingLookups((count) => count + missing.length);
    void window.ebbinghaus
      .lookupWords(missing)
      .then((result) => {
        setExtraWords((current) => {
          const next = { ...current };
          for (const [key, entry] of Object.entries(result)) {
            if (entry) {
              next[key] = entry;
            }
          }
          return next;
        });
      })
      .catch(() => {
        // 失败时允许下次输入重新查
        for (const key of missing) {
          requestedWords.current.delete(key);
        }
      })
      .finally(() => {
        setPendingLookups((count) => Math.max(0, count - missing.length));
      });
  }, [wordText]);

  function switchMode(next: Mode): void {
    setMode(next);
    setError("");
    if (next === "word") {
      window.setTimeout(() => questionRef.current?.focus(), 0);
    }
  }

  /** 点击变体提示时，把输入里的这个词换成另一种拼写 */
  function switchVariant(term: string, next: string): void {
    if (!next) {
      return;
    }
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, "i");
    setWordText((current) => current.replace(pattern, next));
    // 手动改过的释义跟着搬到新拼写，避免切换后丢失
    setMeanings((current) => {
      const from = term.toLowerCase();
      const to = next.toLowerCase();
      if (!(from in current)) {
        return current;
      }
      const { [from]: value, ...rest } = current;
      return { ...rest, [to]: value };
    });
  }

  async function saveText(): Promise<void> {
    // 解析规则：「计算机：」这类整行是分类名，其余行各算一条
    const parsed = parseInput(question);
    if (parsed.entries.length === 0 && parsed.categories.length === 0) {
      return;
    }

    setError("");
    try {
      // 先建分类，保证「只有分类、暂时没内容」也能保留
      for (const name of parsed.categories) {
        await window.ebbinghaus.createCategory(name);
      }

      const isSingleLine = !question.includes("\n");
      if (parsed.entries.length === 1 && parsed.categories.length === 0 && isSingleLine) {
        // 单行普通录入：沿用「加答案」输入框
        await window.ebbinghaus.addItem({
          question: parsed.entries[0].question,
          answer: answer.trim(),
          learnedOn,
          tags: parsed.entries[0].tags,
          kind: hasCloze(parsed.entries[0].question) ? "cloze" : "text",
        });
      } else {
        for (const entry of parsed.entries) {
          await window.ebbinghaus.addItem({
            question: entry.question,
            answer: entry.answer,
            learnedOn,
            category: entry.category,
            tags: entry.tags,
            kind: hasCloze(entry.question) ? "cloze" : "text",
          });
        }
      }
      window.ebbinghaus.hideWindow();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    }
  }

  /** 把选中的文字包上高亮或下划线标记 */
  function formatSelection(open: string, close: string): void {
    const textarea = questionRef.current;
    if (!textarea) {
      return;
    }
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start === end) {
      setError("先选中要标记的文字");
      return;
    }
    const selected = question.slice(start, end);
    setQuestion(
      `${question.slice(0, start)}${open}${selected}${close}${question.slice(end)}`,
    );
    setError("");
    requestAnimationFrame(() => {
      textarea.focus();
      const cursor = start + open.length + selected.length + close.length;
      textarea.setSelectionRange(cursor, cursor);
    });
  }

  async function saveWords(): Promise<void> {    if (wordRows.length === 0) {
      return;
    }
    if (pendingLookups > 0) {
      setError("正在查词，请稍候再保存");
      return;
    }
    const missing = wordRows.filter((row) => !row.meaning.trim());
    if (missing.length > 0) {
      setError(`这些词查不到释义，请手动填写：${missing.map((row) => row.term).join("、")}`);
      return;
    }

    setError("");
    try {
      for (const row of wordRows) {
        await window.ebbinghaus.addItem({
          question: row.term.toLowerCase(),
          answer: row.meaning.trim(),
          category: WORD_CATEGORY,
          learnedOn,
          kind: "word",
          phonetic: row.phonetic || undefined,
        });
      }
      // 保存后直接进入当天练习；练习不影响明天的正式复习
      window.ebbinghaus.openPractice();
      window.ebbinghaus.hideWindow();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    }
  }

  function handleKeyDown(event: React.KeyboardEvent): void {
    if (event.key === "Escape") {
      window.ebbinghaus.hideWindow();
      return;
    }
    if (mode === "text") {
      // Enter 保存，Shift+Enter 换行（换行是多行批量导入的前提）
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void saveText();
      }
      return;
    }
    // 单词模式下 Enter 用来换行，Ctrl+Enter 保存
    if (event.key === "Enter" && event.ctrlKey) {
      event.preventDefault();
      void saveWords();
    }
  }

  const dateRow = (
    <div className="form-row">
      <label className="date-field no-drag">
        <span>学习日期</span>
        <input
          className="date-input"
          type="date"
          value={learnedOn}
          max={todayKey()}
          onChange={(event) => setLearnedOn(event.target.value)}
        />
      </label>
      {mode === "text" && !showAnswer ? (
        <button className="link-button no-drag" onClick={() => setShowAnswer(true)}>
          + 加答案
        </button>
      ) : null}
    </div>
  );

  return (
    <div className="panel quick-add" onKeyDown={handleKeyDown}>
      <header className="drag-region">
        <span className="panel-title">记一条</span>
        <div className="mode-tabs no-drag">
          <button
            className={`mode-tab${mode === "text" ? " active" : ""}`}
            onClick={() => switchMode("text")}
          >
            知识点
          </button>
          <button
            className={`mode-tab${mode === "word" ? " active" : ""}`}
            onClick={() => switchMode("word")}
          >
            单词
          </button>
        </div>
      </header>

      {mode === "text" ? (
        <>
          <textarea
            ref={questionRef}
            className="question-input no-drag"
            rows={2}
            placeholder="今天学到了什么？"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />

          <div className="format-toolbar no-drag">
            <button className="link-button" onClick={() => formatSelection("==", "==")}>
              高亮选中
            </button>
            <button className="link-button" onClick={() => formatSelection("++", "++")}>
              下划线选中
            </button>
            <span className="meta">先选中文字，再点按钮</span>
          </div>

          <div className="input-hint no-drag">
            <p>
              <b>分类：</b>单独一行写「计算机：」，下面的内容都归入这个分类
            </p>
            <p>
              <b>问答：</b>一行写「闭包 || 函数和词法作用域的组合」，Tab 也能分隔
            </p>
            <p>
              <b>标签：</b>单独一行写「标签：医学, 解剖」，后续条目都会带上
            </p>
            <p>
              <b>挖空：</b>用「{`{{c1::关键词}}`}」包住要考的内容，复习时自动变成填空题
            </p>
            <p>
              <b>标记：</b>选中文字后点「高亮选中」或「下划线选中」，复习时自动显示样式
            </p>
            <p>
              <b>保存：</b>Enter 保存，Shift+Enter 换行
            </p>
          </div>

          {dateRow}

          {showAnswer ? (
            <input
              className="answer-input no-drag"
              autoFocus
              placeholder="答案（可选）"
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
            />
          ) : null}
        </>
      ) : (
        <>
          <textarea
            ref={questionRef}
            className="question-input no-drag"
            rows={2}
            placeholder="粘贴英文单词，每行一个，也可用逗号分隔"
            value={wordText}
            onChange={(event) => setWordText(event.target.value)}
          />

          {dateRow}

          {wordRows.length > 0 ? (
            <div className="word-list no-drag">
              {wordRows.map((row) => {
                const key = row.term.toLowerCase();
                const variant = row.variant;
                return (
                  <div className="word-row" key={key}>
                    <div className="word-term">
                      <span className="word-name">{row.term}</span>
                      {row.phonetic ? (
                        <span className="word-phonetic">/{row.phonetic}/</span>
                      ) : null}
                      {row.pos ? <span className="word-pos">{row.pos}.</span> : null}
                      {row.known ? null : <span className="word-unknown">未收录</span>}
                    </div>
                    {variant ? (
                      <button
                        type="button"
                        className="word-variant no-drag"
                        onClick={() => switchVariant(row.term, variant.word)}
                      >
                        {variant.label}：{variant.word}
                      </button>
                    ) : null}
                    <input
                      className="answer-input"
                      placeholder="中文释义（必填）"
                      value={row.meaning}
                      onChange={(event) =>
                        setMeanings((current) => ({ ...current, [key]: event.target.value }))
                      }
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="footnote">
              内置 63.9 万词；常用词即时显示，生僻词会自动补全，查不到的可手动填释义。
            </p>
          )}

          <div className="word-actions">
            <span className="footnote">
              {pendingLookups > 0 ? "正在查词…" : "Ctrl+Enter 保存"}
            </span>
            <button
              className="primary-button no-drag"
              disabled={pendingLookups > 0}
              onClick={() => void saveWords()}
            >
              保存{wordRows.length > 0 ? ` ${wordRows.length} 个` : ""}
            </button>
          </div>
        </>
      )}

      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}
