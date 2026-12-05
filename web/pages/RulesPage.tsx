import { ArrowRight, Cpu } from "lucide-react";
import { BrassCornerBracket, GuildCrest } from "../components/GuildSvg";
import { navigate } from "../lib/router";

const GUARDRAILS = [
  {
    roman: "I",
    tag: "分工底线",
    title: "边界清晰，不越界调试",
    body: "委托人负责代码正确性、环境依赖与前期小样本验证；冒险者只核对前置条件、按空闲或排队时机跑简单指令并交付结果，平台绝不搬运代码或接管集群。",
  },
  {
    roman: "II",
    tag: "委托人护栏",
    title: "先冒烟、有依据、长任务可续跑",
    body: "发布前须锁定 Commit、写明实测卡时预估依据并提供 10 分钟内的冒烟参考区间；预计超过 8 小时的实验必须支持断点续跑，以适配夜间空闲与排队中断。",
  },
  {
    roman: "III",
    tag: "冒险者护栏",
    title: "报错零调试，遇错即附日志退回",
    body: "无论遇到代码异常、依赖报错、显存 OOM 还是冒烟偏离参考区间，冒险者或 Agent 都无需自行排错，直接带日志退回委托人修复后重跑冒烟即可。",
  },
  {
    roman: "IV",
    tag: "隐私与数据底线",
    title: "数据零搬运、密钥不入库、缓存优先复用",
    body: "严禁在委托书中写入 Token、私钥或本机绝对路径；公共数据集写标准 ID 优先命中同门本地缓存免下载，私有地址仅在正式接取后向接取者展开。",
  },
  {
    roman: "V",
    tag: "人机分工",
    title: "Agent 跑腿，人类拍板",
    body: "起草规格、同步算力与本地缓存、前置自查、守护运行与报错退回交给 CLI / MCP；发布、接取、修复、提交、验收与释放等承诺动作必须由本人在网页点击确认。",
  },
  {
    roman: "VI",
    tag: "闭环效率",
    title: "轻量无压释放，多轮复用环境",
    body: "熟人互助不设积分排名或违约罚则，集群被抢占或排不上队时尽早释放即可；验收看是否按规格跑完交付而非指标涨点，后续消融直接点「基于此单追加实验」复用环境。",
  },
] as const;

export function RulesPage() {
  return (
    <main className="page-shell-narrow">
      {/* Oak-Framed Brass-Bracketed Illuminated Guild Charter Tablet */}
      <div className="charter-tablet-frame">
        <BrassCornerBracket position="tl" />
        <BrassCornerBracket position="tr" />
        <BrassCornerBracket position="bl" />
        <BrassCornerBracket position="br" />

        <div className="parchment-sheet charter-tablet-inner">
          {/* Charter Emblem Header */}
          <header style={{ textAlign: "center", marginBottom: 24 }}>
            <div style={{ display: "inline-flex", marginBottom: 10 }}>
              <GuildCrest size={56} />
            </div>
            <h1
              className="font-serif"
              style={{ margin: 0, fontSize: 26, fontWeight: 700, letterSpacing: "0.06em" }}
            >
              协会六条协作护栏
            </h1>
            <div
              style={{
                width: 160,
                height: 3,
                margin: "10px auto 12px",
                borderTop: "1.5px solid var(--brass)",
                borderBottom: "1px solid var(--brass-border)",
              }}
            />
            <p
              style={{
                margin: "0 auto",
                maxWidth: 620,
                fontSize: 14,
                color: "var(--ink-secondary)",
                lineHeight: 1.65,
              }}
            >
              一句话原则：
              <strong style={{ color: "var(--ink-primary)" }}>
                委托人负责「能跑通」，冒险者负责「跑起来、交回来」；Agent 跑腿，人类拍板。
              </strong>
            </p>
          </header>

          {/* 2x3 Illuminated Guardrail Plaques */}
          <section className="rules-grid" aria-label="协会六条协作护栏">
            {GUARDRAILS.map((g) => (
              <article key={g.roman} className="rule-plaque">
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 9 }}>
                  <span className="roman-medallion">
                    <span>{g.roman}</span>
                  </span>
                  <span className="pill pill-brass">{g.tag}</span>
                </div>
                <h2
                  className="font-serif"
                  style={{ margin: "0 0 7px", fontSize: 16.5, fontWeight: 700 }}
                >
                  {g.title}
                </h2>
                <p
                  style={{
                    margin: 0,
                    fontSize: 13.5,
                    color: "var(--ink-secondary)",
                    lineHeight: 1.65,
                  }}
                >
                  {g.body}
                </p>
              </article>
            ))}
          </section>

          {/* Compact Delivery Reference */}
          <section
            style={{
              marginTop: 22,
              paddingTop: 18,
              borderTop: "1px dashed rgba(133, 93, 59, 0.36)",
            }}
          >
            <h2
              className="font-serif"
              style={{ margin: "0 0 11px", fontSize: 16, fontWeight: 700 }}
            >
              ◆ 结果交付方式（三选一）
            </h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 12,
                fontSize: 13,
                color: "var(--ink-secondary)",
              }}
            >
              <div
                style={{
                  padding: 12,
                  background: "rgba(245, 236, 216, 0.72)",
                  border: "1px solid var(--border-default)",
                  borderRadius: 3,
                }}
              >
                <strong style={{ color: "var(--ink-primary)" }}>1. GitHub PR（推荐）</strong>
                <div style={{ marginTop: 4 }}>
                  向指定分支提交指标表、配置与日志摘要，代码版本与实验结果天然绑定。
                </div>
              </div>
              <div
                style={{
                  padding: 12,
                  background: "rgba(245, 236, 216, 0.72)",
                  border: "1px solid var(--border-default)",
                  borderRadius: 3,
                }}
              >
                <strong style={{ color: "var(--ink-primary)" }}>2. 外部结果链接</strong>
                <div style={{ marginTop: 4 }}>
                  上传至实验室 NAS、对象存储或约定网盘，仅将链接与观测值摘要填回平台。
                </div>
              </div>
              <div
                style={{
                  padding: 12,
                  background: "rgba(245, 236, 216, 0.72)",
                  border: "1px solid var(--border-default)",
                  borderRadius: 3,
                }}
              >
                <strong style={{ color: "var(--ink-primary)" }}>3. 其他约定方式</strong>
                <div style={{ marginTop: 4 }}>
                  在 <code className="font-mono">deliver.target</code> 与说明中写清即可，验收看约定产物是否齐全。
                </div>
              </div>
            </div>
          </section>

          {/* Quiet Footer Navigation */}
          <footer
            style={{
              marginTop: 22,
              paddingTop: 16,
              borderTop: "1px solid var(--border-default)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 12,
            }}
          >
            <span style={{ fontSize: 13, color: "var(--ink-muted)" }}>
              护栏旨在保护同门之间的善意与时间，而非制造流程负担。
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => navigate("/agent")}
              >
                <Cpu size={13} />
                <span>配置我的 Agent</span>
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => navigate("/board")}
              >
                <span>去委托板看看</span>
                <ArrowRight size={13} />
              </button>
            </div>
          </footer>
        </div>
      </div>
    </main>
  );
}
