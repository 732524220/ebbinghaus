// 管理窗：搜索、编辑、删除条目，导出 JSON/CSV 备份，或从备份恢复
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Item } from "../../lib/types.ts";
import { DEFAULT_CATEGORY } from "../../lib/scheduler.ts";
import { clozeToPlain } from "../../lib/cloze.ts";
import { parseImportCsv, splitTags, type ImportResult } from "../../lib/csv.ts";
import { MarkedText } from "./MarkedText";

/** 一次最多渲染多少行，避免几千条时卡顿 */
const PAGE_SIZE = 200;

/** 去掉 Electron IPC 包装，只留可读的错误信息 */
function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}

export function Manage() {
  const [items, setItems] = useState<Item[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [tag, setTag] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [phonetic, setPhonetic] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [note, setNote] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [importPreview, setImportPreview] = useState<ImportResult | null>(null);
  const [importFileName, setImportFileName] = useState("");
  const [importBusy, setImportBusy] = useState(false);

  const refresh = useCallback(async () => {
    const [list, cats] = await Promise.all([
      window.ebbinghaus.listItems(),
      window.ebbinghaus.listCategories(),
    ]);
    setItems(list);
    setCategories(cats);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void refresh();
    const offItems = window.ebbinghaus.onItemsChanged(() => void refresh());
    const offReset = window.ebbinghaus.onReset(() => void refresh());
    return () => {
      offItems();
      offReset();
    };
  }, [refresh]);

  // 搜索、分类和标签筛选都在本地做，数据量到几万条也不慢
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return items
      .filter((item) => !category || item.category === category)
      .filter(
        (item) =>
          !tag ||
          (item.tags ?? []).some(
            (candidate) => candidate === tag || candidate.startsWith(`${tag}/`),
          ),
      )
      .filter((item) => {
        if (!keyword) {
          return true;
        }
        return [item.question, item.answer, item.category, item.note ?? "", item.phonetic ?? ""]
          .concat(item.tags ?? [])
          .some((text) => text.toLowerCase().includes(keyword));
      })
      .sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1));
  }, [items, query, category, tag]);

  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const item of items) {
      for (const name of item.tags ?? []) {
        tags.add(name);
      }
    }
    return [...tags].sort((left, right) => left.localeCompare(right, "zh-CN"));
  }, [items]);

  const visible = filtered.slice(0, PAGE_SIZE);

  // 预览时先算出有多少条和现有内容重复，真正导入时主进程还会再挡一次
  const importDuplicates = useMemo(() => {
    if (!importPreview) {
      return 0;
    }
    const keys = new Set(
      items.map((item) => `${item.category}\u0000${item.question.trim().toLowerCase()}`),
    );
    return importPreview.rows.filter((row) => {
      const categoryName = row.category.trim() || DEFAULT_CATEGORY;
      return keys.has(`${categoryName}\u0000${row.question.trim().toLowerCase()}`);
    }).length;
  }, [items, importPreview]);

  function startEdit(item: Item): void {
    setEditing(item);
    setQuestion(item.question);
    setAnswer(item.answer);
    setPhonetic(item.phonetic ?? "");
    setTagInput((item.tags ?? []).join(", "));
    setNote(item.note ?? "");
    setEditCategory(item.category);
    setError("");
    setMessage("");
  }

  async function saveEdit(): Promise<void> {
    if (!editing) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      await window.ebbinghaus.updateItem(editing.id, {
        question,
        answer,
        category: editCategory,
        tags: splitTags(tagInput),
        note,
        ...(editing.kind === "word" ? { phonetic } : {}),
      });
      setEditing(null);
      setMessage("已保存");
      await refresh();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function toggleSuspend(item: Item): Promise<void> {
    setError("");
    setMessage("");
    try {
      await window.ebbinghaus.updateItem(item.id, { suspended: !item.suspended });
      setMessage(item.suspended ? "已恢复，会重新进入复习队列" : "已暂停，不再进入复习队列");
      await refresh();
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  async function remove(item: Item): Promise<void> {
    const label = item.question || item.answer || "这条记录";
    if (!window.confirm(`删除「${label}」？删除后复习历史和排期一起消失，无法撤销。`)) {
      return;
    }
    setError("");
    setMessage("");
    try {
      await window.ebbinghaus.deleteItem(item.id);
      setMessage("已删除");
      await refresh();
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  async function exportAs(format: "backup" | "csv"): Promise<void> {
    setError("");
    setMessage(format === "backup" ? "正在打包，请稍候…" : "");
    try {
      const path = await window.ebbinghaus.exportItems(format);
      setMessage(path ? `已导出到 ${path}` : "");
    } catch (caught) {
      setMessage("");
      setError(errorText(caught));
    }
  }

  async function restore(): Promise<void> {
    if (
      !window.confirm(
        "恢复备份会覆盖当前全部条目、分类、讲义、页图与手写标注，且无法撤销。确定继续吗？",
      )
    ) {
      return;
    }
    setError("");
    setMessage("正在恢复，请稍候…");
    try {
      const result = await window.ebbinghaus.restoreBackup();
      if (result) {
        setMessage(`已恢复 ${result.items} 条（含讲义与标注）`);
        await refresh();
      } else {
        setMessage("");
      }
    } catch (caught) {
      setMessage("");
      setError(errorText(caught));
    }
  }

  async function downloadTemplate(): Promise<void> {
    setError("");
    setMessage("");
    try {
      const path = await window.ebbinghaus.saveCsvTemplate();
      if (path) {
        setMessage(`模板已保存到 ${path}`);
      }
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  async function pickImport(): Promise<void> {
    setError("");
    setMessage("");
    try {
      const file = await window.ebbinghaus.pickCsv();
      if (!file) {
        return;
      }
      const preview = parseImportCsv(file.text);
      setImportFileName(file.fileName);
      setImportPreview(preview);
      if (preview.errors.length > 0 && preview.rows.length === 0) {
        setError("文件里没有可导入的行，先看预览里的错误");
      }
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  /** Anki 牌组由主进程解析，拿到的就是和 CSV 一样的导入预览 */
  async function pickAnki(): Promise<void> {
    setError("");
    setMessage("");
    try {
      const file = await window.ebbinghaus.pickAnki();
      if (!file) {
        return;
      }
      setImportFileName(file.fileName);
      setImportPreview(file.result);
      if (file.result.rows.length === 0) {
        setError("这个牌组里没有可导入的文字笔记");
      }
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  async function confirmImport(): Promise<void> {
    if (!importPreview || importPreview.rows.length === 0) {
      return;
    }
    setImportBusy(true);
    setError("");
    try {
      const result = await window.ebbinghaus.importItems(importPreview.rows);
      setImportPreview(null);
      setMessage(`导入完成：新增 ${result.added} 条，跳过 ${result.skipped} 条`);
      await refresh();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setImportBusy(false);
    }
  }

  // 编辑框里按 Esc 取消，Ctrl+Enter 保存
  useEffect(() => {
    if (!editing) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setEditing(null);
      }
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        void saveEdit();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const hint =
    filtered.length > PAGE_SIZE
      ? `匹配 ${filtered.length} 条，显示前 ${PAGE_SIZE} 条，输入关键词缩小范围`
      : `共 ${filtered.length} 条`;

  return (
    <div className="panel manage">
      <header className="drag-region review-header">
        <div>
          <h1 className="panel-title">条目管理</h1>
          <p className="panel-hint">{hint}</p>
        </div>
        <div className="header-actions">
          <button
            className="icon-button no-drag"
            aria-label="关闭"
            onClick={() => window.ebbinghaus.hideWindow()}
          >
            ×
          </button>
        </div>
      </header>

      <div className="manage-toolbar no-drag">
        <input
          className="question-input manage-search"
          placeholder="搜索问题、答案、标签或笔记…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          className="question-input manage-select"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
        >
          <option value="">全部分类</option>
          {categories.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
          <option value="未分类">未分类</option>
        </select>
        <select
          className="question-input manage-select"
          value={tag}
          onChange={(event) => setTag(event.target.value)}
        >
          <option value="">全部标签</option>
          {allTags.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button className="reveal-button" onClick={() => void pickImport()}>
          导入 CSV
        </button>
        <button className="reveal-button" onClick={() => void pickAnki()}>
          导入 Anki
        </button>
        <button className="reveal-button" onClick={() => void downloadTemplate()}>
          下载模板
        </button>
        <button className="reveal-button" onClick={() => void exportAs("backup")}>
          导出完整备份
        </button>
        <button className="reveal-button" onClick={() => void exportAs("csv")}>
          导出 CSV
        </button>
        <button className="reveal-button" onClick={() => void restore()}>
          恢复备份
        </button>
        <button className="reveal-button" onClick={() => window.ebbinghaus.openDataDir()}>
          打开数据目录
        </button>
      </div>

      <p className="panel-hint">
        ZIP 完整备份包含条目、讲义原文件、页图与手写标注；CSV 只含文字内容，不含排期与讲义。
        导入支持逗号或 Tab 分隔，Anki 可直接导出 CSV/TSV，或直接导入 .apkg 牌组（只取文字、标签和牌组名）。
      </p>

      {message ? <p className="manage-message">{message}</p> : null}
      {error && !editing && !importPreview ? <p className="error-text">{error}</p> : null}

      {!loaded ? null : visible.length === 0 ? (
        <div className="empty">
          <p>{items.length === 0 ? "还没有条目，去录入一条吧。" : "没有匹配的条目。"}</p>
        </div>
      ) : (
        <div className="manage-list">
          {visible.map((item) => (
            <div className="manage-row" key={item.id}>
              <div className="manage-main">
                <div className="manage-question">
                  {item.kind === "word" ? <span className="manage-badge">词</span> : null}
                  {item.kind === "cloze" ? <span className="manage-badge">填</span> : null}
                  {item.kind === "cloze" ? (
                    clozeToPlain(item.question)
                  ) : (
                    <MarkedText text={item.question || "（无内容）"} />
                  )}
                </div>
                <div className="manage-answer">
                  <MarkedText text={item.answer || "（无答案）"} />
                </div>
                {item.tags && item.tags.length > 0 ? (
                  <div className="tag-list">
                    {item.tags.map((name) => (
                      <span className="tag-chip" key={name}>
                        {name}
                      </span>
                    ))}
                  </div>
                ) : null}
                {item.note ? (
                  <div className="manage-note">
                    <MarkedText text={item.note} />
                  </div>
                ) : null}
                <div className="manage-meta">
                  {item.suspended ? <span className="tag-chip manage-suspended">已暂停</span> : null}
                  {item.category} · 到期 {item.dueDate} · 间隔 {item.intervalDays} 天
                </div>
              </div>
              <div className="manage-actions">
                <button className="reveal-button" onClick={() => void toggleSuspend(item)}>
                  {item.suspended ? "恢复" : "暂停"}
                </button>
                <button className="reveal-button" onClick={() => startEdit(item)}>
                  编辑
                </button>
                <button className="reveal-button danger" onClick={() => void remove(item)}>
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editing ? (
        <div className="modal-backdrop no-drag">
          <div className="modal">
            <h2 className="modal-title">编辑条目</h2>
            <p className="panel-hint">标记语法：==高亮==、++下划线++，复习时自动显示样式。</p>
            <label className="field">
              <span>{editing.kind === "word" ? "单词" : "问题或内容"}</span>
              <textarea
                className="question-input"
                rows={3}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
              />
            </label>
            <label className="field">
              <span>{editing.kind === "word" ? "释义" : "答案"}</span>
              <textarea
                className="question-input"
                rows={4}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
              />
            </label>
            {editing.kind === "word" ? (
              <label className="field">
                <span>音标</span>
                <input
                  className="question-input"
                  placeholder="可留空，例如 /əˈbændən/"
                  value={phonetic}
                  onChange={(event) => setPhonetic(event.target.value)}
                />
              </label>
            ) : null}
            <label className="field">
              <span>标签</span>
              <input
                className="question-input"
                placeholder="用逗号分隔，例如：医学, 解剖/骨骼"
                value={tagInput}
                onChange={(event) => setTagInput(event.target.value)}
              />
            </label>
            <label className="field">
              <span>笔记</span>
              <textarea
                className="question-input"
                rows={3}
                placeholder="口诀、易错点、补充说明；不参与出题"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <label className="field">
              <span>分类</span>
              <input
                className="question-input"
                list="manage-categories"
                value={editCategory}
                onChange={(event) => setEditCategory(event.target.value)}
              />
              <datalist id="manage-categories">
                {categories.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </label>
            {error ? <p className="error-text">{error}</p> : null}
            <div className="modal-actions">
              <button className="reveal-button" disabled={busy} onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="primary-button" disabled={busy} onClick={() => void saveEdit()}>
                保存
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {importPreview ? (
        <div className="modal-backdrop no-drag">
          <div className="modal">
            <h2 className="modal-title">导入预览 · {importFileName}</h2>
            <p className="panel-hint">
              共 {importPreview.total} 行，可导入 {importPreview.rows.length} 条，错误{" "}
              {importPreview.errors.length} 条，重复 {importDuplicates} 条（导入时自动跳过）
            </p>
            {importPreview.errors.length > 0 ? (
              <ul className="import-errors">
                {importPreview.errors.slice(0, 8).map((issue) => (
                  <li key={`${issue.line}-${issue.message}`}>
                    第 {issue.line} 行：{issue.message}
                  </li>
                ))}
                {importPreview.errors.length > 8 ? (
                  <li>还有 {importPreview.errors.length - 8} 条错误未显示</li>
                ) : null}
              </ul>
            ) : null}
            {error ? <p className="error-text">{error}</p> : null}
            <div className="modal-actions">
              <button
                className="reveal-button"
                disabled={importBusy}
                onClick={() => setImportPreview(null)}
              >
                取消
              </button>
              <button
                className="primary-button"
                disabled={importBusy || importPreview.rows.length === 0}
                onClick={() => void confirmImport()}
              >
                确认导入
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
