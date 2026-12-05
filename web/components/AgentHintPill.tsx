import { useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, Sparkles } from "lucide-react";
import { copyToClipboard } from "../lib/format";

export function AgentHintPill({
  label = "交给随行 Agent",
  prompt,
}: {
  label?: string;
  prompt: string;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(prompt);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="agent-pill-wrap">
      <button
        type="button"
        className="agent-pill-toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Sparkles size={13} />
          <span>{label}</span>
        </span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>
      {open && (
        <div className="agent-pill-body">
          <div className="agent-pill-cmd">{prompt}</div>
          <button
            type="button"
            className={`btn btn-xs ${copied ? "btn-pine" : "btn-secondary"}`}
            onClick={handleCopy}
            aria-label={copied ? "已复制提示词" : "复制给 Agent 的指令"}
            style={{ flexShrink: 0 }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
      )}
    </div>
  );
}
