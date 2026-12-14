// 项目：艾宾浩斯 —— AI 出题
// 只支持 OpenAI 兼容接口。提示词、响应解析和请求都放在这里，便于单测。
// 这里不碰 Electron；主进程负责读取配置、加密密钥和发起调用。
import type { Item } from "./types.ts";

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
  /** headings = 按讲义标题批量出题；item = 按当前复习卡出一题 */
  kind: "headings" | "item";
  title: string;
  content: string;
  /** 单题模式下带上卡片笔记 */
  note?: string;
  count: number;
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
  "你是严格的出题助手。",
  "只能依据用户提供的资料出题，禁止引入资料之外的事实。",
  "答案必须能在资料原文中找到依据，并在 source 字段引用对应的原文片段。",
  "题目要覆盖关键概念，避免是非题和送分题。",
  '只输出 JSON，不要 Markdown 代码块，也不要解释。格式：{"questions":[{"question":"题目","answer":"答案","source":"原文片段"}]}',
].join("\n");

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

/** 讲义批量出题的提示词 */
export function buildHeadingMessages(input: {
  title: string;
  content: string;
  count: number;
}): AiMessage[] {
  const count = clampCount(input.count);
  const content = truncateInput(input.content);
  return [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: [
        `资料标题：${input.title.trim() || "未命名"}`,
        "资料正文：",
        "<资料>",
        content,
        "</资料>",
        "",
        `请基于以上资料出 ${count} 道中文问答题。`,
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
export function parseAiQuestions(raw: string, limit = AI_MAX_COUNT): AiQuestion[] {
  const text = stripFence(raw).trim();
  const parsed = parseJsonish(text);
  const value = parsed as { questions?: unknown } | unknown[];
  const list = Array.isArray(value) ? value : value.questions;
  if (!Array.isArray(list)) {
    throw new Error("模型返回的 JSON 缺少 questions 数组");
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
    if (!question || !answer) {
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
  options: { signal?: AbortSignal; fetchImpl?: FetchLike } = {},
): Promise<AiQuestion[]> {
  const content = await requestChat(config, messages, options);
  try {
    return parseAiQuestions(content, limit);
  } catch {
    const retry: AiMessage[] = [
      ...messages,
      { role: "user", content: "上一次输出无法解析。请只输出合法 JSON，不要代码块，不要解释。" },
    ];
    return parseAiQuestions(await requestChat(config, retry, options), limit);
  }
}
