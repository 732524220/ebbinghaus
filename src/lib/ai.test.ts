// AI 出题：提示词、解析和错误映射的单元测试
import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateCount,
  buildHeadingMessages,
  buildItemMessages,
  dedupeQuestions,
  filterByType,
  planChunks,
  normalizeBaseUrl,
  parseAiQuestions,
  requestChat,
  truncateInput,
  type FetchLike,
} from "./ai.ts";

test("normalizeBaseUrl 去掉末尾斜杠并拒绝不支持的协议", () => {
  assert.equal(normalizeBaseUrl(" https://api.deepseek.com/v1/ "), "https://api.deepseek.com/v1");
  assert.throws(() => normalizeBaseUrl(""), /请填写 Base URL/);
  assert.throws(() => normalizeBaseUrl("file:///tmp/x"), /只支持 http 或 https/);
  assert.throws(() => normalizeBaseUrl("https://user:pass@example.com/v1"), /不要包含账号或密码/);
});

test("buildHeadingMessages 带上标题、题量并截断过长正文", () => {
  const messages = buildHeadingMessages({
    title: "解剖学",
    content: "x".repeat(20_000),
    count: 99,
  });
  assert.equal(messages[0].role, "system");
  assert.match(messages[0].content, /只输出 JSON/);
  assert.match(messages[1].content, /解剖学/);
  assert.match(messages[1].content, /请基于以上资料出 15 道中文问答题/);
  // 正文被截到 12000 字，加上固定提示后总长度受控
  assert.ok(messages[1].content.length < 12_500);
});

test("挖空与大题各有自己的提示词", () => {
  const cloze = buildHeadingMessages({
    title: "连续性",
    content: "函数在该点连续",
    count: 5,
    type: "cloze",
  });
  assert.match(cloze[0].content, /\{\{c1::\.\.\.\}\}/);
  assert.match(cloze[1].content, /摘出 5 句做挖空卡片/);

  const long = buildHeadingMessages({
    title: "导数",
    content: "求导公式",
    count: 2,
    type: "long",
  });
  assert.match(long[0].content, /大题/);
  assert.match(long[1].content, /出 2 道大题/);
});

test("filterByType 丢掉没带挖空标记的题", () => {
  const questions = [
    { question: "函数连续的充要条件是 {{c1::极限值等于函数值}}", answer: "" },
    { question: "函数连续是什么意思？", answer: "极限值等于函数值" },
  ];
  assert.equal(filterByType(questions, "cloze").length, 1);
  assert.equal(filterByType(questions, "qa").length, 2);
});

test("planChunks 把超长正文切块并跳过空正文", () => {
  const long = Array.from({ length: 300 }, () => "函数在某点连续的定义与判定").join("\n");
  const chunks = planChunks(
    [
      { title: "长的", content: long },
      { title: "空的", content: "   " },
    ],
    1000,
  );
  assert.ok(chunks.length > 1);
  assert.match(chunks[0].title, /长的（第 1 段）/);
  assert.ok(chunks.every((chunk) => chunk.content.length <= 1000));
  assert.ok(chunks.every((chunk) => !chunk.title.startsWith("空的")));
});

test("planChunks 对短正文保持原样", () => {
  const chunks = planChunks([{ title: "导数", content: "导数的定义" }], 1000);
  assert.deepEqual(chunks, [{ title: "导数", content: "导数的定义" }]);
});

test("allocateCount 每段至少一题，并偏向正文多的段", () => {
  const chunks = [
    { title: "a", content: "x".repeat(100) },
    { title: "b", content: "x".repeat(300) },
    { title: "c", content: "x".repeat(100) },
  ];
  const counts = allocateCount(chunks, 6);
  assert.equal(counts.length, 3);
  assert.ok(counts.every((count) => count >= 1));
  assert.ok(counts[1] > counts[0]);
});

test("dedupeQuestions 合并相邻段重复出的同一题", () => {
  const questions = [
    { question: "函数连续的充要条件是 {{c1::极限值等于函数值}}", answer: "" },
    { question: "函数连续的充要条件是 极限值等于函数值", answer: "" },
    { question: "导数的定义是什么？", answer: "增量比的极限" },
  ];
  assert.equal(dedupeQuestions(questions).length, 2);
});

test("buildItemMessages 包含问题、答案和笔记", () => {
  const messages = buildItemMessages({
    question: "什么是动作电位",
    answer: "细胞膜电位的一次快速反转",
    note: "注意去极化",
  } as never);
  const text = messages[1].content;
  assert.match(text, /什么是动作电位/);
  assert.match(text, /细胞膜电位的一次快速反转/);
  assert.match(text, /注意去极化/);
  assert.match(text, /出 1 道中文问答题/);
});

test("truncateInput 保留上限内的内容", () => {
  assert.equal(truncateInput("  abc  "), "abc");
  assert.equal(truncateInput("x".repeat(13_000)).length, 12_000);
});

test("parseAiQuestions 解析纯 JSON", () => {
  const questions = parseAiQuestions(
    JSON.stringify({
      questions: [
        { question: "问题一", answer: "答案一", source: "原文一" },
        { question: "问题二", answer: "答案二" },
      ],
    }),
  );
  assert.equal(questions.length, 2);
  assert.equal(questions[0].source, "原文一");
  assert.equal(questions[1].source, undefined);
});

test("parseAiQuestions 容忍代码块和前后解释", () => {
  const raw = '好的，结果如下：\n```json\n{"questions":[{"question":"Q","answer":"A"}]}\n```\n以上。';
  const questions = parseAiQuestions(raw);
  assert.deepEqual(questions, [{ question: "Q", answer: "A" }]);
});

test("parseAiQuestions 支持数组根节点、去重并限制数量", () => {
  const list = [
    { question: "重复", answer: "A" },
    { question: "重复", answer: "B" },
    ...Array.from({ length: 20 }, (_, index) => ({ question: `Q${index}`, answer: "A" })),
  ];
  const questions = parseAiQuestions(JSON.stringify(list), 5);
  assert.equal(questions.length, 5);
  assert.equal(questions[0].answer, "A");
});

test("parseAiQuestions 对坏数据给出明确错误", () => {
  assert.throws(() => parseAiQuestions("不是 JSON"), /无法解析|不是 JSON/);
  assert.throws(() => parseAiQuestions('{"foo":1}'), /缺少 questions/);
  assert.throws(
    () => parseAiQuestions('{"questions":[{"question":"","answer":""}]}'),
    /没有返回可用的题目/,
  );
});

test("parseAiQuestions 允许模型返回空数组表示没有可考内容", () => {
  assert.deepEqual(parseAiQuestions('{"questions":[]}'), []);
});

test("parseAiQuestions 在挖空模式下保留空答案", () => {
  const raw = JSON.stringify({
    questions: [{ question: "连续的定义是 {{c1::极限值等于函数值}}", answer: "", source: "原文" }],
  });
  // 默认（问答/大题）仍然丢掉空答案
  assert.throws(() => parseAiQuestions(raw), /没有返回可用的题目/);
  const questions = parseAiQuestions(raw, 15, { allowEmptyAnswer: true });
  assert.equal(questions.length, 1);
  assert.equal(questions[0].answer, "");
});

test("requestChat 正常读取 choices[0].message.content", async () => {
  let captured: { url: string; headers?: Record<string, string>; body?: string } = { url: "" };
  const fake: FetchLike = async (url, init) => {
    captured = { url, headers: init?.headers, body: init?.body };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: "hello" } }] }),
    };
  };
  const content = await requestChat(
    { baseUrl: "https://example.com/v1/", model: "m", apiKey: "sk-test", timeoutMs: 5_000 },
    [{ role: "user", content: "hi" }],
    { fetchImpl: fake },
  );
  assert.equal(content, "hello");
  assert.equal(captured.url, "https://example.com/v1/chat/completions");
  assert.equal(captured.headers?.Authorization, "Bearer sk-test");
  assert.match(captured.body ?? "", /"model":"m"/);
});

test("requestChat 把 401 映射成可读错误", async () => {
  const fake: FetchLike = async () => ({
    ok: false,
    status: 401,
    text: async () => "unauthorized",
  });
  await assert.rejects(
    requestChat({ baseUrl: "https://example.com/v1", model: "m", timeoutMs: 5_000 }, [], {
      fetchImpl: fake,
    }),
    /API Key 无效或没有权限/,
  );
});

test("requestChat 支持外部取消", async () => {
  const controller = new AbortController();
  const fake: FetchLike = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  const pending = requestChat(
    { baseUrl: "https://example.com/v1", model: "m", timeoutMs: 5_000 },
    [],
    { fetchImpl: fake, signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(pending, /已取消/);
});
