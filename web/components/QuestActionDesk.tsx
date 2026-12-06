import { useMemo, useState } from "react";
import { ArrowRight, Check, GitBranch } from "lucide-react";
import type { GpuProfile, Quest, QuestEvent, QuestPhase, User } from "../../shared";
import { formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { navigate, questPath } from "../lib/router";
import { ActionModals } from "./desk/ActionModals";
import { ActiveDesk } from "./desk/ActiveDesk";
import { DoneDesk } from "./desk/DoneDesk";
import { DraftDesk } from "./desk/DraftDesk";
import { OpenDesk } from "./desk/OpenDesk";
import { ReviewDesk } from "./desk/ReviewDesk";
import type { DeskModalKind } from "./desk/types";

const STEPPER_ITEMS = [
  { key: "claim", label: "接取" },
  { key: "prepare", label: "准备" },
  { key: "smoke", label: "冒烟" },
  { key: "run", label: "运行" },
  { key: "review", label: "验收" },
] as const;

function getStepperIndex(quest: Quest): { activeIdx: number; allDone: boolean; isReturned: boolean } {
  const isReturned = quest.state === "claimed" && quest.flags.includes("returned");
  if (quest.state === "done") return { activeIdx: 5, allDone: true, isReturned: false };
  if (quest.state === "reviewing") return { activeIdx: 4, allDone: false, isReturned: false };
  if (quest.state === "claimed") {
    const map: Record<QuestPhase, number> = {
      preparing: 1,
      queued: 1,
      smoking: 2,
      running: 3,
      collecting: 3,
    };
    return { activeIdx: quest.phase ? map[quest.phase] : 1, allDone: false, isReturned };
  }
  return { activeIdx: 0, allDone: false, isReturned: false };
}

export function QuestActionDesk({
  quest,
  events,
  viewer,
  myGpus,
  allGpus,
  allQuests,
  users,
  onMutated,
}: {
  quest: Quest;
  events: QuestEvent[];
  viewer: User;
  myGpus: GpuProfile[];
  allGpus: GpuProfile[];
  allQuests: Quest[];
  users: User[];
  onMutated: () => Promise<void>;
}) {
  const { pushToast, refreshQuests } = useApp();
  const [activeModal, setActiveModal] = useState<DeskModalKind>(null);
  const [busy, setBusy] = useState(false);

  const isOwner = quest.ownerId === viewer.id;
  const isAssignee = quest.assigneeId === viewer.id;
  const isDirected = quest.spec.mode === "directed";
  const isDirectedToViewer = isDirected && quest.spec.targetUserId === viewer.id;
  const targetUser = isDirected
    ? users.find((u) => u.id === quest.spec.targetUserId) ?? null
    : null;

  const lineageQuests = useMemo(() => {
    const parent = quest.parentQuestId
      ? allQuests.find((q) => q.id === quest.parentQuestId) ?? null
      : null;
    const children = allQuests.filter((q) => q.parentQuestId === quest.id);
    if (!parent && !quest.parentQuestId && !quest.reusesEnvFrom && children.length === 0) {
      return null;
    }
    return { parent, children };
  }, [allQuests, quest]);

  const runAction = async (fn: () => Promise<void>, successMsg: string) => {
    setBusy(true);
    try {
      await fn();
      pushToast("success", successMsg);
      setActiveModal(null);
      await Promise.all([onMutated(), refreshQuests()]);
    } catch (err) {
      const { message, next } = formatApiError(err);
      pushToast("error", message, next);
    } finally {
      setBusy(false);
    }
  };

  const acceptNote = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev.type === "accepted") {
        const raw = typeof ev.payload?.note === "string" ? ev.payload.note.trim() : "";
        if (raw) return raw;
      }
    }
    return null;
  }, [events]);

  const stepper = getStepperIndex(quest);

  return (
    <>
      {/* 5-step Compass-Diamond Milestone Trail */}
      <div className="parchment-sheet phase-stepper" aria-label="委托流转阶段">
        {STEPPER_ITEMS.map((item, idx) => {
          const isDone = stepper.allDone || idx < stepper.activeIdx;
          const isCurrent = !stepper.allDone && idx === stepper.activeIdx;
          let stepClass = "phase-step";
          if (isDone) stepClass += " done";
          else if (isCurrent) {
            if (stepper.isReturned) stepClass += " returned";
            else if (quest.state === "open" || quest.state === "reviewing") {
              stepClass += " active-crimson";
            } else {
              stepClass += " active-teal";
            }
          }

          return (
            <div key={item.key} className={stepClass}>
              <span className="phase-diamond">
                <span>
                  {isDone ? (
                    <Check size={11} />
                  ) : isCurrent && stepper.isReturned ? (
                    "!"
                  ) : (
                    idx + 1
                  )}
                </span>
              </span>
              <span className="phase-label">{item.label}</span>
            </div>
          );
        })}
      </div>

      {/* State-Specific Action Desk */}
      {quest.state === "draft" && isOwner && (
        <DraftDesk
          quest={quest}
          busy={busy}
          runAction={runAction}
          onOpenModal={setActiveModal}
        />
      )}

      {quest.state === "open" && (
        <OpenDesk
          quest={quest}
          isOwner={isOwner}
          isDirected={isDirected}
          isDirectedToViewer={isDirectedToViewer}
          targetUser={targetUser}
          myGpus={myGpus}
          allGpus={allGpus}
          busy={busy}
          runAction={runAction}
          onOpenModal={setActiveModal}
        />
      )}

      {quest.state === "claimed" && (
        <ActiveDesk
          quest={quest}
          isOwner={isOwner}
          isAssignee={isAssignee}
          busy={busy}
          runAction={runAction}
          onOpenSubmit={() => setActiveModal("submit")}
          onOpenModal={setActiveModal}
        />
      )}

      {quest.state === "reviewing" && (
        <ReviewDesk
          quest={quest}
          isOwner={isOwner}
          busy={busy}
          onOpenAccept={() => setActiveModal("accept")}
          onOpenModal={setActiveModal}
        />
      )}

      {(quest.state === "done" || quest.state === "cancelled") && (
        <DoneDesk quest={quest} acceptNote={acceptNote} />
      )}

      {/* Optional Slim Experiment Lineage Card */}
      {lineageQuests && (
        <div className="parchment-sheet" style={{ padding: "12px 14px" }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "var(--brass-dark)",
              display: "flex",
              alignItems: "center",
              gap: 5,
              marginBottom: 8,
            }}
          >
            <GitBranch size={13} />
            <span>关联实验链</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {quest.parentQuestId && (
              <button
                type="button"
                className="lineage-link"
                style={{ color: "var(--ink-secondary)" }}
                onClick={() => navigate(questPath(quest.parentQuestId!))}
              >
                <span>
                  父单 <strong className="font-mono">{quest.parentQuestId}</strong>
                  {lineageQuests.parent ? ` · ${lineageQuests.parent.spec.title}` : ""}
                </span>
              </button>
            )}
            <div className="lineage-current">
              ↳ <span className="font-mono">{quest.id}</span>（当前）
            </div>
            {lineageQuests.children.map((child) => (
              <button
                key={child.id}
                type="button"
                className="lineage-link"
                style={{ paddingLeft: 12, color: "var(--crimson)" }}
                onClick={() => navigate(questPath(child.id))}
              >
                <span style={{ minWidth: 0 }}>
                  ↳ <strong className="font-mono">{child.id}</strong> · {child.spec.title}
                </span>
                <ArrowRight size={12} style={{ flexShrink: 0, marginTop: 3 }} />
              </button>
            ))}
          </div>
        </div>
      )}

      <ActionModals
        activeModal={activeModal}
        onClose={() => setActiveModal(null)}
        quest={quest}
        busy={busy}
        setBusy={setBusy}
        runAction={runAction}
      />
    </>
  );
}
