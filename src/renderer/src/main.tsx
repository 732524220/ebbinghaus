// 渲染层入口：把 React 挂到 #root
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
// 公式样式要排在自身样式之前，方便后面覆盖
import "katex/dist/katex.min.css";
import "./styles.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("缺少 #root 节点");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
