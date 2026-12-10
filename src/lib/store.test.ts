// 项目：艾宾浩斯 —— 存储层测试
// 重点验证三件事：持久化、损坏文件的降级处理、原子写入不留临时文件。

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ItemStore, parseStoreData } from "./store.ts";

const NOW = new Date(2026, 11, 7, 9, 0);

// 每个测试用独立的临时目录，互不干扰
async function openTempStore() {
  const dir = await mkdtemp(join(tmpdir(), "ebbinghaus-"));
  const file = join(dir, "data.json");
  return { dir, file, store: await ItemStore.open(file) };
}

test("保存后重新打开，条目仍在", async () => {
  const { file, store } = await openTempStore();
  store.add({ question: "闭包的定义", answer: "函数与其捕获环境的组合", now: NOW });
  await store.save();

  const reopened = await ItemStore.open(file);
  assert.equal(reopened.list().length, 1);
  assert.equal(reopened.list()[0].question, "闭包的定义");
});

test("复习结果写入历史并更新到期日", async () => {
  const { file, store } = await openTempStore();
  const item = store.add({ question: "q", now: NOW });
  const updated = store.review(item.id, "remembered", NOW);
  assert.equal(updated.history.length, 1);
  await store.save();

  const reopened = await ItemStore.open(file);
  assert.equal(reopened.list()[0].history[0].grade, "remembered");
});

test("文件损坏时先备份，再以空库启动", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ebbinghaus-"));
  const file = join(dir, "data.json");
  await writeFile(file, "{ 这不是合法 JSON", "utf8");

  const store = await ItemStore.open(file);
  assert.equal(store.list().length, 0);

  const names = await readdir(dir);
  assert.ok(names.some((name) => name.startsWith("data.json.corrupt-")));
});

test("保存完成后不残留临时文件", async () => {
  const { dir, store } = await openTempStore();
  store.add({ question: "q", now: NOW });
  await store.save();

  const names = await readdir(dir);
  assert.deepEqual(names, ["data.json"]);
});

test("旧数据没有分类字段时自动归入未分类", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ebbinghaus-"));
  const file = join(dir, "data.json");
  // 手写旧版本数据结构：没有 categories，条目也没有 category
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      items: [
        {
          id: "old-1",
          question: "旧条目",
          answer: "",
          createdAt: NOW.toISOString(),
          dueDate: "2026-12-07",
          intervalDays: 1,
          ease: 2.5,
          reps: 0,
          lapses: 0,
          history: [],
        },
      ],
    }),
    "utf8",
  );

  const store = await ItemStore.open(file);
  assert.equal(store.list()[0].category, "未分类");
  // 旧条目没有 kind，读取时按普通知识点补
  assert.equal(store.list()[0].kind, "text");
  assert.deepEqual(store.listCategories(), []);
  // 旧数据没有讲义字段，读取时补成空数组
  assert.deepEqual(store.listSources(), []);
  assert.deepEqual(store.listHeadings("missing"), []);
});

test("分类自动去重并持久化，带分类的条目会登记分类", async () => {
  const { file, store } = await openTempStore();
  store.createCategory("计算机");
  store.createCategory("计算机");
  store.add({ question: "q", category: "高数", now: NOW });
  await store.save();

  const reopened = await ItemStore.open(file);
  assert.deepEqual(reopened.listCategories(), ["计算机", "高数"]);
});

test("讲义、标题与讲义条目一起持久化", async () => {
  const { file, store } = await openTempStore();
  store.addSource({
    id: "s1",
    fileName: "高数讲义.pdf",
    filePath: "sources/s1.pdf",
    pageCount: 172,
    importedAt: NOW.toISOString(),
  });
  store.replaceHeadings("s1", [
    {
      id: "h1",
      sourceId: "s1",
      level: 2,
      title: "3.单调性",
      chapter: "二、函数的基本性质",
      path: "二、函数的基本性质 > 3.单调性",
      page: 5,
      lineIndex: 3,
      inline: "设函数在区间上有定义",
      content: "设函数在区间上有定义，且单调。",
    },
  ]);
  store.add({
    question: "3.单调性",
    answer: "设函数在区间上有定义，且单调。",
    category: "二、函数的基本性质",
    sourceId: "s1",
    headingId: "h1",
    page: 5,
    pageImage: "media/h1.jpg",
    now: NOW,
  });
  await store.save();

  const reopened = await ItemStore.open(file);
  assert.equal(reopened.listSources()[0].fileName, "高数讲义.pdf");
  assert.equal(reopened.listHeadings("s1")[0].title, "3.单调性");
  assert.equal(reopened.list()[0].pageImage, "media/h1.jpg");
  assert.equal(reopened.list()[0].headingId, "h1");
});

test("单词条目保留类型与音标", async () => {
  const { file, store } = await openTempStore();
  store.add({
    question: "abandon",
    answer: "放弃",
    category: "英语单词",
    kind: "word",
    phonetic: "əˈbændən",
    now: NOW,
  });
  await store.save();

  const reopened = await ItemStore.open(file);
  assert.equal(reopened.list()[0].kind, "word");
  assert.equal(reopened.list()[0].phonetic, "əˈbændən");
  assert.equal(reopened.list()[0].category, "英语单词");
});

test("今日单词只取今天录入的单词条目", async () => {
  const { store } = await openTempStore();
  store.add({ question: "abandon", answer: "放弃", kind: "word", now: NOW });
  // 补录昨天的词不算今天
  store.add({
    question: "benefit",
    answer: "利益",
    kind: "word",
    learnedOn: "2026-12-06",
    now: NOW,
  });
  // 普通知识点不算单词
  store.add({ question: "闭包", now: NOW });

  assert.deepEqual(
    store.listTodayWords(NOW).map((item) => item.question),
    ["abandon"],
  );
});

test("编辑条目保留复习历史和排期", async () => {
  const { store } = await openTempStore();
  const item = store.add({ question: "旧问题", answer: "旧答案", now: NOW });
  store.review(item.id, "remembered", NOW);

  const updated = store.update(item.id, { question: "新问题", category: "高数" });
  assert.equal(updated.question, "新问题");
  assert.equal(updated.answer, "旧答案");
  assert.equal(updated.category, "高数");
  assert.equal(updated.history.length, 1);
  assert.equal(updated.intervalDays, 6);
  assert.ok(store.listCategories().includes("高数"));
});

test("编辑后内容不能全空，删除后不能再删", async () => {
  const { store } = await openTempStore();
  const item = store.add({ question: "q", now: NOW });

  assert.throws(() => store.update(item.id, { question: "  ", answer: "" }), /不能为空/);
  store.delete(item.id);
  assert.equal(store.list().length, 0);
  assert.throws(() => store.delete(item.id), /不存在/);
});

test("恢复备份会整体覆盖", async () => {
  const { store } = await openTempStore();
  store.add({ question: "原有条目", now: NOW });
  const backup = JSON.parse(JSON.stringify(store.snapshot())) as ReturnType<typeof store.snapshot>;
  store.add({ question: "新增条目", now: NOW });

  store.replaceAll(backup);
  assert.deepEqual(
    store.list().map((item) => item.question),
    ["原有条目"],
  );
});

test("备份数据非法时抛出明确错误", () => {
  assert.throws(() => parseStoreData('{"items":"不是数组"}'), /数据结构不正确/);
  assert.throws(() => parseStoreData('{"items":[{"question":"缺少 id"}]}'), /条目数据不正确/);
});
