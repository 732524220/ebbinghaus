// 项目：艾宾浩斯 —— AI 出题
// 只支持 OpenAI 兼容接口。提示词、响应解析和请求都放在这里，便于单测。
// 这里不碰 Electron；主进程负责读取配置、加密密钥和发起调用。
import type { Item } from "./types.ts";
import { hasCloze } from "./cloze.ts";

/** 题型：挖空 / 问答 / 大题 */
export type AiQuestionType = "cloze" | "qa" | "long";

export interface AiQuestion {
  question: string;
  answer: string;
  /** 模型标注的原文依据，可选 */
  source?: string;
}

export type AiMessageRole = "system" | "user" | "assistant";

export interface AiMessage {
  role: AiMessageRole;
  content: string;
}

export interface AiConfigView {
  baseUrl: string;
  model: string;
  /** 是否已经保存了密钥；密钥本身不会传给渲染层 */
  hasKey: boolean;
  timeoutMs: number;
}

export interface AiConfigInput {
  baseUrl: string;
  model: string;
  /** 留空表示沿用已保存的密钥 */
  apiKey?: string;
  timeoutMs: number;
  /** 清空已保存的密钥 */
  clearKey?: boolean;
}

export interface AiGenerateInput {
  /** headings = 按讲义标题批量出题；scan = 分块扫完整本；item = 按当前复习卡出一题 */
  kind: "headings" | "scan" | "item";
  /** 题型，默认问答 */
  type?: AiQuestionType;
  title: string;
  content: string;
  /** scan 模式下按块切好的正文，逐块请求 */
  chunks?: AiScanChunk[];
  /** 单题模式下带上卡片笔记 */
  note?: string;
  count: number;
}

/** 扫描时的一块正文 */
export interface AiScanChunk {
  title: string;
  content: string;
}

export interface AiTestResult {
  ok: boolean;
  message: string;
}

export const AI_MAX_COUNT = 15;
export const AI_MAX_INPUT_CHARS = 12_000;
export const AI_DEFAULT_TIMEOUT = 60_000;
export const AI_MIN_TIMEOUT = 5_000;
export const AI_MAX_TIMEOUT = 300_000;

const SYSTEM_PROMPT = [
  "你是严格的出题助手，为间隔重复复习卡出题。",
  "只能依据用户提供的资料出题，禁止引入资料之外的事实。",
  "答案必须能在资料原文中找到依据，并在 source 字段引用对应的原文片段。",
  "题目必须考察学科知识点：定义、定理、条件、公式、计算方法、适用情形或易错点。",
  "严禁对资料本身提问，例如「资料提出了什么要求」「本文讲了什么」「作者想强调什么」——这类元问题一律不要。",
  "每道题必须能合上资料回答；需要回看原文才能答的不算好题。",
  "答案要短而准，控制在 80 字内，能直接背下来。",
  '如果资料里没有可考的知识点（只有教学要求、目录、过渡句），返回 {"questions":[]}，不要硬凑。',
  "反例（不要这样出）：问「资料对函数的概念提出了什么层次的要求」，答「要求理解函数的概念」。",
  "正例：问「函数在某点连续需要满足哪三个条件」，答「在该点有定义、该点极限存在、极限值等于函数值」。",
  '只输出 JSON，不要 Markdown 代码块，也不要解释。格式：{"questions":[{"question":"题目","answer":"答案","source":"原文片段"}]}',
].join("\n");

/** 挖空：只从原文摘句，答案由原文保证，不需要模型编 */
const CLOZE_PROMPT = [
  "你是挖空卡片编辑，只负责从资料里挑句子和挖空，不负责改写。",
  "只能抄录资料里的原句，禁止改写、补写或引入资料之外的内容。",
  "把关键术语、公式片段或结论用 {{c1::...}} 包起来，其余文字保持原样。",
  "一句只挖一个空，挖在必须背下来的地方：定义里的术语、定理的条件、公式的某一项。",
  "公式必须在一行里完整出现才挖；被换行截断、只剩半截的公式整句跳过，不要拼凑。",
  "answer 固定为空字符串，source 放没挖空的完整原句。",
  '资料里找不到能独立成句的表述时返回 {"questions":[]}，不要硬凑。',
  "示例：question 为「函数在某点连续的充要条件是 {{c1::极限值等于函数值}}。」",
  '只输出 JSON，不要 Markdown 代码块，也不要解释。格式：{"questions":[{"question":"题目","answer":"","source":"原文片段"}]}',
].join("\n");

/** 大题：计算、证明、推导，答案必须给步骤 */
const LONG_PROMPT = [
  "你是严格的出题助手，为间隔重复复习卡出大题（计算、证明、推导）。",
  "只能依据用户提供的资料出题，禁止引入资料之外的知识。",
  "answer 要给完整解答：关键步骤加最终结果，不能只给结论。",
  "source 引用资料里对应的定义、定理或例题。",
  '拿不准自己算得对不对时返回 {"questions":[]}，不要硬编。',
  '只输出 JSON，不要 Markdown 代码块，也不要解释。格式：{"questions":[{"question":"题目","answer":"解答","source":"原文片段"}]}',
].join("\n");

/** 按题型取系统提示词 */
function systemPromptFor(type: AiQuestionType): string {
  if (type === "cloze") {
    return CLOZE_PROMPT;
  }
  if (type === "long") {
    return LONG_PROMPT;
  }
  return SYSTEM_PROMPT;
}

/** 按题型给的用户指令 */
function askFor(type: AiQuestionType, count: number): string[] {
  if (type === "cloze") {
    return [
      `请从以上资料里摘出 ${count} 句做挖空卡片。`,
      "每句只挖一个空，保留原句的其余文字。",
    ];
  }
  if (type === "long") {
    return [
      `请基于以上资料出 ${count} 道大题，覆盖计算、证明或推导。`,
      "答案要能直接对照，写清关键步骤。",
    ];
  }
  return [
    `请基于以上资料出 ${count} 道中文问答题。`,
    "只考资料里的学科知识点；不要问资料本身写了什么、提出了什么要求。",
    "资料里没有可考内容时返回空的 questions 数组。",
  ];
}

/** 挖空题必须真的带挖空标记，否则模型等于没按格式输出 */
export function filterByType(questions: AiQuestion[], type: AiQuestionType): AiQuestion[] {
  if (type !== "cloze") {
    return questions;
  }
  return questions.filter((question) => hasCloze(question.question));
}

/** 控制题量，防止用户在输入框里手填出离谱的数字 */
export function clampCount(value: number): number {
  if (!Number.isFinite(value)) {
    return 5;
  }
  return Math.min(AI_MAX_COUNT, Math.max(1, Math.round(value)));
}

/** 超出上限时直接截断，宁可少给一点上下文，也不要超 token 报错 */
export function truncateInput(text: string): string {
  const value = text.trim();
  return value.length > AI_MAX_INPUT_CHARS ? value.slice(0, AI_MAX_INPUT_CHARS) : value;
}

/** 扫描时每段的字符上限，留出提示词与回答的余量 */
export const AI_SCAN_CHUNK_CHARS = 6000;

/** 尽量在换行处断开，别把一句话劈成两半 */
function cutEnd(text: string, start: number, limit: number): number {
  const hardEnd = Math.min(text.length, start + limit);
  if (hardEnd >= text.length) {
    return text.length;
  }
  const breakAt = text.lastIndexOf("\n", hardEnd);
  return breakAt > start + limit * 0.6 ? breakAt : hardEnd;
}

/** 把选中的多个标题正文切成若干段，超长标题按字符上限拆开 */
export function planChunks(parts: AiScanChunk[], limit = AI_SCAN_CHUNK_CHARS): AiScanChunk[] {
  const chunks: AiScanChunk[] = [];
  for (const part of parts) {
    const text = part.content.trim();
    if (!text) {
      continue;
    }
    if (text.length <= limit) {
      chunks.push({ title: part.title, content: text });
      continue;
    }
    let index = 0;
    let start = 0;
    while (start < text.length) {
      const end = cutEnd(text, start, limit);
      index += 1;
      chunks.push({
        title: `${part.title}（第 ${index} 段）`,
        content: text.slice(start, end).trim(),
      });
      start = end;
    }
  }
  return chunks;
}

/** 按字符占比把题量分给各段，每段至少 1 题 */
export function allocateCount(chunks: AiScanChunk[], total: number): number[] {
  const weights = chunks.map((chunk) => chunk.content.length);
  const sum = weights.reduce((left, right) => left + right, 0) || 1;
  const counts = weights.map((weight) => Math.max(1, Math.round((total * weight) / sum)));
  let extra = counts.reduce((left, right) => left + right, 0) - total;
  // 段数多于题量时无法压到目标值，这里只把多出来的从最重的段里扣，扣到 1 为止
  while (extra > 0) {
    let heaviest = 0;
    for (let index = 1; index < counts.length; index += 1) {
      if (counts[index] > counts[heaviest]) {
        heaviest = index;
      }
    }
    if (counts[heaviest] <= 1) {
      break;
    }
    counts[heaviest] -= 1;
    extra -= 1;
  }
  return counts;
}

/** 各段合并后去重：同一句话被相邻段重复挖空是常态 */
export function dedupeQuestions(questions: AiQuestion[]): AiQuestion[] {
  const seen = new Set<string>();
  const result: AiQuestion[] = [];
  for (const question of questions) {
    const key = question.question
      .replace(/\{\{c\d*::/g, "")
      .replace(/\}\}/g, "")
      .replace(/\s+/g, "")
      .toLowerCase();
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(question);
  }
  return result;
}

/** 讲义批量出题的提示词 */
export function buildHeadingMessages(input: {
  title: string;
  content: string;
  count: number;
  type?: AiQuestionType;
}): AiMessage[] {
  const count = clampCount(input.count);
  const content = truncateInput(input.content);
  const type = input.type ?? "qa";
  return [
    { role: "system", content: systemPromptFor(type) },
    {
      role: "user",
      content: [
        `资料标题：${input.title.trim() || "未命名"}`,
        "资料正文：",
        "<资料>",
        content,
        "</资料>",
        "",
        ...askFor(type, count),
      ].join("\n"),
    },
  ];
}

/** 复习卡单题：基于当前卡片的内容换一个问法 */
export function buildItemMessages(item: Pick<Item, "question" | "answer" | "note">): AiMessage[] {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: [
        "资料标题：当前复习卡",
        "资料正文：",
        "<资料>",
        `问题：${item.question.trim()}`,
        `答案：${item.answer.trim()}`,
        item.note?.trim() ? `笔记：${item.note.trim()}` : "",
        "</资料>",
        "",
        "请基于以上资料出 1 道中文问答题，考察同一个知识点，但换一个问法。",
        "只考知识点本身，不要问资料里写了什么。",
        "不要直接照抄原题，也不要引入资料之外的内容。",
      ]
        .filter(Boolean)
        .join("\n"),
    },
  ];
}

/** 校验 Base URL，避免把 file:// 或带账号密码的地址交给 fetch */
export function normalizeBaseUrl(raw: string): string {
  const value = raw.trim().replace(/\/+$/, "");
  if (!value) {
    throw new Error("请填写 Base URL，例如 https://api.deepseek.com/v1");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Base URL 格式不正确");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Base URL 只支持 http 或 https");
  }
  if (url.username || url.password) {
    throw new Error("Base URL 不要包含账号或密码");
  }
  return value;
}

function stripFence(text: string): string {
  const match = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return match ? match[1] : text;
}

function parseJsonish(text: string): unknown {
  // 根节点可能是对象或数组；按候选片段依次尝试，避免把数组截成两个对象
  const candidates: Array<[number, number]> = [];
  if (text.startsWith("[")) {
    candidates.push([0, text.lastIndexOf("]")]);
  }
  candidates.push([text.indexOf("{"), text.lastIndexOf("}")]);
  candidates.push([text.indexOf("["), text.lastIndexOf("]")]);
  for (const [start, end] of candidates) {
    if (start < 0 || end <= start) {
      continue;
    }
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      // 换下一个候选
    }
  }
  throw new Error("模型返回的 JSON 无法解析");
}

/** 解析模型输出；容忍代码块和前后解释，但结构不合法就直接报错 */
export function parseAiQuestions(
  raw: string,
  limit = AI_MAX_COUNT,
  options: { allowEmptyAnswer?: boolean } = {},
): AiQuestion[] {
  const text = stripFence(raw).trim();
  const parsed = parseJsonish(text);
  const value = parsed as { questions?: unknown } | unknown[];
  const list = Array.isArray(value) ? value : value.questions;
  if (!Array.isArray(list)) {
    throw new Error("模型返回的 JSON 缺少 questions 数组");
  }
  // 模型按提示判断「没有可考内容」时会给空数组，这是合法结果，不算解析失败
  if (list.length === 0) {
    return [];
  }

  const result: AiQuestion[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const row = entry as Record<string, unknown>;
    if (typeof row.question !== "string" || typeof row.answer !== "string") {
      continue;
    }
    const question = row.question.trim().slice(0, 500);
    const answer = row.answer.trim().slice(0, 3000);
    // 挖空题的答案就是题干里的挖空内容，answer 按设计为空，不能当坏数据丢掉
    if (!question || (!answer && !options.allowEmptyAnswer)) {
      continue;
    }
    const key = question.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const item: AiQuestion = { question, answer };
    if (typeof row.source === "string" && row.source.trim()) {
      item.source = row.source.trim().slice(0, 1000);
    }
    result.push(item);
    if (result.length >= limit) {
      break;
    }
  }
  if (result.length === 0) {
    throw new Error("模型没有返回可用的题目");
  }
  return result;
}

/** 最小可替换的 fetch 形状，单测里注入假实现 */
export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface AiRequestConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
}

function httpError(status: number, body: string): string {
  if (status === 401 || status === 403) {
    return "API Key 无效或没有权限";
  }
  if (status === 404) {
    return "接口地址不对，请检查 Base URL 是否包含正确的版本路径";
  }
  if (status === 429) {
    return "请求过于频繁，请稍后再试";
  }
  const detail = body.replace(/\s+/g, " ").trim().slice(0, 180);
  return `模型服务返回 ${status}${detail ? `：${detail}` : ""}`;
}

/** 调用 OpenAI 兼容的 chat/completions，返回纯文本内容 */
export async function requestChat(
  config: AiRequestConfig,
  messages: AiMessage[],
  options: { signal?: AbortSignal; fetchImpl?: FetchLike } = {},
): Promise<string> {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = Math.min(
    AI_MAX_TIMEOUT,
    Math.max(AI_MIN_TIMEOUT, config.timeoutMs || AI_DEFAULT_TIMEOUT),
  );

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forwardAbort = (): void => controller.abort();
  if (options.signal?.aborted) {
    controller.abort();
  } else {
    options.signal?.addEventListener("abort", forwardAbort, { once: true });
  }

  try {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: config.model, messages, temperature: 0.3 }),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(httpError(response.status, text));
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("模型服务返回了无法解析的响应");
    }
    const content = (data as { choices?: Array<{ message?: { content?: unknown } }> })
      .choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("模型返回了空内容");
    }
    return content;
  } catch (error) {
    if (timedOut) {
      throw new Error("请求超时，请检查网络或调大超时时间");
    }
    if (options.signal?.aborted) {
      throw new Error("已取消");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", forwardAbort);
  }
}

/** 请求并解析；模型偶尔不按 JSON 输出，重试一次再放弃 */
export async function requestAiQuestions(
  config: AiRequestConfig,
  messages: AiMessage[],
  limit: number,
  options: {
    signal?: AbortSignal;
    fetchImpl?: FetchLike;
    allowEmptyAnswer?: boolean;
  } = {},
): Promise<AiQuestion[]> {
  const parseOptions = { allowEmptyAnswer: options.allowEmptyAnswer };
  const content = await requestChat(config, messages, options);
  try {
    return parseAiQuestions(content, limit, parseOptions);
  } catch {
    const retry: AiMessage[] = [
      ...messages,
      { role: "user", content: "上一次输出无法解析。请只输出合法 JSON，不要代码块，不要解释。" },
    ];
    return parseAiQuestions(await requestChat(config, retry, options), limit, parseOptions);
  }
}
