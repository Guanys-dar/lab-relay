import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Compass, ExternalLink, X } from "lucide-react";
import { navigate } from "../lib/router";

interface TourStep {
  target: string;
  title: string;
  body: string;
  route?: string;
}

const TOUR_STEPS: TourStep[] = [
  {
    target: "nav-board",
    title: "① 委托板",
    body: "看全部悬赏与顶部待发草稿，开「只看我机器能接的」，点进卷轴一键发布、接取或验收。",
    route: "/board",
  },
  {
    target: "nav-gpus",
    title: "② 空闲算力",
    body: "查看成员忙闲与本地缓存数据集；在自己的机器卡上一键切「此刻空闲 / 夜间常空 / 需排队 / 暂忙」与公开状态。",
    route: "/gpus",
  },
  {
    target: "nav-agent",
    title: "③ 接入 Agent",
    body: "领个人令牌，复制 2 行命令 15 秒直连远程 MCP，让 Agent 跑腿同步显卡、推草稿与报进度。",
    route: "/agent",
  },
  {
    target: "user-menu",
    title: "④ 护栏与协会管理",
    body: "打开「六条护栏」、重看页面导览或退出；管理员在这里统一生成邀请码与配置飞书群通知。",
  },
];

interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

function findVisibleTargetRect(tourId: string): RectBox | null {
  const nodes = document.querySelectorAll<HTMLElement>(`[data-tour="${tourId}"]`);
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return { top: r.top, left: r.left, width: r.width, height: r.height };
    }
  }
  return null;
}

export function GuideTour({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<RectBox | null>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1280,
    h: typeof window !== "undefined" ? window.innerHeight : 800,
  }));

  const step = TOUR_STEPS[stepIdx] ?? TOUR_STEPS[0];

  const syncTarget = useCallback(() => {
    setViewport({ w: window.innerWidth, h: window.innerHeight });
    setRect(findVisibleTargetRect(step.target));
  }, [step.target]);

  useEffect(() => {
    if (open) {
      setStepIdx(0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    syncTarget();
    window.addEventListener("resize", syncTarget);
    window.addEventListener("scroll", syncTarget, true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") setStepIdx((i) => Math.min(TOUR_STEPS.length - 1, i + 1));
      else if (e.key === "ArrowLeft") setStepIdx((i) => Math.max(0, i - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", syncTarget);
      window.removeEventListener("scroll", syncTarget, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, syncTarget, onClose]);

  if (!open) return null;

  const padX = 5;
  const padY = rect && rect.height >= 50 ? 2 : 5;
  const spotTop = rect ? Math.max(2, rect.top - padY) : 0;
  const spotLeft = rect ? Math.max(2, rect.left - padX) : 0;
  const spotWidth = rect ? rect.width + padX * 2 : 0;
  const spotHeight = rect ? rect.height + padY * 2 : 0;

  const isNarrow = viewport.w <= 520;
  const cardWidth = isNarrow
    ? Math.max(280, viewport.w - 24)
    : Math.min(352, Math.max(280, viewport.w - 24));
  const preferredLeft = isNarrow
    ? 12
    : rect
      ? rect.left + rect.width / 2 - cardWidth / 2
      : (viewport.w - cardWidth) / 2;
  const cardLeft = Math.max(12, Math.min(viewport.w - cardWidth - 12, preferredLeft));
  const preferredTop = rect ? spotTop + spotHeight + 14 : 108;
  const cardTop = Math.min(viewport.h - 210, Math.max(68, preferredTop));

  const isFirst = stepIdx === 0;
  const isLast = stepIdx === TOUR_STEPS.length - 1;

  return createPortal(
    <div
      className="tour-layer"
      role="dialog"
      aria-modal="true"
      aria-label={`页面导览：${step.title}`}
    >
      <div className="tour-click-catcher" onMouseDown={onClose} />

      {rect ? (
        <div
          className="tour-spotlight"
          style={{
            top: spotTop,
            left: spotLeft,
            width: spotWidth,
            height: spotHeight,
          }}
        />
      ) : (
        <div className="tour-fallback-scrim" />
      )}

      <div
        className="parchment-sheet tour-card"
        style={{
          top: cardTop,
          left: cardLeft,
          width: cardWidth,
        }}
      >
        <div className="tour-card-head">
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Compass size={15} color="var(--brass-dark)" />
            <span className="pill pill-brass font-mono">
              {stepIdx + 1} / {TOUR_STEPS.length}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={onClose}
            aria-label="关闭页面导览"
            title="关闭导览"
          >
            <X size={15} />
          </button>
        </div>

        <h3 className="font-serif" style={{ margin: "6px 0 6px", fontSize: 16.5, fontWeight: 700 }}>
          {step.title}
        </h3>
        <p style={{ margin: "0 0 14px", fontSize: 13.5, color: "var(--ink-secondary)", lineHeight: 1.6 }}>
          {step.body}
        </p>

        <div className="tour-card-foot">
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={isFirst}
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            >
              <ArrowLeft size={12} />
              <span>上一步</span>
            </button>
            {step.route && (
              <button
                type="button"
                className="btn btn-brass-outline btn-xs"
                onClick={() => {
                  const targetRoute = step.route!;
                  onClose();
                  navigate(targetRoute);
                }}
              >
                <span>去这一页</span>
                <ExternalLink size={11} />
              </button>
            )}
          </div>

          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => {
              if (isLast) {
                onClose();
              } else {
                setStepIdx((i) => Math.min(TOUR_STEPS.length - 1, i + 1));
              }
            }}
          >
            <span>{isLast ? "完成导览" : "下一步"}</span>
            {!isLast && <ArrowRight size={12} />}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
