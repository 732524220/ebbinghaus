// 页图标注数据校验的单测

import assert from "node:assert/strict";
import test from "node:test";
import {
  clamp01,
  emptyAnnotationDoc,
  isPageNumber,
  isSourceId,
  parseAnnotationDoc,
} from "./annotations.ts";

const SOURCE_ID = "3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b";

test("坐标压回 0~1", () => {
  assert.equal(clamp01(-0.5), 0);
  assert.equal(clamp01(1.5), 1);
  assert.equal(clamp01(0.25), 0.25);
  assert.equal(clamp01(Number.NaN), 0);
});

test("识别讲义 id 与页码", () => {
  assert.equal(isSourceId(SOURCE_ID), true);
  assert.equal(isSourceId("not-a-uuid"), false);
  assert.equal(isSourceId(null), false);
  assert.equal(isPageNumber(3), true);
  assert.equal(isPageNumber(0), false);
  assert.equal(isPageNumber(1.5), false);
});

test("正常标注原样解析，坐标越界会被压回", () => {
  const doc = parseAnnotationDoc(
    {
      version: 1,
      page: 7,
      strokes: [
        {
          id: "s1",
          tool: "pen",
          color: "#1c1c1e",
          width: 2.5,
          points: [
            { x: -0.2, y: 0.5 },
            { x: 1.4, y: 0.25 },
            { x: 0.3, y: 1.2 },
          ],
        },
      ],
    },
    7,
  );
  assert.equal(doc.version, 1);
  assert.equal(doc.page, 7);
  assert.equal(doc.strokes.length, 1);
  assert.deepEqual(doc.strokes[0].points, [
    { x: 0, y: 0.5 },
    { x: 1, y: 0.25 },
    { x: 0.3, y: 1 },
  ]);
});

test("不合法文件返回空标注", () => {
  assert.deepEqual(parseAnnotationDoc(null, 2), emptyAnnotationDoc(2));
  assert.deepEqual(parseAnnotationDoc("bad", 2), emptyAnnotationDoc(2));
  assert.deepEqual(parseAnnotationDoc({ version: 2, strokes: [] }, 2), emptyAnnotationDoc(2));
  assert.deepEqual(parseAnnotationDoc({ version: 1, strokes: "x" }, 2), emptyAnnotationDoc(2));
});

test("丢掉缺点的笔画与未知工具", () => {
  const doc = parseAnnotationDoc(
    {
      version: 1,
      strokes: [
        { id: "a", tool: "pen", points: [] },
        { id: "b", tool: "eraser", points: [{ x: 0.1, y: 0.1 }] },
        { id: "c", tool: "highlighter", points: [{ x: 0.1, y: 0.1 }] },
        { id: "d", tool: "pen", points: [{ x: "0.5", y: 0.5 }] },
      ],
    },
    1,
  );
  assert.equal(doc.strokes.length, 1);
  assert.equal(doc.strokes[0].tool, "highlighter");
  assert.equal(doc.strokes[0].color, "#ffd600");
});
