// 原文标记的渲染组件；复习、管理、笔记共用

import { parseMarks } from "../../lib/marks.ts";

export function MarkedText({ text }: { text: string }) {
  return (
    <>
      {parseMarks(text).map((segment, index) => {
        if (segment.mark === "highlight") {
          return (
            <mark className="mark-highlight" key={index}>
              {segment.text}
            </mark>
          );
        }
        if (segment.mark === "underline") {
          return (
            <u className="mark-underline" key={index}>
              {segment.text}
            </u>
          );
        }
        return <span key={index}>{segment.text}</span>;
      })}
    </>
  );
}
