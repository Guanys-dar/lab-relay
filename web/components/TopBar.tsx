import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Compass,
  LogOut,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useApp } from "../context/AppContext";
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
    actionRequiredQuests,
    hasIdleGpuNow,
    hasActiveToken,
    sseStatus,
    logout,
  } = useApp();

  const [menuOpen, setMenuOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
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
  const syncHealthy = sseStatus === "live" || sseStatus === "polling";
  const syncTooltip =
    sseStatus === "live"
      ? "实时事件流已连接，状态变动自动刷新"
      : sseStatus === "polling"
        ? "自动轮询同步正常（页面可见时每 10 秒刷新）"
        : "正在连接同步服务";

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

            {/* Streamlined 3 Main Navigation Tabs */}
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
                {hasIdleGpuNow && <span className="nav-dot-pine" title="当前有成员机器此刻空闲" />}
              </button>
            </nav>
          </div>

          <div className="topbar-right">
            <span className="live-indicator live-indicator-desktop" title={syncTooltip}>
              <span className={`live-dot ${syncHealthy ? "live" : "reconnecting"}`} />
              <span>{syncHealthy ? "已同步" : "重连中"}</span>
            </span>

            <button
              type="button"
              data-tour="nav-agent"
              className={`btn btn-sm ${route.page === "agent" ? "btn-primary" : "btn-brass-outline"}`}
              onClick={() => navigate("/agent")}
              aria-label="接入 Agent"
            >
              <Sparkles size={13} />
              <span>接入 Agent</span>
              {hasActiveToken && route.page !== "agent" && (
                <span
                  className="nav-dot-pine"
                  style={{ width: 6, height: 6 }}
                  title="已生成活跃个人令牌"
                />
              )}
            </button>

            <div className="user-menu-wrap" ref={menuRef}>
              <button
                type="button"
                data-tour="user-menu"
                className="user-menu-trigger"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                aria-label={`成员菜单：${user.displayName}`}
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
                        color: syncHealthy ? "var(--pine)" : "var(--ochre)",
                      }}
                    >
                      <span className={`live-dot ${syncHealthy ? "live" : "reconnecting"}`} />
                      <span>
                        {sseStatus === "live"
                          ? "实时事件流正常"
                          : sseStatus === "polling"
                            ? "自动同步正常"
                            : "连接重试中"}
                      </span>
                    </div>
                  </div>

                  {user.role === "admin" && (
                    <button
                      type="button"
                      className="user-dropdown-item"
                      onClick={() => {
                        setMenuOpen(false);
                        setAdminOpen(true);
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                        <SlidersHorizontal size={14} color="var(--brass-dark)" />
                        <span>管理员：邀请码与飞书通知</span>
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="user-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate("/rules");
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <ShieldCheck size={14} color="var(--brass-dark)" />
                      <span>六条护栏</span>
                    </span>
                  </button>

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

        {/* Mobile 2nd row navigation (3 crisp tabs) */}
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
            <span>空闲算力</span>
            {hasIdleGpuNow && <span className="nav-dot-pine" />}
          </button>
        </nav>
      </header>

      {user.role === "admin" && (
        <AdminInviteModal open={adminOpen} onClose={() => setAdminOpen(false)} />
      )}
    </>
  );
}
