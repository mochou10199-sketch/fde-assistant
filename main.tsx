import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { FDEWorkbench } from "./app/components/FDEWorkbench";
import "./app/globals.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("FDE助手缺少应用挂载节点");
}

createRoot(root).render(
  <StrictMode>
    <FDEWorkbench />
  </StrictMode>,
);
