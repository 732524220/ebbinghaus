// 自动更新进度的共享类型：主进程、预加载、渲染层共用
export interface UpdateState {
  /** 目标版本 */
  version: string;
  phase: "downloading" | "error";
  /** 0~100 */
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
  /** 失败原因，只有 error 阶段有 */
  message?: string;
}
