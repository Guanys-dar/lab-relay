import { useState } from "react";
import { ArrowLeft, ArrowRight, Feather, Sparkles } from "lucide-react";
import { AppProvider, useApp } from "./context/AppContext";
import { GuideTour } from "./components/GuideTour";
import { GuildCrest } from "./components/GuildSvg";
import { ToastStack } from "./components/ToastStack";
import { TopBar } from "./components/TopBar";
import { navigate, questPath, useRoute } from "./lib/router";
import { AgentPage } from "./pages/AgentPage";
import { BoardPage } from "./pages/BoardPage";
import { GpusPage } from "./pages/GpusPage";
import { GuildGatePage } from "./pages/GuildGatePage";
import { HomePage } from "./pages/HomePage";
import { QuestDetailPage } from "./pages/QuestDetailPage";
import { RulesPage } from "./pages/RulesPage";

function DraftGuideCard() {
  const { user, quests } = useApp();
  if (!user) return null;
  const myDrafts = quests.filter((q) => q.state === "draft" && q.ownerId === user.id);

  return (
    <main className="page-shell-narrow">
      <div className="parchment-sheet" style={{ padding: "24px 26px", borderTop: "3.5px solid var(--crimson)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <Feather size={18} color="var(--crimson)" />
          <h1 className="font-serif" style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
            张贴新委托
          </h1>
        </div>
        <p style={{ margin: "0 0 16px", fontSize: 14, color: "var(--ink-secondary)", lineHeight: 1.65 }}>
          在实验仓库里让 Agent 调用 <code className="font-mono">relay_draft</code>{" "}
          跑冒烟并推草稿，草稿会直接出现在委托板顶部。
        </p>

        {myDrafts.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div className="field-label">你的待发草稿（{myDrafts.length}）</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {myDrafts.map((draft) => (
                <button
                  key={draft.id}
                  type="button"
                  className="turn-item"
                  onClick={() => navigate(questPath(draft.id))}
                >
                  <div className="turn-item-title">
                    <span className="font-mono" style={{ fontSize: 11.5, color: "var(--ink-muted)", marginRight: 6 }}>
                      {draft.id}
                    </span>
                    {draft.spec.title}
                  </div>
                  <div className="turn-item-reason">点进卷轴核验并点击「发布委托」→</div>
                </button>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-primary" onClick={() => navigate("/agent")}>
            <Sparkles size={14} />
            <span>去接入 Agent</span>
            <ArrowRight size={13} />
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => navigate("/board")}>
            <ArrowLeft size={14} />
            <span>返回委托板</span>
          </button>
        </div>
      </div>
    </main>
  );
}

function AppShell() {
  const { user, authLoading } = useApp();
  const route = useRoute();
  const [tourOpen, setTourOpen] = useState(false);

  if (authLoading) {
    return (
      <main className="gate-page">
        <div style={{ textAlign: "center", color: "var(--ink-muted)" }}>
          <div style={{ display: "inline-flex", marginBottom: 10 }}>
            <GuildCrest size={48} />
          </div>
          <div className="font-serif" style={{ fontSize: 16, color: "var(--ink-secondary)" }}>
            正在核验入厅凭证…
          </div>
        </div>
      </main>
    );
  }

  // Strict Private Guild Gate: NEVER render home/board skeleton, quest titles, or counts when unauthenticated
  if (!user) {
    return (
      <>
        <GuildGatePage />
        <ToastStack />
      </>
    );
  }

  return (
    <>
      <TopBar route={route} onStartTour={() => setTourOpen(true)} />
      {route.page === "home" && <HomePage onStartTour={() => setTourOpen(true)} />}
      {route.page === "board" && <BoardPage />}
      {route.page === "quest" && <QuestDetailPage questId={route.questId} />}
      {route.page === "gpus" && <GpusPage />}
      {route.page === "publish" && <DraftGuideCard />}
      {route.page === "agent" && <AgentPage />}
      {route.page === "rules" && <RulesPage />}
      <GuideTour open={tourOpen} onClose={() => setTourOpen(false)} />
      <ToastStack />
    </>
  );
}

export function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}
