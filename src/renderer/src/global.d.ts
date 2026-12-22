// 预加载脚本暴露给渲染层的接口类型声明
import type { Grade, Heading, HeadingDraft, Item, Source, UndoKind, WordEntry } from "../../lib/types.ts";
import type { ImportResult, ImportRow } from "../../lib/csv.ts";
import type { AnnotationDoc } from "../../lib/annotations.ts";
import type { UpdateState } from "../../lib/update.ts";
import type {
  AiConfigInput,
  AiConfigView,
  AiGenerateInput,
  AiQuestion,
  AiTestResult,
} from "../../lib/ai.ts";

export interface EbbinghausApi {
  addItem(input: {
    question: string;
    answer?: string;
    learnedOn?: string;
    category?: string;
    kind?: "text" | "word" | "cloze";
    phonetic?: string;
    tags?: string[];
    note?: string;
  }): Promise<Item>;
  createCategory(name: string): Promise<string[]>;
  listCategories(): Promise<string[]>;
  listItems(): Promise<Item[]>;
  updateItem(
    id: string,
    patch: {
      question?: string;
      answer?: string;
      category?: string;
      phonetic?: string;
      tags?: string[];
      note?: string;
      suspended?: boolean;
    },
  ): Promise<Item>;
  postponeItem(id: string, days: number): Promise<Item>;
  deleteItem(id: string): Promise<void>;
  exportItems(format: "backup" | "csv"): Promise<string | null>;
  restoreBackup(): Promise<{ items: number } | null>;
  pickCsv(): Promise<{ fileName: string; text: string } | null>;
  pickAnki(): Promise<{ fileName: string; result: ImportResult } | null>;
  saveCsvTemplate(): Promise<string | null>;
  importItems(rows: ImportRow[]): Promise<{ added: number; skipped: number }>;
  listDue(): Promise<Item[]>;
  reviewItem(id: string, grade: Grade): Promise<Item>;
  undoLast(): Promise<{ kind: UndoKind; item: Item } | null>;
  dueCount(): Promise<number>;
  upcomingDue(): Promise<Array<{ date: string; weekday: number; count: number }>>;
  listTodayWords(): Promise<Item[]>;
  lookupWords(terms: string[]): Promise<Record<string, WordEntry | null>>;
  pickSource(): Promise<{ fileName: string; data: Uint8Array } | null>;
  createSource(input: {
    fileName: string;
    data: Uint8Array;
    pageCount: number;
    headings: HeadingDraft[];
    kind?: "pdf" | "docx" | "md";
  }): Promise<{ source: Source; headings: Heading[] }>;
  listSources(): Promise<Source[]>;
  listHeadings(sourceId: string): Promise<Heading[]>;
  readSource(sourceId: string): Promise<Uint8Array>;
  updateHeadings(sourceId: string, headings: HeadingDraft[]): Promise<Heading[]>;
  deleteSource(sourceId: string): Promise<void>;
  createUnits(input: {
    sourceId: string;
    headingIds: string[];
    learnedOn?: string;
    images?: Record<string, string>;
  }): Promise<Item[]>;
  readMedia(relative: string): Promise<string>;
  getAnnotations(sourceId: string, page: number): Promise<AnnotationDoc>;
  saveAnnotations(sourceId: string, page: number, doc: AnnotationDoc): Promise<void>;
  hideWindow(): void;
  resizeWindow(height: number): void;
  openQuickAdd(): void;
  openReview(): void;
  openPractice(): void;
  openImport(): void;
  openManage(): void;
  openDataDir(): void;
  onItemsChanged(callback: () => void): () => void;
  onReset(callback: () => void): () => void;
  onUpdateState(callback: (state: UpdateState) => void): () => void;
  openUpdatePage(): void;
  getAiConfig(): Promise<AiConfigView>;
  saveAiConfig(input: AiConfigInput): Promise<AiConfigView>;
  testAiConnection(input: AiConfigInput): Promise<AiTestResult>;
  generateAiQuestions(input: AiGenerateInput): Promise<AiQuestion[]>;
  cancelAi(): void;
  onAiProgress(callback: (progress: { done: number; total: number }) => void): () => void;
  openSettings(): void;
}

declare global {
  interface Window {
    ebbinghaus: EbbinghausApi;
  }
}
