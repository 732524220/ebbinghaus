// 单词卡：英译中 → 中译英 → 默写，三关都过才算记得
// 复习窗和「今日练习」窗共用；练习模式只反馈对错，不改复习间隔。
import { useEffect, useMemo, useState } from "react";
import type { Grade, Item } from "../../lib/types.ts";
import { buildWordQuiz, isDictationCorrect, seededRandom } from "../../lib/word-quiz.ts";
import { entryForItem, WORDS } from "../../lib/word-dict.ts";
import { MarkedText } from "./MarkedText";

type Stage = "en-zh" | "zh-en" | "dictation";

const STAGE_LABELS: Record<Stage, string> = {
  "en-zh": "1 / 3 英译中",
  "zh-en": "2 / 3 中译英",
  dictation: "3 / 3 默写",
};

/** 用系统离线语音读单词；系统没有可用语音时静默失败 */
function speak(text: string): void {
  if (!("speechSynthesis" in window)) {
    return;
  }
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  utterance.rate = 0.9;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

export function WordCard({
  item,
  onGrade,
  practice = false,
}: {
  item: Item;
  /** 三关结束或答错后交回评级；练习模式由调用方忽略评级 */
  onGrade: (item: Item, grade: Grade) => Promise<void>;
  /** 练习模式：按钮文案改成「下一词」，不写复习记录 */
  practice?: boolean;
}) {
  const [stage, setStage] = useState<Stage>("en-zh");
  const [wrong, setWrong] = useState<string | null>(null);
  const [dictation, setDictation] = useState("");
  const [dictationWrong, setDictationWrong] = useState(false);
  const [saving, setSaving] = useState(false);

  const entry = useMemo(() => entryForItem(item), [item]);
  // 用条目 id 做种子，同一张卡每次打开选项顺序一致
  const enZh = useMemo(
    () =>
      buildWordQuiz({
        entry,
        kind: "en-to-zh",
        pool: WORDS,
        random: seededRandom(`${item.id}:en`),
      }),
    [entry, item.id],
  );
  const zhEn = useMemo(
    () =>
      buildWordQuiz({
        entry,
        kind: "zh-to-en",
        pool: WORDS,
        random: seededRandom(`${item.id}:zh`),
      }),
    [entry, item.id],
  );

  const quiz = stage === "en-zh" ? enZh : zhEn;

  async function finish(value: Grade): Promise<void> {
    if (saving) {
      return;
    }
    setSaving(true);
    try {
      await onGrade(item, value);
    } finally {
      // 保存失败时解锁，让用户可以重试同一张卡
      setSaving(false);
    }
  }

  function choose(option: string): void {
    if (wrong) {
      return;
    }
    if (option === quiz.answerText) {
      if (stage === "en-zh") {
        setStage("zh-en");
      } else {
        setStage("dictation");
      }
      return;
    }
    setWrong(option);
  }

  async function submitDictation(): Promise<void> {
    if (!dictation.trim() || saving) {
      return;
    }
    if (isDictationCorrect(item.question, dictation, entry.variant?.word)) {
      await finish("remembered");
    } else {
      setDictationWrong(true);
    }
  }

  // 键盘操作：1~4 选择选项；答错后按 Enter 继续下一词
  useEffect(() => {
    function handleKey(event: KeyboardEvent): void {
      const target = event.target as HTMLElement | null;
      // 默写输入框、笔记输入框里交给原生输入处理
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      if (wrong) {
        if (event.key === "Enter") {
          event.preventDefault();
          void finish(stage === "en-zh" ? "forgotten" : "fuzzy");
        }
        return;
      }
      if (stage === "dictation") {
        return;
      }
      const index = Number(event.key);
      if (Number.isInteger(index) && index >= 1 && index <= quiz.options.length) {
        event.preventDefault();
        choose(quiz.options[index - 1]);
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });

  const showSpeaker = stage === "en-zh" && "speechSynthesis" in window;
  // 练习模式不产生复习评价，按钮只负责进入下一词
  const wrongLabel = practice
    ? "下一词"
    : stage === "en-zh"
      ? "记为忘了，继续"
      : "记为模糊，继续";

  return (
    <article className="card word-card">
      <div className="word-card-head">
        <span className="word-badge">{practice ? "练习" : "单词"}</span>
        <span className="meta">
          {STAGE_LABELS[stage]}
          {stage !== "dictation" && item.phonetic ? ` · /${item.phonetic}/` : ""}
        </span>
      </div>

      {item.tags && item.tags.length > 0 ? (
        <div className="tag-list">
          {item.tags.map((tag) => (
            <span className="tag-chip" key={tag}>
              {tag}
            </span>
          ))}
        </div>
      ) : null}

      {stage === "dictation" ? (
        <>
          <p className="quiz-prompt">{item.answer}</p>
          <input
            className="answer-input no-drag"
            autoFocus
            placeholder="拼出对应的英文单词"
            value={dictation}
            onChange={(event) => setDictation(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void submitDictation();
              }
            }}
          />
          {dictationWrong ? (
            <div className="quiz-feedback">
              <p className="error">
                拼写不对，正确答案：{item.question}
                {entry.variant ? `（${entry.variant.label}：${entry.variant.word} 也算对）` : ""}
              </p>
              {item.note ? (
                <div className="card-note">
                  <b>笔记</b>
                  <p>
                    <MarkedText text={item.note} />
                  </p>
                </div>
              ) : null}
              <button
                className="grade-button warning no-drag"
                disabled={saving}
                onClick={() => void finish("fuzzy")}
              >
                {practice ? "下一词" : "记为模糊，继续"}
              </button>
            </div>
          ) : (
            <button
              className="primary-button no-drag"
              disabled={saving}
              onClick={() => void submitDictation()}
            >
              提交
            </button>
          )}
        </>
      ) : (
        <>
          <p className="quiz-prompt">
            {quiz.prompt}
            {showSpeaker ? (
              <button className="link-button no-drag speak-button" onClick={() => speak(item.question)}>
                听
              </button>
            ) : null}
          </p>

          <div className="quiz-options">
            {quiz.options.map((option, index) => {
              const className =
                wrong === option ? "wrong" : wrong && option === quiz.answerText ? "correct" : "";
              return (
                <button
                  key={option}
                  className={`quiz-option${className ? ` ${className}` : ""}`}
                  disabled={wrong !== null}
                  onClick={() => choose(option)}
                >
                  <span className="quiz-index">{index + 1}</span>
                  {option}
                </button>
              );
            })}
          </div>

          {wrong ? (
            <div className="quiz-feedback">
              <p className="meta">正确答案：{quiz.answerText}</p>
              {item.note ? (
                <div className="card-note">
                  <b>笔记</b>
                  <p>
                    <MarkedText text={item.note} />
                  </p>
                </div>
              ) : null}
              <button
                className={`grade-button ${stage === "en-zh" && !practice ? "danger" : "warning"} no-drag`}
                disabled={saving}
                onClick={() => void finish(stage === "en-zh" ? "forgotten" : "fuzzy")}
              >
                {wrongLabel}
              </button>
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}
