import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

function PlaceholderApp() {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem", color: "#2c241b" }}>
      <h1>算力搭子 · Lab Relay v2</h1>
      <p>基础工程与共享契约已初始化，前端界面即将接入。</p>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <PlaceholderApp />
    </StrictMode>,
  );
}
