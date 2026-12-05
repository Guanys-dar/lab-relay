import { useEffect, useRef, useState } from "react";
import {
  Bell,
  ChevronDown,
  Compass,
  Cpu,
  Feather,
  KeyRound,
  LogOut,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { GPU_STATUS_META } from "../lib/format";
import { navigate, type AppRoute } from "../lib/router";
import { AdminInviteModal } from "./AdminInviteModal";
import { GuildCrest, UserSealAvatar } from "./GuildSvg";

export function TopBar({
  route,
  onStartTour,
}: {
  route: AppRoute;
  onStartTour: () => void;
}) {
  const {
    user,
    myGpus,
    actionRequiredQuests,
    hasIdleGpuNow,
    hasActiveToken,
    sseStatus,
    logout,
  } = useApp();

  const [menuOpen, setMenuOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  if (!user) return null;

  const turnCount = actionRequiredQuests.length;
  const primaryGpu = myGpus[0] ?? null;
  const liveConnected = sseStatus === "live";

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="topbar-left">
            <button
              type="button"
              className="brand-btn"
              onClick={() => navigate("/")}
            >
              <GuildCrest size={38} />
              <div>
                <div className="brand-title">算力搭子</div>
                <div className="brand-sub">冒险家委托厅 · LAB RELAY</div>
              </div>
            </button>

            <nav className="nav-links" aria-label="主导航">
              <button
                type="button"
                className={`nav-link ${route.page === "home" ? "active" : ""}`}
                onClick={() => navigate("/")}
              >
                <span>主页</span>
              </button>

              <button
                type="button"
                data-tour="nav-board"
                className={`nav-link ${route.page === "board" || route.page === "quest" ? "active" : ""}`}
                onClick={() => navigate("/board")}
              >
                <span>委托板</span>
                {turnCount > 0 && <span className="nav-badge">{turnCount}</span>}
              </button>

              <button
                type="button"
                data-tour="nav-gpus"
                className={`nav-link ${route.page === "gpus" ? "active" : ""}`}
                onClick={() => navigate("/gpus")}
              >
                <span>空闲算力</span>
                {hasIdleGpuNow && <span className="nav-dot-pine" title="当前有同门机器此刻空闲" />}
              </button>

              <button
                type="button"
                data-tour="nav-agent"
                className={`nav-link ${route.page === "agent" ? "active" : ""}`}
                onClick={() => navigate("/agent")}
              >
                <span>接入 Agent</span>
                {hasActiveToken && (
                  <span
                    className="nav-dot-pine"
                    style={{ opacity: 0.7 }}
                    title="已配置活跃 Agent 令牌"
                  />
                )}
              </button>

              <button
                type="button"
                className={`nav-link ${route.page === "rules" ? "active" : ""}`}
                onClick={() => navigate("/rules")}
              >
                <span>六条护栏</span>
              </button>
            </nav>
          </div>

          <div className="topbar-right">
            <span
              className="live-indicator live-indicator-desktop"
              title={liveConnected ? "实时事件流已连接，状态变动自动刷新" : "正在连接实时事件流"}
            >
              <span className={`live-dot ${liveConnected ? "live" : "reconnecting"}`} />
              <span>{liveConnected ? "已同步" : "重连中"}</span>
            </span>

            <button
              type="button"
              data-tour="btn-publish"
              className="btn btn-primary"
              onClick={() => navigate("/new")}
              aria-label="张贴新委托"
            >
              <Feather size={14} />
              <span>张贴委托</span>
            </button>

            <div className="user-menu-wrap" ref={menuRef}>
              <button
                type="button"
                data-tour="user-menu"
                className="user-menu-trigger"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                aria-label={`用户菜单：${user.displayName}`}
                title={user.displayName}
              >
                <UserSealAvatar
                  displayName={user.displayName}
                  seed={user.username}
                  size={34}
                  brassRing
                />
                <ChevronDown size={14} color="var(--brass-dark)" />
              </button>

              {menuOpen && (
                <div className="user-dropdown" role="menu">
                  <div className="user-dropdown-head">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                      }}
                    >
                      <strong style={{ fontSize: 14, color: "var(--ink-primary)" }}>
                        {user.displayName}
                      </strong>
                      <span className={`pill ${user.role === "admin" ? "pill-brass" : "pill-muted"}`}>
                        {user.role === "admin" ? "协会执事" : "协会成员"}
                      </span>
                    </div>
                    {user.title && (
                      <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                        {user.title}
                      </div>
                    )}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        marginTop: 6,
                        fontSize: 11.5,
                        color: liveConnected ? "var(--pine)" : "var(--ochre)",
                      }}
                    >
                      <span className={`live-dot ${liveConnected ? "live" : "reconnecting"}`} />
                      <span>{liveConnected ? "大厅实时同步正常" : "实时连接重试中"}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="user-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onStartTour();
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <Compass size={14} color="var(--brass-dark)" />
                      <span>页面点击导览</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="user-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate("/gpus#my-gpu");
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <Cpu size={14} color="var(--brass-dark)" />
                      <span>我的算力状态</span>
                    </span>
                    {primaryGpu ? (
                      <span className={`pill pill-${GPU_STATUS_META[primaryGpu.status].tone}`}>
                        {GPU_STATUS_META[primaryGpu.status].short}
                      </span>
                    ) : (
                      <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>未登记</span>
                    )}
                  </button>

                  <button
                    type="button"
                    className="user-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate("/agent#webhooks");
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <Bell size={14} color="var(--brass-dark)" />
                      <span>通知 Webhook 设置</span>
                    </span>
                  </button>

                  {user.role === "admin" && (
                    <button
                      type="button"
                      className="user-dropdown-item"
                      onClick={() => {
                        setMenuOpen(false);
                        setInviteOpen(true);
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                        <KeyRound size={14} color="var(--brass-dark)" />
                        <span>邀请码管理</span>
                      </span>
                    </button>
                  )}

                  <div
                    style={{
                      height: 1,
                      background: "var(--border-subtle)",
                      margin: "5px 4px",
                    }}
                  />

                  <button
                    type="button"
                    className="user-dropdown-item danger"
                    onClick={() => {
                      setMenuOpen(false);
                      void logout();
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <LogOut size={14} />
                      <span>退出登录</span>
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mobile 2nd row navigation (5 compact items, mirrored data-tour attributes) */}
        <nav className="topbar-mobile-nav" aria-label="移动主导航">
          <button
            type="button"
            className={route.page === "home" ? "active" : ""}
            onClick={() => navigate("/")}
          >
            <span>主页</span>
          </button>
          <button
            type="button"
            data-tour="nav-board"
            className={route.page === "board" || route.page === "quest" ? "active" : ""}
            onClick={() => navigate("/board")}
          >
            <span>委托板</span>
            {turnCount > 0 && <span className="nav-badge">{turnCount}</span>}
          </button>
          <button
            type="button"
            data-tour="nav-gpus"
            className={route.page === "gpus" ? "active" : ""}
            onClick={() => navigate("/gpus")}
          >
            <span>算力</span>
            {hasIdleGpuNow && <span className="nav-dot-pine" />}
          </button>
          <button
            type="button"
            data-tour="nav-agent"
            className={route.page === "agent" ? "active" : ""}
            onClick={() => navigate("/agent")}
          >
            <span>Agent</span>
          </button>
          <button
            type="button"
            className={route.page === "rules" ? "active" : ""}
            onClick={() => navigate("/rules")}
          >
            <span>护栏</span>
          </button>
        </nav>
      </header>

      {user.role === "admin" && (
        <AdminInviteModal open={inviteOpen} onClose={() => setInviteOpen(false)} />
      )}
    </>
  );
}
