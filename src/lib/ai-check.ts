// 项目：艾宾浩斯 —— AI 题目的确定性检查
// 借鉴「生成后校验」的思路，但不做审核队列：只标风险，勾不勾由你决定。

import type { AiQuestion, AiQuestionType } from "./ai.ts";

export interface AiCheck {
  /** 检查项标识，单测和排查用 */
  name: string;
  passed: boolean;
  /** 未通过时显示给人看的一句话 */
  message: string;
}

const PUNCTUATION = /[\s\u3000，。、；：？！「」『』（）《》〈〉“”‘’·…—,!?;:"'()[\]{}<>~`|/\\]/g;

/** 去掉空白与标点，便于跨排版比对 */
export function normalizeForMatch(text: string): string {
  return text.replace(PUNCTUATION, "").toLowerCase();
}

/** 抽出文字里的数字，含小数 */
export function numbersIn(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) ?? [];
}

const BLANK_PATTERN = /\{\{c\d+::([\s\S]+?)\}\}/g;

/** 挖空题里被挖掉的内容 */
export function clozeBlanks(text: string): string[] {
  return [...text.matchAll(BLANK_PATTERN)]
    .map((match) => match[1].trim())
    .filter((blank) => blank.length > 0);
}

/** 被书名号、引号括起来的专有名词，模型最容易在这里编 */
export function quotedTermsIn(text: string): string[] {
  const terms: string[] = [];
  for (const match of text.matchAll(/《([^》]+)》|“([^”]+)”|「([^」]+)」|"([^"]+)"/g)) {
    const term = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (term.length >= 2) {
      terms.push(term);
    }
  }
  return terms;
}

/**
 * 答案在原文里有没有落点。
 * 不做整句包含判断：模型会把「主凶：英法联军」改写成「主凶是英法联军」，
 * 这里按双字片段的命中比例判断，过半能在原文找到就算有出处。
 */
export function groundedInSource(target: string, source: string): boolean {
  const plainSource = normalizeForMatch(source);
  const plainTarget = normalizeForMatch(target);
  if (!plainSource || !plainTarget) {
    return false;
  }
  if (plainTarget.length <= 3) {
    return plainSource.includes(plainTarget);
  }
  let hits = 0;
  let total = 0;
  for (let index = 0; index + 1 < plainTarget.length; index += 1) {
    total += 1;
    if (plainSource.includes(plainTarget.slice(index, index + 2))) {
      hits += 1;
    }
  }
  return total > 0 && hits * 2 >= total;
}

/**
 * 四项确定性检查：结构、数字一致、原文落点、题干查重。
 * 只做程序能判断的部分，语义是否正确仍然交给人。
 */
export function checkAiQuestion(
  question: AiQuestion,
  options: { type: AiQuestionType; sourceText: string; existing?: string[] },
): AiCheck[] {
  const stem = question.question.trim();
  const answer = question.answer.trim();
  const blanks = clozeBlanks(stem);

  let structurePassed = stem.length > 0;
  let structureMessage = "题干是空的";
  if (structurePassed && options.type === "cloze" && blanks.length === 0) {
    structurePassed = false;
    structureMessage = "挖空题没有 {{c1::}} 标记";
  }
  if (structurePassed && options.type !== "cloze" && !answer) {
    structurePassed = false;
    structureMessage = "答案是空的";
  }
  const checks: AiCheck[] = [
    { name: "structure", passed: structurePassed, message: structureMessage },
  ];

  // 后面几项都以「要背的内容」为主体：挖空看被挖掉的词，其他看答案
  const target = options.type === "cloze" ? blanks.join("，") : answer;
  if (!target) {
    return checks;
  }

  const plainSource = normalizeForMatch(options.sourceText);
  const missing = numbersIn(target).filter((number) => !plainSource.includes(number));
  checks.push({
    name: "numbers",
    passed: missing.length === 0,
    message: `答案里的 ${missing[0]} 在原文里找不到`,
  });

  checks.push({
    name: "grounding",
    passed: groundedInSource(target, options.sourceText),
    message: "答案在原文里找不到对应句子",
  });

  // 专有名词一致：书名号/引号里的词原文必须出现，编书名是模型的高发错误
  const missingTerms = quotedTermsIn(target).filter(
    (term) => !plainSource.includes(normalizeForMatch(term)),
  );
  checks.push({
    name: "references",
    passed: missingTerms.length === 0,
    message: `答案里的「${missingTerms[0]}」在原文里找不到`,
  });

  // 题干查重：全库题干由界面传进来，没有就跳过这项
  if (options.existing && options.existing.length > 0) {
    const stemPlain = normalizeForMatch(stem);
    const same = options.existing.find((entry) => {
      const other = normalizeForMatch(entry);
      return (
        other === stemPlain ||
        (stemPlain.length >= 8 && other.startsWith(stemPlain.slice(0, 16)))
      );
    });
    checks.push({
      name: "duplicate",
      passed: !same,
      message: same ? `题干与库里已有条目重复：${same.slice(0, 16)}` : "",
    });
  }
  return checks;
}

/** 全部检查都通过 */
export function checksPassed(checks: AiCheck[]): boolean {
  return checks.every((check) => check.passed);
}
