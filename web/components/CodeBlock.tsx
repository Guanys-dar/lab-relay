import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyToClipboard } from "../lib/format";

export function CodeBlock({
  title,
  code,
  maxHeight,
}: {
  title: string;
  code: string;
  maxHeight?: number;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="code-block">
      <div className="code-block-bar">
        <span className="code-block-title">{title}</span>
        <button
          type="button"
          className={`btn btn-xs ${copied ? "btn-pine" : "btn-secondary"}`}
          onClick={handleCopy}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre
        className="code-block-pre"
        style={maxHeight ? { maxHeight } : undefined}
      >
        {code}
      </pre>
    </div>
  );
}
