// 项目：艾宾浩斯 —— 页图手写标注的数据形状与校验
// 坐标一律归一化到 0~1，和页图实际显示尺寸无关；按「讲义 + 页码」单独存一份。

/** 标注工具：画笔、荧光笔、橡皮（橡皮按整笔删除，不产生新笔画） */
export type AnnotationTool = "pen" | "highlighter" | "eraser";

/** 笔画的落点，x / y 都是相对页图宽高的比例 */
export interface AnnotationPoint {
  x: number;
  y: number;
}

/** 一笔标注；橡皮不存笔画，因此没有 eraser 类型 */
export interface AnnotationStroke {
  id: string;
  tool: "pen" | "highlighter";
  /** CSS 颜色，如 #1c1c1e */
  color: string;
  /** 线宽（像素），渲染时按页图显示宽度固定，不随缩放变化 */
  width: number;
  points: AnnotationPoint[];
}

/** 一页的标注文件内容 */
export interface AnnotationDoc {
  version: 1;
  page: number;
  strokes: AnnotationStroke[];
}

/** 单页最多保存的笔画数与单笔点数，防止异常数据把文件撑大 */
const MAX_STROKES = 500;
const MAX_POINTS = 5000;

/** 把坐标压回 0~1；非有限数按 0 处理 */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

/** 讲义 id 是 randomUUID 生成的，其他形状一律拒绝 */
export function isSourceId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

/** 页码必须是从 1 开始的正整数 */
export function isPageNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** 空的一页标注 */
export function emptyAnnotationDoc(page: number): AnnotationDoc {
  return { version: 1, page, strokes: [] };
}

/** 把外部读到的任意值整理成合法的标注；不合法就返回空标注 */
export function parseAnnotationDoc(raw: unknown, page: number): AnnotationDoc {
  if (!raw || typeof raw !== "object") {
    return emptyAnnotationDoc(page);
  }
  const record = raw as { version?: unknown; strokes?: unknown };
  if (record.version !== 1 || !Array.isArray(record.strokes)) {
    return emptyAnnotationDoc(page);
  }
  const strokes: AnnotationStroke[] = [];
  for (const entry of record.strokes) {
    if (strokes.length >= MAX_STROKES) {
      break;
    }
    const stroke = parseStroke(entry);
    if (stroke) {
      strokes.push(stroke);
    }
  }
  return { version: 1, page, strokes };
}

function parseStroke(raw: unknown): AnnotationStroke | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const record = raw as {
    id?: unknown;
    tool?: unknown;
    color?: unknown;
    width?: unknown;
    points?: unknown;
  };
  if (record.tool !== "pen" && record.tool !== "highlighter") {
    return null;
  }
  if (!Array.isArray(record.points)) {
    return null;
  }
  const points: AnnotationPoint[] = [];
  for (const point of record.points) {
    if (points.length >= MAX_POINTS) {
      break;
    }
    if (!point || typeof point !== "object") {
      continue;
    }
    const { x, y } = point as { x?: unknown; y?: unknown };
    if (typeof x !== "number" || typeof y !== "number") {
      continue;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      continue;
    }
    points.push({ x: clamp01(x), y: clamp01(y) });
  }
  if (points.length === 0) {
    return null;
  }
  const width =
    typeof record.width === "number" && Number.isFinite(record.width)
      ? Math.min(40, Math.max(0.5, record.width))
      : record.tool === "highlighter"
        ? 16
        : 2.5;
  const color =
    typeof record.color === "string" && /^#[0-9a-f]{3,8}$/i.test(record.color)
      ? record.color
      : record.tool === "highlighter"
        ? "#ffd600"
        : "#1c1c1e";
  const id =
    typeof record.id === "string" && record.id
      ? record.id
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return { id, tool: record.tool, color, width, points };
}
