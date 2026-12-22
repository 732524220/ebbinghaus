// AI 题目检查的单测

import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAiQuestion,
  checksPassed,
  clozeBlanks,
  groundedInSource,
  normalizeForMatch,
  numbersIn,
  quotedTermsIn,
} from "./ai-check.ts";
import type { AiCheck } from "./ai-check.ts";

const SOURCE =
  "1、第二次鸦片战争：原因：西方列强不满足既得利益；时间：1856.10 至 1860.10；" +
  "主凶：英法联军；帮凶：美俄。2、《天津条约》：时间：1858 年；内容：①外国公使进驻北京。";

function check(checks: AiCheck[], name: string): AiCheck {
  const found = checks.find((entry) => entry.name === name);
  assert.ok(found, `缺少检查项 ${name}`);
  return found;
}

test("去掉空白与标点后比对", () => {
  assert.equal(normalizeForMatch("1856.10 至 1860.10，主凶"), "1856.10至1860.10主凶");
});

test("抽出数字", () => {
  assert.deepEqual(numbersIn("1839 年、1856.10 至 1860.10"), ["1839", "1856.10", "1860.10"]);
});

test("抽出挖空内容", () => {
  assert.deepEqual(clozeBlanks("主凶是{{c1::英法联军}}，帮凶是{{c2::美俄}}"), ["英法联军", "美俄"]);
});

test("答案能在原文找到落点", () => {
  assert.equal(groundedInSource("英法联军，美俄", SOURCE), true);
});

test("答案与原文无关时没有落点", () => {
  assert.equal(groundedInSource("中国封建社会长期停滞不前", SOURCE), false);
});

test("正常的问答通过全部检查", () => {
  const checks = checkAiQuestion(
    { question: "第二次鸦片战争的主凶和帮凶分别是谁？", answer: "主凶是英法联军，帮凶是美俄。" },
    { type: "qa", sourceText: SOURCE },
  );
  assert.equal(checksPassed(checks), true);
});

test("空答案不通过结构检查", () => {
  const checks = checkAiQuestion(
    { question: "主凶是谁？", answer: "  " },
    { type: "qa", sourceText: SOURCE },
  );
  assert.equal(check(checks, "structure").passed, false);
});

test("挖空题缺少标记时提示", () => {
  const checks = checkAiQuestion(
    { question: "主凶是谁？", answer: "" },
    { type: "cloze", sourceText: SOURCE },
  );
  assert.equal(check(checks, "structure").passed, false);
  assert.match(check(checks, "structure").message, /c1::/);
});

test("答案里的数字在原文找不到时报警", () => {
  const checks = checkAiQuestion(
    { question: "第二次鸦片战争结束于哪一年？", answer: "1870 年" },
    { type: "qa", sourceText: SOURCE },
  );
  assert.equal(check(checks, "numbers").passed, false);
  assert.match(check(checks, "numbers").message, /1870/);
});

test("答案与原文无关时报警", () => {
  const checks = checkAiQuestion(
    { question: "清朝为什么闭关？", answer: "中国封建社会长期停滞不前，自然经济自给自足" },
    { type: "qa", sourceText: SOURCE },
  );
  assert.equal(check(checks, "grounding").passed, false);
});

test("题干与库里重复时报警", () => {
  const checks = checkAiQuestion(
    { question: "第二次鸦片战争的主凶和帮凶分别是谁", answer: "英法联军和美俄" },
    {
      type: "qa",
      sourceText: SOURCE,
      existing: ["第二次鸦片战争的主凶和帮凶分别是谁？"],
    },
  );
  assert.equal(check(checks, "duplicate").passed, false);
});

test("挖空题按被挖掉的内容检查原文落点", () => {
  const checks = checkAiQuestion(
    { question: "第二次鸦片战争的{{c1::主凶}}是英法联军，帮凶是美俄。", answer: "" },
    { type: "cloze", sourceText: SOURCE },
  );
  assert.equal(check(checks, "grounding").passed, true);
  assert.equal(check(checks, "numbers").passed, true);
});

test("抽出书名号与引号里的专有名词", () => {
  assert.deepEqual(quotedTermsIn("签订《天津条约》，提出“师夷长技”"), ["天津条约", "师夷长技"]);
});

test("答案里的书名在原文找不到时报警", () => {
  const checks = checkAiQuestion(
    { question: "哪个条约增开天津为商埠？", answer: "《北京条约》" },
    { type: "qa", sourceText: SOURCE },
  );
  assert.equal(check(checks, "references").passed, false);
  assert.match(check(checks, "references").message, /北京条约/);
});

test("原文里出现过的书名不报警", () => {
  const checks = checkAiQuestion(
    { question: "1858 年签订的条约是什么？", answer: "《天津条约》" },
    { type: "qa", sourceText: SOURCE },
  );
  assert.equal(check(checks, "references").passed, true);
});
