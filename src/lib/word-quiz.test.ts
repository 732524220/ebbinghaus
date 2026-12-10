// 项目：艾宾浩斯 —— 单词出题器测试
// 覆盖四选一结构、干扰项规则、确定性随机与默写判定，最后检查生成的词库是否可用。

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WordEntry } from "./types.ts";
import { lookupFullDictionary } from "./full-dict.ts";
import {
  buildWordQuiz,
  isDictationCorrect,
  meaningsTooSimilar,
  normalizeSpelling,
  seededRandom,
} from "./word-quiz.ts";

const here = dirname(fileURLToPath(import.meta.url));

function word(word: string, translation: string, pos = "n", freq = 3000): WordEntry {
  return { word, phonetic: "", translation, pos, freq };
}

const NOUNS = [
  word("apple", "苹果", "n", 1000),
  word("banana", "香蕉", "n", 1200),
  word("orange", "橙子", "n", 1400),
  word("grape", "葡萄", "n", 1600),
  word("peach", "桃子", "n", 1800),
];

const VERBS = [
  word("run", "跑", "v", 900),
  word("jump", "跳", "v", 1100),
  word("swim", "游泳", "v", 1300),
  word("sing", "唱歌", "v", 1500),
];

test("英译中：四个选项、包含正确答案、无重复", () => {
  const quiz = buildWordQuiz({
    entry: NOUNS[0],
    kind: "en-to-zh",
    pool: [...NOUNS, ...VERBS],
    random: seededRandom("case-1"),
  });
  assert.equal(quiz.prompt, "apple");
  assert.equal(quiz.answerText, "苹果");
  assert.equal(quiz.options.length, 4);
  assert.ok(quiz.options.includes("苹果"));
  assert.equal(new Set(quiz.options).size, 4);
});

test("中译英：选项是英文单词，包含正确答案", () => {
  const quiz = buildWordQuiz({
    entry: NOUNS[0],
    kind: "zh-to-en",
    pool: [...NOUNS, ...VERBS],
    random: seededRandom("case-2"),
  });
  assert.equal(quiz.prompt, "苹果");
  assert.equal(quiz.answerText, "apple");
  assert.ok(quiz.options.includes("apple"));
  for (const option of quiz.options) {
    assert.match(option, /^[a-z]+$/);
  }
});

test("干扰项优先选同词性", () => {
  const quiz = buildWordQuiz({
    entry: NOUNS[0],
    kind: "en-to-zh",
    pool: [...NOUNS, ...VERBS],
    optionCount: 4,
    random: seededRandom("case-3"),
  });
  const nounMeanings = new Set(NOUNS.map((entry) => entry.translation));
  for (const option of quiz.options) {
    assert.ok(nounMeanings.has(option), `混入了非名词选项：${option}`);
  }
});

test("释义过于相似的同义词不会当干扰项", () => {
  const apple = word("apple", "苹果，苹果树", "n", 1000);
  const duplicate = word("apple tree", "苹果树", "n", 1050);
  const pool = [apple, duplicate, ...NOUNS.slice(1)];
  const quiz = buildWordQuiz({
    entry: apple,
    kind: "en-to-zh",
    pool,
    random: seededRandom("case-4"),
  });
  assert.ok(!quiz.options.includes("苹果树"));
  assert.equal(quiz.options.length, 4);
});

test("同词性候选不足时回退到全词库，仍凑够四个选项", () => {
  const quiz = buildWordQuiz({
    entry: word("happy", "快乐的", "adj", 2000),
    kind: "en-to-zh",
    pool: [...NOUNS, ...VERBS],
    random: seededRandom("case-5"),
  });
  assert.equal(quiz.options.length, 4);
  assert.ok(quiz.options.includes("快乐的"));
});

test("中译英时近义词不会被当作干扰项", () => {
  const big = word("big", "大的", "adj", 800);
  const large = word("large", "大的", "adj", 820);
  const pool = [
    big,
    large,
    word("small", "小的", "adj", 900),
    word("long", "长的", "adj", 1000),
    word("quick", "快的", "adj", 1100),
  ];
  const quiz = buildWordQuiz({
    entry: big,
    kind: "zh-to-en",
    pool,
    random: seededRandom("case-6"),
  });
  assert.ok(!quiz.options.includes("large"));
  assert.equal(quiz.options.length, 4);
});

test("同一个种子生成相同的选项顺序", () => {
  const build = (seed: string) =>
    buildWordQuiz({
      entry: NOUNS[0],
      kind: "en-to-zh",
      pool: NOUNS,
      random: seededRandom(seed),
    });
  assert.deepEqual(build("stable").options, build("stable").options);
});

test("种子随机源落在 [0, 1)", () => {
  const random = seededRandom("range");
  for (let index = 0; index < 50; index += 1) {
    const value = random();
    assert.ok(value >= 0 && value < 1);
  }
});

test("默写忽略大小写与多余空格", () => {
  assert.equal(normalizeSpelling("  Apple  "), "apple");
  assert.ok(isDictationCorrect("apple", " APPLE "));
  assert.ok(isDictationCorrect("give up", "Give   Up"));
  assert.ok(!isDictationCorrect("apple", "apples"));
});

test("默写接受词库里的英美变体", () => {
  assert.ok(isDictationCorrect("dishonor", "DISHONOUR", "dishonour"));
  assert.ok(isDictationCorrect("dishonour", "dishonor", "dishonor"));
  assert.ok(isDictationCorrect("colour", "color", "color"));
  // 没有词库互链时不能按规则放行，for 不能接受 four
  assert.ok(!isDictationCorrect("dishonor", "dishonour"));
  assert.ok(!isDictationCorrect("for", "four"));
});

test("释义相似度判断", () => {
  assert.ok(meaningsTooSimilar("苹果，苹果树", "苹果"));
  assert.ok(meaningsTooSimilar("放弃", "放弃，抛弃"));
  assert.ok(!meaningsTooSimilar("苹果", "香蕉"));
  assert.ok(!meaningsTooSimilar("跑", "跳"));
});

test("内置词库可读且字段完整", () => {
  const raw = readFileSync(join(here, "word-dict.json"), "utf8");
  const words = JSON.parse(raw) as WordEntry[];
  assert.ok(words.length > 4000, `词库太小：${words.length}`);
  const seen = new Set<string>();
  for (const entry of words) {
    assert.ok(entry.word, "存在空单词");
    assert.ok(/[\u4e00-\u9fa5]/.test(entry.translation), `${entry.word} 释义缺少中文`);
    assert.ok(!seen.has(entry.word), `单词重复：${entry.word}`);
    seen.add(entry.word);
  }
  assert.ok(seen.has("abandon"));
  assert.ok(seen.has("benefit"));
  // substantiate 只有托雅/GRE 标签，扩词库后必须收录
  assert.ok(seen.has("substantiate"));
  // skylight 没有任何考试标签，靠词频兜底收录
  assert.ok(seen.has("skylight"));
  // dishonor 是美式拼写，无考试标签且词频排名 21366，阈值要覆盖到
  assert.ok(seen.has("dishonor"));
  // megalith 没有考试标签，词频 34668
  assert.ok(seen.has("megalith"));
  // 英式、美式拼写要互相链接，且不能把 four 和 for 误连
  const dishonor = words.find((entry) => entry.word === "dishonor");
  assert.equal(dishonor?.variant?.word, "dishonour");
  assert.equal(dishonor?.variant?.label, "英式写法");
  const colour = words.find((entry) => entry.word === "colour");
  assert.equal(colour?.variant?.word, "color");
  assert.equal(colour?.variant?.label, "美式写法");
  const four = words.find((entry) => entry.word === "four");
  assert.notEqual(four?.variant?.word, "for");
  // 多词性释义要完整保留，不能只取第一行
  const win = words.find((entry) => entry.word === "win");
  assert.ok(win);
  assert.ok(win.translation.includes("vi."));
  assert.ok(win.translation.includes("n."));
});

test("全量词库二分查找", () => {
  const data = Buffer.from(
    "apple\ta\tn. 苹果\tn\t1\nbanana\tb\tn. 香蕉\tn\t2\ncherry\tc\tn. 樱桃\tn\t3\n",
    "utf8",
  );
  assert.equal(lookupFullDictionary(data, "banana")?.translation, "n. 香蕉");
  assert.equal(lookupFullDictionary(data, "APPLE")?.word, "apple");
  assert.equal(lookupFullDictionary(data, "cherry")?.freq, 3);
  assert.equal(lookupFullDictionary(data, "durian"), null);
});
