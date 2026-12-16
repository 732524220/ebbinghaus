// 主进程 AI 设置与请求：密钥用系统加密存储，渲染层永远拿不到明文
import { app, safeStorage } from "electron";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AI_DEFAULT_TIMEOUT,
  AI_MAX_TIMEOUT,
  AI_MIN_TIMEOUT,
  allocateCount,
  buildHeadingMessages,
  buildItemMessages,
  clampCount,
  dedupeQuestions,
  filterByType,
  normalizeBaseUrl,
  requestAiQuestions,
  requestChat,
  type AiConfigInput,
  type AiConfigView,
  type AiGenerateInput,
  type AiQuestion,
  type AiTestResult,
} from "../lib/ai.ts";

interface StoredSettings {
  baseUrl: string;
  model: string;
  timeoutMs: number;
  /** safeStorage 加密后的 Base64；没有密钥时为空 */
  key?: string;
}

const EMPTY: StoredSettings = { baseUrl: "", model: "", timeoutMs: AI_DEFAULT_TIMEOUT };

let cache: StoredSettings | null = null;
// 同一时间只允许一个生成任务，取消时把它中断
let controller: AbortController | null = null;

function settingsPath(): string {
  return join(app.getPath("userData"), "ai-settings.json");
}

async function load(): Promise<StoredSettings> {
  if (cache) {
    return cache;
  }
  try {
    const raw = JSON.parse(await readFile(settingsPath(), "utf8")) as Partial<StoredSettings>;
    cache = {
      baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : "",
      model: typeof raw.model === "string" ? raw.model : "",
      timeoutMs: typeof raw.timeoutMs === "number" ? raw.timeoutMs : AI_DEFAULT_TIMEOUT,
      key: typeof raw.key === "string" ? raw.key : undefined,
    };
  } catch {
    // 文件不存在或损坏都按未配置处理
    cache = { ...EMPTY };
  }
  return cache;
}

async function persist(settings: StoredSettings): Promise<void> {
  const target = settingsPath();
  const temp = `${target}.tmp`;
  await writeFile(temp, JSON.stringify(settings, null, 2), "utf8");
  await rename(temp, target);
  cache = settings;
}

function decrypt(stored?: string): string {
  if (!stored) {
    return "";
  }
  try {
    return safeStorage.isEncryptionAvailable()
      ? safeStorage.decryptString(Buffer.from(stored, "base64"))
      : "";
  } catch {
    // 换了系统账户或文件损坏时解不开，按没有密钥处理
    return "";
  }
}

function encrypt(key: string): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("系统不支持加密存储，无法保存 API Key");
  }
  return safeStorage.encryptString(key).toString("base64");
}

function sanitize(input: AiConfigInput): { baseUrl: string; model: string; timeoutMs: number } {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const model = input.model.trim();
  if (!model) {
    throw new Error("请填写模型名称");
  }
  const timeoutMs = Math.min(
    AI_MAX_TIMEOUT,
    Math.max(AI_MIN_TIMEOUT, Math.round(input.timeoutMs || AI_DEFAULT_TIMEOUT)),
  );
  return { baseUrl, model, timeoutMs };
}

export async function getAiConfig(): Promise<AiConfigView> {
  const settings = await load();
  return {
    baseUrl: settings.baseUrl,
    model: settings.model,
    timeoutMs: settings.timeoutMs,
    hasKey: Boolean(settings.key),
  };
}

/** 保存配置；apiKey 留空表示沿用旧密钥，clearKey 表示删除 */
export async function saveAiConfig(input: AiConfigInput): Promise<AiConfigView> {
  const settings = await load();
  const next: StoredSettings = { ...settings, ...sanitize(input) };
  if (input.clearKey) {
    next.key = undefined;
  } else if (input.apiKey?.trim()) {
    next.key = encrypt(input.apiKey.trim());
  }
  await persist(next);
  return getAiConfig();
}

function resolveKey(settings: StoredSettings, draft?: string): string {
  return draft?.trim() ? draft.trim() : decrypt(settings.key);
}

/** 测试连接不写配置，用表单里的临时值 + 已保存的密钥 */
export async function testAiConnection(input: AiConfigInput): Promise<AiTestResult> {
  try {
    const settings = await load();
    const config = sanitize(input);
    const key = resolveKey(settings, input.apiKey);
    await requestChat(
      { ...config, apiKey: key || undefined },
      [{ role: "user", content: "只回复 OK" }],
    );
    return { ok: true, message: "连接成功" };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** 生成题目；编号由渲染层决定题量，主进程只做上限保护 */
export async function generateAiQuestions(
  input: AiGenerateInput,
  onProgress?: (done: number, total: number) => void,
): Promise<AiQuestion[]> {
  const settings = await load();
  if (!settings.baseUrl || !settings.model) {
    throw new Error("还没有配置 AI，请先在托盘打开「AI 设置」");
  }
  const type = input.type ?? "qa";
  const count = input.kind === "item" ? 1 : clampCount(input.count);
  const chunks = input.kind === "scan" ? (input.chunks ?? []) : [];
  if (input.kind === "scan" ? chunks.length === 0 : !input.title.trim() || !input.content.trim()) {
    throw new Error("没有可出题的内容");
  }

  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;

  if (input.kind === "item") {
    try {
      const questions = await requestAiQuestions(
        {
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: decrypt(settings.key) || undefined,
          timeoutMs: settings.timeoutMs,
        },
        buildItemMessages({ question: input.title, answer: input.content, note: input.note }),
        count,
        { signal, allowEmptyAnswer: type === "cloze" },
      );
      // 挖空题没带标记等于模型没按格式来，直接丢掉而不是存成普通卡
      return filterByType(questions, type);
    } finally {
      if (controller?.signal === signal) {
        controller = null;
      }
    }
  }

  // headings 走单块，scan 走多块接力；两者共用同一套请求与过滤
  const allocated = input.kind === "scan" ? allocateCount(chunks, count) : [];
  const blocks: Array<{ title: string; content: string; count: number }> =
    input.kind === "scan"
      ? chunks.map((chunk, index) => ({
          title: chunk.title,
          content: chunk.content,
          count: allocated[index] ?? 1,
        }))
      : [{ title: input.title, content: input.content, count }];

  try {
    const collected: AiQuestion[] = [];
    for (let index = 0; index < blocks.length; index += 1) {
      if (signal.aborted) {
        throw new Error("已取消");
      }
      const block = blocks[index];
      const questions = await requestAiQuestions(
        {
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: decrypt(settings.key) || undefined,
          timeoutMs: settings.timeoutMs,
        },
        buildHeadingMessages({
          title: block.title,
          content: block.content,
          count: block.count,
          type,
        }),
        block.count,
        { signal, allowEmptyAnswer: type === "cloze" },
      );
      collected.push(...filterByType(questions, type));
      onProgress?.(index + 1, blocks.length);
    }
    return input.kind === "scan" ? dedupeQuestions(collected) : collected;
  } finally {
    if (controller?.signal === signal) {
      controller = null;
    }
  }
}

/** 取消正在进行的生成；界面上的「取消」按钮调用 */
export function cancelAi(): void {
  controller?.abort();
  controller = null;
}
