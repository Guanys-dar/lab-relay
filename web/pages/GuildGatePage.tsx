import { useState } from "react";
import { AlertCircle, ArrowRight, KeyRound, ShieldCheck } from "lucide-react";
import { api, formatApiError } from "../api";
import { useApp } from "../context/AppContext";
import { BrassCornerBracket, GuildCrest } from "../components/GuildSvg";
import { navigate, parseLocation } from "../lib/router";

function landAfterAuth(): void {
  const current = parseLocation();
  if (current.page !== "quest") {
    navigate("/", { replace: true });
  }
}

export function GuildGatePage() {
  const { needsBootstrap, setAuthenticatedUser, pushToast } = useApp();
  const [tab, setTab] = useState<"login" | "register">("login");

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [title, setTitle] = useState("");
  const [inviteCode, setInviteCode] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; next?: string } | null>(null);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.bootstrap({
        username: username.trim(),
        displayName: displayName.trim(),
        password,
        title: title.trim() || undefined,
      });
      setAuthenticatedUser(res.user);
      landAfterAuth();
      pushToast("success", `欢迎入厅，${res.user.displayName}`, "首位管理员初始化完成");
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.login({
        username: username.trim(),
        password,
      });
      setAuthenticatedUser(res.user);
      landAfterAuth();
      pushToast("success", `欢迎回到委托厅，${res.user.displayName}`);
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.register({
        inviteCode: inviteCode.trim(),
        username: username.trim(),
        displayName: displayName.trim(),
        password,
        title: title.trim() || undefined,
      });
      setAuthenticatedUser(res.user);
      landAfterAuth();
      pushToast("success", `欢迎加入算力搭子，${res.user.displayName}`);
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="gate-page">
      <div className="gate-architectural-frame">
        <BrassCornerBracket position="tl" size={48} />
        <BrassCornerBracket position="tr" size={48} />
        <BrassCornerBracket position="bl" size={48} />
        <BrassCornerBracket position="br" size={48} />

        <div className="gate-split">
          {/* Left Sunlit Guild Hall Atmospheric Window */}
          <div className="gate-banner-pane">
            <img
              src="/assets/guild-hall-banner.jpg"
              alt="日光洒满的算力搭子冒险家委托大厅"
              className="gate-banner-img"
            />
            <div className="gate-banner-inner-rim" />
            <div className="gate-banner-caption">
              <div
                className="font-mono"
                style={{
                  fontSize: 11,
                  letterSpacing: "0.1em",
                  color: "#F3DA94",
                  marginBottom: 4,
                }}
              >
                LAB RELAY · 实验室内部委托厅
              </div>
              <div
                className="font-serif"
                style={{
                  fontSize: 21,
                  fontWeight: 700,
                  letterSpacing: "0.04em",
                  lineHeight: 1.3,
                  textShadow: "0 1px 4px rgba(24, 12, 4, 0.72)",
                }}
              >
                把调通的实验贴榜悬赏
              </div>
              <p
                style={{
                  margin: "6px 0 0",
                  fontSize: 13,
                  color: "#F5E9CE",
                  lineHeight: 1.55,
                  textShadow: "0 1px 3px rgba(24, 12, 4, 0.6)",
                }}
              >
                有闲卡的同门即揭即跑 · 不碰数据与密钥 · 仅限受邀成员入厅
              </p>
            </div>
          </div>

          {/* Right Handmade Parchment Invitation Form */}
          <div className="parchment-sheet gate-form-pane">
            <div style={{ textAlign: "center" }}>
              <div style={{ display: "inline-flex", marginBottom: 8 }}>
                <GuildCrest size={56} />
              </div>
              <h1
                className="font-serif"
                style={{ margin: 0, fontSize: 23, fontWeight: 700, letterSpacing: "0.05em" }}
              >
                算力搭子
              </h1>
              <p style={{ margin: "5px 0 0", fontSize: 12.5, color: "var(--ink-muted)" }}>
                凭证入厅 · 实验室熟人算力互助协会
              </p>
            </div>

            {needsBootstrap ? (
              <form onSubmit={handleBootstrap} style={{ marginTop: 18 }}>
                <div className="alert-bar alert-brass" style={{ marginBottom: 14 }}>
                  <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong>初始化协会大厅</strong>
                    <div style={{ fontSize: 12, marginTop: 2 }}>
                      当前尚未创建任何成员，请先注册首位管理员账号，随后即可签发邀请码邀请同门。
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
                  <div>
                    <label className="field-label" htmlFor="bs-displayName">
                      显示姓名 / 称呼
                    </label>
                    <input
                      id="bs-displayName"
                      className="input"
                      required
                      placeholder="如：陈牧"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="bs-username">
                      登录用户名
                    </label>
                    <input
                      id="bs-username"
                      className="input font-mono"
                      required
                      autoComplete="username"
                      placeholder="英文或数字，如 chenmu"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="bs-password">
                      设置密码（至少 8 位）
                    </label>
                    <input
                      id="bs-password"
                      type="password"
                      className="input"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      placeholder="至少 8 位字符"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="bs-title">
                      身份说明（可选）
                    </label>
                    <input
                      id="bs-title"
                      className="input"
                      placeholder="如：已毕业 · 公司 A100 集群 / 博二 · 校内"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </div>
                </div>

                {error && (
                  <div className="alert-bar alert-crimson" style={{ marginTop: 12 }}>
                    <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                    <div>
                      <div>{error.message}</div>
                      {error.next && (
                        <div style={{ fontSize: 12, marginTop: 2, opacity: 0.9 }}>{error.next}</div>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  className="btn btn-primary btn-block"
                  style={{ marginTop: 16, height: 40 }}
                  disabled={submitting}
                >
                  <span>{submitting ? "正在初始化大厅…" : "创建管理员并入厅"}</span>
                  <ArrowRight size={15} />
                </button>
              </form>
            ) : (
              <>
                <div className="gate-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "login"}
                    className={`gate-tab ${tab === "login" ? "active" : ""}`}
                    onClick={() => {
                      setTab("login");
                      setError(null);
                    }}
                  >
                    成员登录
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "register"}
                    className={`gate-tab ${tab === "register" ? "active" : ""}`}
                    onClick={() => {
                      setTab("register");
                      setError(null);
                    }}
                  >
                    凭邀请码入厅
                  </button>
                </div>

                {tab === "login" ? (
                  <form onSubmit={handleLogin}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
                      <div>
                        <label className="field-label" htmlFor="login-username">
                          用户名
                        </label>
                        <input
                          id="login-username"
                          className="input font-mono"
                          required
                          autoComplete="username"
                          placeholder="请输入用户名"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label" htmlFor="login-password">
                          密码
                        </label>
                        <input
                          id="login-password"
                          type="password"
                          className="input"
                          required
                          autoComplete="current-password"
                          placeholder="请输入密码"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </div>
                    </div>

                    {error && (
                      <div className="alert-bar alert-crimson" style={{ marginTop: 13 }}>
                        <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                        <div>
                          <div>{error.message}</div>
                          {error.next && (
                            <div style={{ fontSize: 12, marginTop: 2, opacity: 0.9 }}>
                              {error.next}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <button
                      type="submit"
                      className="btn btn-primary btn-block"
                      style={{ marginTop: 18, height: 40 }}
                      disabled={submitting}
                    >
                      <span>{submitting ? "正在核验凭证…" : "验明凭证，步入大厅"}</span>
                      <ArrowRight size={15} />
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleRegister}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div>
                        <label className="field-label" htmlFor="reg-invite">
                          邀请码
                        </label>
                        <input
                          id="reg-invite"
                          className="input font-mono"
                          required
                          placeholder="如：LR-INV-XXXX"
                          style={{ letterSpacing: "0.05em" }}
                          value={inviteCode}
                          onChange={(e) => setInviteCode(e.target.value)}
                        />
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                        <div>
                          <label className="field-label" htmlFor="reg-displayName">
                            称呼 / 姓名
                          </label>
                          <input
                            id="reg-displayName"
                            className="input"
                            required
                            placeholder="如：周一舟"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="field-label" htmlFor="reg-username">
                            登录用户名
                          </label>
                          <input
                            id="reg-username"
                            className="input font-mono"
                            required
                            autoComplete="username"
                            placeholder="如：zhouyz"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                          />
                        </div>
                      </div>
                      <div>
                        <label className="field-label" htmlFor="reg-title">
                          简短身份（可选）
                        </label>
                        <input
                          id="reg-title"
                          className="input"
                          placeholder="如：博一 · 校内 / 已毕业 · 公司集群"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label" htmlFor="reg-password">
                          设置密码（至少 8 位）
                        </label>
                        <input
                          id="reg-password"
                          type="password"
                          className="input"
                          required
                          minLength={8}
                          autoComplete="new-password"
                          placeholder="至少 8 位字符"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </div>
                    </div>

                    {error && (
                      <div className="alert-bar alert-crimson" style={{ marginTop: 12 }}>
                        <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                        <div>
                          <div>{error.message}</div>
                          {error.next && (
                            <div style={{ fontSize: 12, marginTop: 2, opacity: 0.9 }}>
                              {error.next}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <button
                      type="submit"
                      className="btn btn-primary btn-block"
                      style={{ marginTop: 16, height: 40 }}
                      disabled={submitting}
                    >
                      <KeyRound size={15} />
                      <span>{submitting ? "正在验证邀请码…" : "验证凭证并入厅"}</span>
                    </button>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
