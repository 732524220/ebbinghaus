// 原文标记与公式的渲染组件；复习、管理、笔记共用

import { Fragment } from "react";
import { parseMarks } from "../../lib/marks.ts";
import { renderFormula, splitLatex } from "../../lib/latex.ts";

/** 公式段渲染成 KaTeX 的 HTML；data-src-len 记原文长度，选区偏移要靠它换算 */
function InlineText({ text }: { text: string }) {
  return (
    <>
      {splitLatex(text).map((segment, index) => {
        if (!segment.math) {
          return <Fragment key={index}>{segment.text}</Fragment>;
        }
        const html = renderFormula(segment.text, segment.display);
        if (!html) {
          // 兜底：LaTeX 有手误时原样显示，别让整段文字消失
          return <Fragment key={index}>{segment.source}</Fragment>;
        }
        return (
          <span
            className={segment.display ? "formula formula-display" : "formula"}
            data-src-len={segment.source.length}
            dangerouslySetInnerHTML={{ __html: html }}
            key={index}
          />
        );
      })}
    </>
  );
}

export function MarkedText({ text }: { text: string }) {
  return (
    <>
      {parseMarks(text).map((segment, index) => {
        if (segment.mark === "highlight") {
          return (
            <mark className="mark-highlight" key={index}>
              <InlineText text={segment.text} />
            </mark>
          );
        }
        if (segment.mark === "underline") {
          return (
            <u className="mark-underline" key={index}>
              <InlineText text={segment.text} />
            </u>
          );
        }
        return (
          <span key={index}>
            <InlineText text={segment.text} />
          </span>
        );
      })}
    </>
  );
}
