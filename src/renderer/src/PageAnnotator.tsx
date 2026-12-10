// 项目：艾宾浩斯 —— 页图手写标注层
// 页图用 <img> 显示，标注画在叠加的 SVG 上；坐标归一化到 0~1，换尺寸不会走样。
// 画笔 / 荧光笔 / 橡皮（按整笔删除）/ 撤销 / 清空；每次落笔立即保存。
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  clamp01,
  type AnnotationDoc,
  type AnnotationPoint,
  type AnnotationStroke,
  type AnnotationTool,
} from "../../lib/annotations.ts";

interface Props {
  sourceId: string;
  page: number;
  imageUrl: string;
  /** 默认只读；进入编辑后才会出现工具条并接收指针事件 */
  editable: boolean;
  /** 编辑完成（点「完成」或按 Esc）时由父组件切回只读 */
  onDone?: () => void;
}

const COLORS = [
  { value: "#1c1c1e", label: "黑色" },
  { value: "#c0392b", label: "红色" },
];
const HIGHLIGHT_COLOR = "#ffd600";
const PEN_WIDTH = 2.5;
const HIGHLIGHT_WIDTH = 16;
const MAX_HISTORY = 50;
const ERASE_RADIUS = 10;
/** 相邻采样点太近就不记，减少文件体积 */
const MIN_DISTANCE = 0.0015;

interface Size {
  width: number;
  height: number;
}

function newStrokeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 点到线段的距离，用于橡皮命中判断 */
function distanceToSegment(
  x: number,
  y: number,
  start: { x: number; y: number },
  end: { x: number; y: number },
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return Math.hypot(x - start.x, y - start.y);
  }
  const ratio = Math.min(1, Math.max(0, ((x - start.x) * dx + (y - start.y) * dy) / lengthSquared));
  return Math.hypot(x - (start.x + ratio * dx), y - (start.y + ratio * dy));
}

function StrokeShape({ stroke, size }: { stroke: AnnotationStroke; size: Size }) {
  if (size.width === 0 || size.height === 0) {
    return null;
  }
  if (stroke.points.length === 1) {
    const point = stroke.points[0];
    return (
      <circle
        cx={point.x * size.width}
        cy={point.y * size.height}
        r={Math.max(1, stroke.width / 2)}
        fill={stroke.color}
        opacity={stroke.tool === "highlighter" ? 0.55 : 1}
      />
    );
  }
  const points = stroke.points
    .map((point) => `${point.x * size.width},${point.y * size.height}`)
    .join(" ");
  return (
    <polyline
      className={stroke.tool === "highlighter" ? "annotator-highlight" : undefined}
      points={points}
      fill="none"
      stroke={stroke.color}
      strokeWidth={stroke.width}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

export function PageAnnotator({ sourceId, page, imageUrl, editable, onDone }: Props) {
  const [strokes, setStrokes] = useState<AnnotationStroke[]>([]);
  // 撤销栈里存每个操作前的完整笔画列表，橡皮与清空也能撤回
  const [history, setHistory] = useState<AnnotationStroke[][]>([]);
  const [draft, setDraft] = useState<AnnotationStroke | null>(null);
  const [tool, setTool] = useState<AnnotationTool>("pen");
  const [color, setColor] = useState(COLORS[0].value);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  // 当前正在画的那一笔，pointermove 频繁触发时用 ref 取最新值
  const draftRef = useRef<AnnotationStroke | null>(null);
  const drawingRef = useRef<number | null>(null);
  // 保存串行执行，避免快速撤销/重画时旧请求覆盖新结果
  const saveChain = useRef<Promise<void>>(Promise.resolve());

  // 换讲义或换页时重新读取该页标注
  useEffect(() => {
    let cancelled = false;
    setStrokes([]);
    setHistory([]);
    setDraft(null);
    draftRef.current = null;
    drawingRef.current = null;
    setError("");
    setLoaded(false);
    window.ebbinghaus
      .getAnnotations(sourceId, page)
      .then((doc: AnnotationDoc) => {
        if (cancelled) {
          return;
        }
        setStrokes(doc.strokes);
        setLoaded(true);
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return;
        }
        setError(caught instanceof Error ? caught.message : String(caught));
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceId, page]);

  // 页图加载完成或窗口缩放后，SVG 的像素尺寸要跟着变
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) {
      return;
    }
    const update = (): void =>
      setSize({ width: surface.clientWidth, height: surface.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(surface);
    return () => observer.disconnect();
  }, []);

  function persist(next: AnnotationStroke[]): void {
    const doc: AnnotationDoc = { version: 1, page, strokes: next };
    saveChain.current = saveChain.current
      .then(() => window.ebbinghaus.saveAnnotations(sourceId, page, doc))
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : String(caught));
      });
  }

  function commit(next: AnnotationStroke[]): void {
    setHistory((list) => [...list.slice(-(MAX_HISTORY - 1)), strokes]);
    setStrokes(next);
    persist(next);
  }

  function undo(): void {
    if (history.length === 0) {
      return;
    }
    const previous = history[history.length - 1];
    setHistory((list) => list.slice(0, -1));
    setStrokes(previous);
    persist(previous);
  }

  function clearAll(): void {
    if (strokes.length === 0) {
      return;
    }
    if (!window.confirm("清空本页所有标注？")) {
      return;
    }
    commit([]);
  }

  /** 屏幕坐标换成 0~1 的页图坐标 */
  function pointOf(event: ReactPointerEvent<HTMLDivElement>): AnnotationPoint {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return { x: 0, y: 0 };
    }
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    };
  }

  /** 找出点击位置下方的笔画，从上往下找 */
  function hitStroke(point: AnnotationPoint): string | null {
    if (size.width === 0 || size.height === 0) {
      return null;
    }
    const x = point.x * size.width;
    const y = point.y * size.height;
    for (let index = strokes.length - 1; index >= 0; index -= 1) {
      const stroke = strokes[index];
      const points = stroke.points.map((item) => ({
        x: item.x * size.width,
        y: item.y * size.height,
      }));
      if (points.length === 1) {
        const radius = Math.max(ERASE_RADIUS, stroke.width / 2);
        if (Math.hypot(points[0].x - x, points[0].y - y) <= radius) {
          return stroke.id;
        }
        continue;
      }
      for (let i = 1; i < points.length; i += 1) {
        const radius = Math.max(ERASE_RADIUS, stroke.width / 2);
        if (distanceToSegment(x, y, points[i - 1], points[i]) <= radius) {
          return stroke.id;
        }
      }
    }
    return null;
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!editable || !loaded) {
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const point = pointOf(event);
    if (tool === "eraser") {
      const id = hitStroke(point);
      if (id) {
        commit(strokes.filter((stroke) => stroke.id !== id));
      }
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drawingRef.current = event.pointerId;
    const stroke: AnnotationStroke = {
      id: newStrokeId(),
      tool,
      color: tool === "highlighter" ? HIGHLIGHT_COLOR : color,
      width: tool === "highlighter" ? HIGHLIGHT_WIDTH : PEN_WIDTH,
      points: [point],
    };
    draftRef.current = stroke;
    setDraft(stroke);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (drawingRef.current === null || drawingRef.current !== event.pointerId) {
      return;
    }
    const current = draftRef.current;
    if (!current) {
      return;
    }
    const point = pointOf(event);
    const last = current.points[current.points.length - 1];
    if (Math.hypot(point.x - last.x, point.y - last.y) < MIN_DISTANCE) {
      return;
    }
    const next = { ...current, points: [...current.points, point] };
    draftRef.current = next;
    setDraft(next);
  }

  function finishStroke(event: ReactPointerEvent<HTMLDivElement>): void {
    if (drawingRef.current !== event.pointerId) {
      return;
    }
    drawingRef.current = null;
    const finished = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (finished) {
      commit([...strokes, finished]);
    }
  }

  // Ctrl+Z 撤销，Esc 退出编辑；输入框里按不拦截
  useEffect(() => {
    if (!editable) {
      return;
    }
    function handleKey(event: KeyboardEvent): void {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        onDone?.();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        undo();
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });

  return (
    <div className="page-annotator">
      {editable ? (
        <div className="annotator-toolbar no-drag">
          <div className="annotator-tools">
            <button
              className={`annotator-tool${tool === "pen" ? " active" : ""}`}
              onClick={() => setTool("pen")}
            >
              画笔
            </button>
            <button
              className={`annotator-tool${tool === "highlighter" ? " active" : ""}`}
              onClick={() => setTool("highlighter")}
            >
              荧光笔
            </button>
            <button
              className={`annotator-tool${tool === "eraser" ? " active" : ""}`}
              onClick={() => setTool("eraser")}
            >
              橡皮
            </button>
          </div>
          {tool === "pen" ? (
            <div className="annotator-colors">
              {COLORS.map((option) => (
                <button
                  key={option.value}
                  className={`annotator-swatch${color === option.value ? " active" : ""}`}
                  style={{ background: option.value }}
                  aria-label={option.label}
                  title={option.label}
                  onClick={() => setColor(option.value)}
                />
              ))}
            </div>
          ) : null}
          <div className="annotator-actions">
            <button className="link-button no-drag" onClick={undo} disabled={history.length === 0}>
              撤销
            </button>
            <button className="link-button no-drag" onClick={clearAll} disabled={strokes.length === 0}>
              清空
            </button>
            <button className="primary-button no-drag" onClick={() => onDone?.()}>
              完成
            </button>
          </div>
        </div>
      ) : null}

      <div
        className={`annotator-surface${editable ? " is-editable" : ""}${
          editable && tool === "eraser" ? " is-erasing" : ""
        }`}
        ref={surfaceRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
      >
        <img className="annotator-image" src={imageUrl} alt={`第 ${page} 页`} draggable={false} />
        <svg
          className="annotator-svg"
          width={size.width}
          height={size.height}
          viewBox={`0 0 ${size.width} ${size.height}`}
          aria-hidden="true"
        >
          {strokes.map((stroke) => (
            <StrokeShape stroke={stroke} size={size} key={stroke.id} />
          ))}
          {draft ? <StrokeShape stroke={draft} size={size} /> : null}
        </svg>
      </div>

      {error ? <p className="error-text">{error}</p> : null}
      {editable ? <p className="footnote">Ctrl+Z 撤销 · Esc 退出标注</p> : null}
    </div>
  );
}
