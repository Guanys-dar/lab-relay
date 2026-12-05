import { useMemo } from "react";
import {
  ArrowRight,
  Compass,
  Cpu,
  KeyRound,
  ScrollText,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { BrassCornerBracket, GuildCrest } from "../components/GuildSvg";
import { navigate } from "../lib/router";

const PAGE_MAP_TILES = [
  {
    route: "/board",
    title: "委托板",
    desc: "看全部悬赏与顶部草稿，筛「我机器能接的」，点进卷轴一键发布、接取或验收。",
    icon: ScrollText,
  },
  {
    route: "/gpus",
    title: "空闲算力",
    desc: "查看成员显卡与本地缓存数据集；在自己的机器卡上一键切换忙闲与公开状态。",
    icon: Cpu,
  },
  {
    route: "/agent",
    title: "接入 Agent",
    desc: "领个人令牌，复制 2 行命令 15 秒直连远程 MCP，让 Agent 跑腿写草稿与报进度。",
    icon: Sparkles,
  },
  {
    route: "/rules",
    title: "六条护栏",
    desc: "60 秒看懂协作底线：不替人排错、不碰数据密钥、无压释放。",
    icon: ShieldCheck,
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
      <div className="home-stack">
        {/* Section 1: Compact Sunlit Guild Hall Hero Strip */}
        <section className="home-hero-frame" aria-label="协会欢迎横幅">
          <BrassCornerBracket position="tl" />
          <BrassCornerBracket position="tr" />
          <BrassCornerBracket position="bl" />
          <BrassCornerBracket position="br" />

          <div className="home-hero-surface">
            <div className="home-hero-content">
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <GuildCrest size={52} />
                <div>
                  <h1 className="home-hero-title">算力搭子 · 冒险家委托厅</h1>
                  <p className="home-hero-sub">
                    把调通的实验贴上板，有空闲算力的成员接走跑完交回；Agent 跑腿，人只点拍板。
                  </p>
                </div>
              </div>

              {/* Live Compact Hall Status Chips */}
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
              <span className="pill pill-crimson">发实验</span>
            </div>

            <ol className="home-steps-list">
              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>I</span>
                </span>
                <div className="home-step-body">
                  <strong>连一次 Agent</strong>：点右上「接入 Agent」领令牌，15 秒直连远程 MCP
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
                  <strong>让 Agent 推草稿</strong>：跑完冒烟后调用{" "}
                  <code className="font-mono">relay_draft</code>，草稿自动挂在委托板顶部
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

              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>III</span>
                </span>
                <div className="home-step-body">
                  <strong>网页拍板与验收</strong>：点进草稿核验发布；报错退回修完点「已修复」，跑完点「验收」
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

          {/* Adventurer Card */}
          <article className="parchment-sheet home-role-card role-receiver">
            <div className="home-role-head">
              <h2 className="font-serif" style={{ margin: 0, fontSize: 17.5, fontWeight: 700 }}>
                我是冒险者
              </h2>
              <span className="pill pill-pine">帮跑卡</span>
            </div>

            <ol className="home-steps-list">
              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>I</span>
                </span>
                <div className="home-step-body">
                  <strong>同步空闲显卡</strong>：让 Agent 调{" "}
                  <code className="font-mono">relay_gpu</code> 上报配置与数据集，网页一键切忙闲
                </div>
                <button
                  type="button"
                  className="home-step-link"
                  onClick={() => navigate("/gpus")}
                >
                  <span>看空闲算力</span>
                  <ArrowRight size={11} />
                </button>
              </li>

              <li className="home-step-row">
                <span className="roman-medallion">
                  <span>II</span>
                </span>
                <div className="home-step-body">
                  <strong>挑单并接取</strong>：在委托板开「只看我机器能接的」，进卷轴核对条件后点「确认接取」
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
                  <strong>跑完交回（不排错）</strong>：让 Agent 冒烟运行并上传交付草稿，你确认提交；遇错直接退回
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

        {/* Section 3: 4-Tile Click-Through Page Map */}
        <section aria-label="全站页面点击地图">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 10,
              flexWrap: "wrap",
            }}
          >
            <h2 className="font-serif" style={{ margin: 0, fontSize: 16.5, fontWeight: 700 }}>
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
            {PAGE_MAP_TILES.map((tile) => {
              const Icon = tile.icon;
              return (
                <button
                  key={tile.route}
                  type="button"
                  className="parchment-sheet home-map-tile"
                  onClick={() => navigate(tile.route)}
                >
                  <div className="home-map-tile-head">
                    <span className="home-map-icon">
                      <Icon size={15} color="var(--brass-dark)" />
                    </span>
                    <strong
                      className="font-serif"
                      style={{ fontSize: 15, color: "var(--ink-primary)", flex: 1 }}
                    >
                      {tile.title}
                    </strong>
                    <ArrowRight size={13} color="var(--crimson)" />
                  </div>
                  <div className="home-map-desc">{tile.desc}</div>
                </button>
              );
            })}
          </div>

          <div className="home-tip-strip">
            <KeyRound size={13} color="var(--brass-dark)" style={{ flexShrink: 0 }} />
            <span>
              右上角头像菜单 → 管理员可统一配置「邀请码与飞书群通知」，成员可随时查看「六条护栏」或重看页面导览。
            </span>
          </div>
        </section>
      </div>
    </main>
  );
}
