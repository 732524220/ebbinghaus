// 更新进度浮窗：下载时显示真实百分比与速度，失败时提供手动下载入口
import { useEffect, useState } from "react";
import type { UpdateState } from "../../lib/update.ts";

function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1);
}

export function Update() {
  const [state, setState] = useState<UpdateState | null>(null);

  useEffect(() => {
    // 浮窗是透明窗口，这一页不需要铺满背景
    document.body.classList.add("update-page");
    const off = window.ebbinghaus.onUpdateState(setState);
    return () => {
      off();
      document.body.classList.remove("update-page");
    };
  }, []);

  const percent = state ? Math.max(0, Math.min(100, Math.round(state.percent))) : 0;
  const speed =
    state && state.bytesPerSecond > 0 ? `${megabytes(state.bytesPerSecond)} MB/s` : "";
  const size =
    state && state.total > 0
      ? `${megabytes(state.transferred)} / ${megabytes(state.total)} MB`
      : "";
  const title = !state
    ? "正在检查更新"
    : state.phase === "error"
      ? "更新下载失败"
      : `正在下载 v${state.version}`;

  return (
    <div className="update-card">
      <div className="update-head drag-region">
        <span className="update-title">{title}</span>
        <button
          className="icon-button no-drag"
          onClick={() => window.ebbinghaus.hideWindow()}
          title="隐藏"
        >
          ×
        </button>
      </div>

      {state?.phase === "error" ? (
        <>
          <p className="update-message">{state.message || "网络异常，请稍后再试。"}</p>
          <div className="update-actions">
            <button
              className="primary-button"
              onClick={() => window.ebbinghaus.openUpdatePage()}
            >
              打开下载页
            </button>
            <button className="link-button" onClick={() => window.ebbinghaus.hideWindow()}>
              关闭
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="update-bar">
            <div className="update-bar-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="update-meta">
            <span>{size || "准备中…"}</span>
            <span>{speed ? `${percent}% · ${speed}` : `${percent}%`}</span>
          </div>
        </>
      )}
    </div>
  );
}
