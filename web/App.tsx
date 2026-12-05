import { useState } from "react";
import { AppProvider, useApp } from "./context/AppContext";
import { GuideTour } from "./components/GuideTour";
import { GuildCrest } from "./components/GuildSvg";
import { ToastStack } from "./components/ToastStack";
import { TopBar } from "./components/TopBar";
import { useRoute } from "./lib/router";
import { AgentPage } from "./pages/AgentPage";
import { BoardPage } from "./pages/BoardPage";
import { GpusPage } from "./pages/GpusPage";
import { GuildGatePage } from "./pages/GuildGatePage";
import { HomePage } from "./pages/HomePage";
import { PublishPage } from "./pages/PublishPage";
import { QuestDetailPage } from "./pages/QuestDetailPage";
import { RulesPage } from "./pages/RulesPage";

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
      {route.page === "publish" && <PublishPage query={route.query} />}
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
