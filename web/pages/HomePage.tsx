import { useMemo } from "react";
import {
  ArrowRight,
  Compass,
  Cpu,
  Feather,
  KeyRound,
  ScrollText,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { BrassCornerBracket, GuildCrest } from "../components/GuildSvg";
import { navigate } from "../lib/router";

const PAGE_MAP_ITEMS = [
  {
    route: "/board",
    name: "委托板",
    icon: ScrollText,
    desc: "看全部悬赏、筛「我机器能接的」，点进卷轴接取或验收。",
  },
  {
    route: "/gpus",
    name: "空闲算力",
    icon: Cpu,
    desc: "一键切「此刻空闲 / 夜间常空 / 需排队」，登记本地缓存数据集。",
  },
  {
    route: "/agent",
    name: "接入 Agent",
    icon: Sparkles,
    desc: "领个人令牌，15 秒直连远程 5 工具 MCP，配置飞书通知。",
  },
  {
    route: "/new",
    name: "张贴委托",
    icon: Feather,
    desc: "核对 Agent 推来的草稿，或粘贴 relay.yaml 核验挂榜。",
  },
  {
    route: "/rules",
    name: "六条护栏",
    icon: ShieldCheck,
    desc: "60 秒看懂协作底线：不替人排错、不碰数据密钥、无压释放。",
  },
] as const;

export function HomePage({ onStartTour }: { onStartTour: () => void }) {
  const { user, quests, gpus, actionRequiredQuests } = useApp();

  const stats = useMemo(() => {
    let open = 0;
    let claimed = 0;
    let reviewing = 0;
    for (const q of quests) {
      if (q.state === "open") open += 1;
      else if (q.state === "claimed") claimed += 1;
      else if (q.state === "reviewing") reviewing += 1;
    }
    const idleMachines = gpus.filter(
      (g) => g.visible && (g.status === "idle_now" || g.status === "idle_nights"),
    ).length;
    return { open, claimed, reviewing, idleMachines };
  }, [quests, gpus]);

  if (!user) return null;

  return (
    <main className="page-shell">
      <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
        {/* Section 1: Sunlit Guild Hall Hero Strip */}
        <section className="home-hero-frame" aria-label="协会欢迎横幅">
          <BrassCornerBracket position="tl" size={46} />
          <BrassCornerBracket position="tr" size={46} />
          <BrassCornerBracket position="bl" size={46} />
          <BrassCornerBracket position="br" size={46} />

          <div className="home-hero-surface">
            <div className="home-hero-content">
              <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                <GuildCrest size={54} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <h1 className="home-hero-title">算力搭子 · 冒险家委托厅</h1>
                  <p className="home-hero-sub">
                    师弟发调通的实验，师兄用闲卡跑完交回；Agent 跑腿，人只点拍板。
                  </p>
                </div>
              </div>

              {/* Live Status Strip */}
              <div className="home-stat-strip">
                <button
                  type="button"
                  className="home-stat-chip"
                  onClick={() => navigate("/board")}
                >
                  <span>待接</span>
                  <strong className="font-mono">{stats.open}</strong>
                </button>
                <button
                  type="button"
                  className="home-stat-chip"
                  onClick={() => navigate("/board")}
                >
                  <span>进行</span>
                  <strong className="font-mono">{stats.claimed}</strong>
                </button>
                <button
                  type="button"
                  className="home-stat-chip"
                  onClick={() => navigate("/board")}
                >
                  <span>待验</span>
                  <strong className="font-mono">{stats.reviewing}</strong>
                </button>
                <button
                  type="button"
                  className="home-stat-chip"
                  onClick={() => navigate("/gpus")}
                >
                  <span>空闲机器</span>
                  <strong className="font-mono" style={{ color: "var(--pine)" }}>
                    {stats.idleMachines}
                  </strong>
                </button>

                {actionRequiredQuests.length > 0 && (
                  <button
                    type="button"
                    className="home-stat-chip urgent"
                    onClick={() => navigate("/board")}
                  >
                    <span>轮到你处理 {actionRequiredQuests.length}</span>
                    <ArrowRight size={12} />
                  </button>
                )}
              </div>

              {/* Primary & Tour CTAs */}
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 40, padding: "0 18px" }}
                  onClick={() => navigate("/board")}
                >
                  <span>进入委托板</span>
                  <ArrowRight size={15} />
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ height: 40, padding: "0 16px" }}
                  onClick={onStartTour}
                >
                  <Compass size={15} color="var(--brass-dark)" />
                  <span>带我认一遍页面</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Dual-Role 3-Step Ultra-Concise Quickstart */}
        <section className="home-roles-grid" aria-label="双身份三步上手">
          {/* Publisher Card */}
          <article className="parchment-sheet home-role-card role-publisher">
            <div className="home-role-head">
              <h2 className="font-serif" style={{ margin: 0, fontSize: 17.5, fontWeight: 700 }}>
                我是委托人
              </h2>
              <span className="pill pill-crimson">师弟 · 发实验</span>
            </div>

            <ol className="home-steps-list">
              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>I</span>
                </span>
                <div className="home-step-body">
                  <strong>连一次 Agent</strong>：点顶部「接入 Agent」领令牌，15 秒直连远程 MCP
                </div>
                <button
                  type="button"
                  className="home-step-link"
                  onClick={() => navigate("/agent")}
                >
                  <span>去接入 Agent</span>
                  <ArrowRight size={11} />
                </button>
              </li>

              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>II</span>
                </span>
                <div className="home-step-body">
                  <strong>让 Agent 推草稿</strong>：在实验目录跑完冒烟并调用{" "}
                  <code className="font-mono">relay_draft</code>（或粘贴{" "}
                  <code className="font-mono">relay.yaml</code>）
                </div>
                <button
                  type="button"
                  className="home-step-link"
                  onClick={() => navigate("/new")}
                >
                  <span>去发布页</span>
                  <ArrowRight size={11} />
                </button>
              </li>

              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>III</span>
                </span>
                <div className="home-step-body">
                  <strong>网页拍板与验收</strong>：点「发布委托」；若退回则修完点「已修复」，跑完点「验收」
                </div>
                <button
                  type="button"
                  className="home-step-link"
                  onClick={() => navigate("/board")}
                >
                  <span>看委托板</span>
                  <ArrowRight size={11} />
                </button>
              </li>
            </ol>
          </article>

          {/* Receiver Card */}
          <article className="parchment-sheet home-role-card role-receiver">
            <div className="home-role-head">
              <h2 className="font-serif" style={{ margin: 0, fontSize: 17.5, fontWeight: 700 }}>
                我是冒险者
              </h2>
              <span className="pill pill-pine">师兄 · 帮跑卡</span>
            </div>

            <ol className="home-steps-list">
              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>I</span>
                </span>
                <div className="home-step-body">
                  <strong>报一下空卡</strong>：点顶部「空闲算力」切状态，登记本地已有的公共数据集（免重复下载）
                </div>
                <button
                  type="button"
                  className="home-step-link"
                  onClick={() => navigate("/gpus")}
                >
                  <span>去报空卡</span>
                  <ArrowRight size={11} />
                </button>
              </li>

              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>II</span>
                </span>
                <div className="home-step-body">
                  <strong>挑单并接取</strong>：在委托板开「只看我机器能接的」，点进卷轴核对条件后点「确认接取」
                </div>
                <button
                  type="button"
                  className="home-step-link"
                  onClick={() => navigate("/board")}
                >
                  <span>去挑委托</span>
                  <ArrowRight size={11} />
                </button>
              </li>

              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>III</span>
                </span>
                <div className="home-step-body">
                  <strong>跑完交回（不排错）</strong>：让 Agent 先冒烟再运行；报错一键退回，跑通点「提交结果」
                </div>
                <button
                  type="button"
                  className="home-step-link"
                  onClick={() => navigate("/rules")}
                >
                  <span>看六条护栏</span>
                  <ArrowRight size={11} />
                </button>
              </li>
            </ol>
          </article>
        </section>

        {/* Section 3: Click-Through Page Map */}
        <section aria-label="全站页面点击地图">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 12,
              flexWrap: "wrap",
            }}
          >
            <h2 className="font-serif" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              ◆ 全站页面点击地图
            </h2>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ color: "var(--brass-dark)" }}
              onClick={onStartTour}
            >
              <Compass size={13} />
              <span>逐步高亮顶部入口 →</span>
            </button>
          </div>

          <div className="home-map-grid">
            {PAGE_MAP_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.route}
                  type="button"
                  className="parchment-sheet home-map-tile"
                  onClick={() => navigate(item.route)}
                >
                  <div className="home-map-tile-head">
                    <span className="home-map-icon">
                      <Icon size={15} color="var(--brass-dark)" />
                    </span>
                    <strong className="font-serif" style={{ fontSize: 15 }}>
                      {item.name}
                    </strong>
                    <ArrowRight size={13} color="var(--crimson)" style={{ marginLeft: "auto" }} />
                  </div>
                  <div className="home-map-desc">{item.desc}</div>
                </button>
              );
            })}
          </div>

          <div className="home-tip-strip">
            <KeyRound size={13} color="var(--brass-dark)" style={{ flexShrink: 0 }} />
            <span>
              右上角头像菜单 → 管理员可发「邀请码」拉新同门，成员可随时切换账号或重看页面导览。
            </span>
          </div>
        </section>
      </div>
    </main>
  );
}
