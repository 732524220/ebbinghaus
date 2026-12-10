// 渲染层入口：把 React 挂到 #root
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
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
