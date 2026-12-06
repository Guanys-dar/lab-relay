import {
  canViewQuest,
  getQuestGpuHours,
  type GpuProfile,
  type Quest,
  type TestWebhookResponse,
  type WebhookEventType,
  type WebhookProvider,
} from "../shared";
import { bytesToHex } from "./auth";
import {
  listEnabledWebhooksWithOwnerRole,
  recordWebhookDelivery,
  type WebhookRecord,
} from "./db";
import type { D1Database, WorkerEnv, WorkerExecutionContext } from "./env";

const WEBHOOK_TIMEOUT_MS = 5000;
const DEFAULT_RETRY_DELAYS_MS = [500, 1500];

interface WebhookNotificationContent {
  event: WebhookEventType | "webhook_test";
  title: string;
  headerColor: "blue" | "orange" | "green" | "wathet" | "indigo";
  summary: string;
  fields: Array<{ label: string; value: string }>;
  url: string;
  data: Record<string, unknown>;
}

function isIpv4Literal(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (ip === "::1" || ip === "::" || ip === "0:0:0:0:0:0:0:1" || ip === "0:0:0:0:0:0:0:0") {
    return true;
  }
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (isIpv4Literal(mapped)) return isPrivateIpv4(mapped);
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true;
  }
  const firstGroup = ip.split(":")[0];
  if (firstGroup) {
    const val = parseInt(firstGroup, 16);
    if (!Number.isNaN(val)) {
      if ((val & 0xfe00) === 0xfc00) return true; // fc00::/7
      if ((val & 0xffc0) === 0xfe80) return true; // fe80::/10
    }
  }
  return false;
}

export function isBlockedWebhookHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0"
  ) {
    return true;
  }
  if (isIpv4Literal(host)) return isPrivateIpv4(host);
  if (host.includes(":")) return isPrivateIpv6(host);
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  return false;
}

export function validateWebhookUrl(
  rawUrl: unknown,
  allowPrivate: boolean = false,
): { ok: true; url: string } | { ok: false; message: string } {
  const urlStr = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!urlStr) return { ok: false, message: "Webhook URL 不能为空" };
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { ok: false, message: "Webhook URL 格式不合法" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, message: "Webhook URL 仅支持 http:// 或 https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: "Webhook URL 不能包含明文账号密码" };
  }
  if (!allowPrivate && isBlockedWebhookHost(parsed.hostname)) {
    return {
      ok: false,
      message:
        "出于 SSRF 安全防护，默认禁止指向本机或内网地址的 Webhook（测试环境可设置 RELAY_ALLOW_PRIVATE_WEBHOOKS=1）",
    };
  }
  return { ok: true, url: urlStr };
}

async function hmacSha256Bytes(keyStr: string, dataStr: string): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(keyStr),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(dataStr),
  );
  return new Uint8Array(sig);
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function buildBodyAndHeaders(
  provider: WebhookProvider,
  content: WebhookNotificationContent,
  secret: string | null,
): Promise<{ body: string; headers: Record<string, string> }> {
  let rawObj: Record<string, unknown>;
  if (provider === "feishu") {
    const fieldLines = content.fields.map((f) => `**${f.label}**：${f.value}`).join("\n");
    rawObj = {
      msg_type: "interactive",
      card: {
        config: { wide_screen_mode: true },
        header: {
          template: content.headerColor,
          title: { tag: "plain_text", content: content.title },
        },
        elements: [
          { tag: "markdown", content: `${content.summary}\n\n${fieldLines}` },
          {
            tag: "action",
            actions: [
              {
                tag: "button",
                type: "primary",
                text: { tag: "plain_text", content: "打开算力搭子查看" },
                url: content.url,
              },
            ],
          },
        ],
      },
    };
    if (secret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signBytes = await hmacSha256Bytes(`${timestamp}\n${secret}`, "");
      rawObj.timestamp = timestamp;
      rawObj.sign = bytesToBase64(signBytes);
    }
  } else {
    rawObj = {
      event: content.event,
      timestamp: new Date().toISOString(),
      title: content.title,
      summary: content.summary,
      url: content.url,
      data: content.data,
    };
  }

  const body = JSON.stringify(rawObj);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": "Lab-Relay/2.1",
    "X-Lab-Relay-Event": content.event,
  };
  if (provider === "generic" && secret) {
    const sigHex = bytesToHex(await hmacSha256Bytes(secret, body));
    headers["X-Lab-Relay-Signature"] = `sha256=${sigHex}`;
  }
  return { body, headers };
}

function parseRetryDelays(env: WorkerEnv): number[] {
  if (!env.RELAY_WEBHOOK_RETRY_MS) return DEFAULT_RETRY_DELAYS_MS;
  const parsed = env.RELAY_WEBHOOK_RETRY_MS.split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return parsed.length > 0 ? parsed : DEFAULT_RETRY_DELAYS_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function deliverWebhookWithRetry(
  db: D1Database,
  env: WorkerEnv,
  record: WebhookRecord,
  content: WebhookNotificationContent,
): Promise<TestWebhookResponse> {
  const allowPrivate = env.RELAY_ALLOW_PRIVATE_WEBHOOKS === "1";
  const urlCheck = validateWebhookUrl(record.config.url, allowPrivate);
  if (!urlCheck.ok) {
    await recordWebhookDelivery(db, record.config.id, null, urlCheck.message).catch(() => {});
    return { ok: false, statusCode: null, error: urlCheck.message };
  }

  const delays = parseRetryDelays(env);
  const maxAttempts = delays.length + 1;
  let lastResult: TestWebhookResponse = { ok: false, statusCode: null, error: "未执行发送" };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await sleep(delays[attempt - 1]);
    const { body, headers } = await buildBodyAndHeaders(
      record.config.provider,
      content,
      record.secret,
    );
    try {
      const res = await fetch(urlCheck.url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      if (res.ok) {
        await res.body?.cancel().catch(() => {});
        lastResult = { ok: true, statusCode: res.status };
        break;
      }
      const preview = (await res.text().catch(() => "")).slice(0, 200);
      const errMsg = preview ? `HTTP ${res.status}: ${preview}` : `HTTP ${res.status}`;
      lastResult = { ok: false, statusCode: res.status, error: errMsg };
      if (res.status < 500) break;
    } catch (err) {
      lastResult = {
        ok: false,
        statusCode: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  await recordWebhookDelivery(
    db,
    record.config.id,
    lastResult.statusCode,
    lastResult.error ?? null,
    new Date().toISOString(),
  ).catch(() => {});

  return lastResult;
}

function buildQuestNotification(
  event: "quest_published" | "quest_returned" | "quest_submitted",
  quest: Quest,
  baseUrl: string,
): WebhookNotificationContent {
  const url = `${baseUrl.replace(/\/+$/, "")}/#/q/${encodeURIComponent(quest.id)}`;
  const gpuHours = getQuestGpuHours(quest.spec.gpu);
  const publicDatasets = quest.spec.inputs
    .filter((d) => d.kind === "public_dataset")
    .map((d) => d.id);

  if (event === "quest_published") {
    return {
      event,
      title: `新委托发布 · ${quest.id}`,
      headerColor: "blue",
      summary: `${quest.ownerName ?? quest.ownerId} 发布了新实验委托「${quest.spec.title}」`,
      fields: [
        {
          label: "算力需求",
          value: `${quest.spec.gpu.count}×${quest.spec.gpu.type}（约 ${gpuHours} 卡时）`,
        },
        { label: "公共数据集", value: publicDatasets.length > 0 ? publicDatasets.join("、") : "无" },
        { label: "截止日期", value: quest.spec.deadline },
      ],
      url,
      data: { questId: quest.id, title: quest.spec.title, ownerId: quest.ownerId, gpuHours, publicDatasets },
    };
  }
  if (event === "quest_returned") {
    const ret = quest.returnInfo;
    return {
      event,
      title: `委托已退回 · ${quest.id}`,
      headerColor: "orange",
      summary: `${quest.assigneeName ?? quest.assigneeId ?? "冒险者"} 退回了委托「${quest.spec.title}」`,
      fields: [
        { label: "问题类型", value: ret?.category ?? "other" },
        { label: "退回说明", value: ret?.reason ?? "请登录网页查看详情" },
      ],
      url,
      data: { questId: quest.id, title: quest.spec.title, category: ret?.category ?? "other", reason: ret?.reason ?? "" },
    };
  }
  const sub = quest.submission;
  return {
    event,
    title: `实验结果待验收 · ${quest.id}`,
    headerColor: "green",
    summary: `${quest.assigneeName ?? quest.assigneeId ?? "冒险者"} 提交了委托「${quest.spec.title}」的交付结果`,
    fields: [
      { label: "交付方式", value: sub?.deliverKind ?? quest.spec.deliver.kind },
      { label: "交付摘要", value: sub?.summary ?? "请登录网页查看结果与自检单" },
    ],
    url,
    data: { questId: quest.id, title: quest.spec.title, artifactUrl: sub?.artifactUrl ?? "", summary: sub?.summary ?? "" },
  };
}

export function scheduleQuestWebhooks(
  db: D1Database,
  env: WorkerEnv,
  execCtx: WorkerExecutionContext,
  event: "quest_published" | "quest_returned" | "quest_submitted",
  quest: Quest,
  baseUrl: string,
): void {
  execCtx.waitUntil(
    (async () => {
      const candidates = (await listEnabledWebhooksWithOwnerRole(db)).filter(
        (w) =>
          w.config.events.includes(event) &&
          canViewQuest(quest, { userId: w.config.userId, role: w.ownerRole }),
      );
      if (candidates.length === 0) return;
      const content = buildQuestNotification(event, quest, baseUrl);
      await Promise.allSettled(
        candidates.map((record) => deliverWebhookWithRetry(db, env, record, content)),
      );
    })(),
  );
}

export function scheduleGpuIdleWebhooks(
  db: D1Database,
  env: WorkerEnv,
  execCtx: WorkerExecutionContext,
  gpu: GpuProfile,
  baseUrl: string,
): void {
  if (!gpu.visible || gpu.status !== "idle_now") return;
  execCtx.waitUntil(
    (async () => {
      const candidates = (await listEnabledWebhooksWithOwnerRole(db)).filter((w) =>
        w.config.events.includes("gpu_idle"),
      );
      if (candidates.length === 0) return;
      const content: WebhookNotificationContent = {
        event: "gpu_idle",
        title: `空闲算力上线 · ${gpu.gpuCount}×${gpu.gpuModel}`,
        headerColor: "wathet",
        summary: `${gpu.ownerName ?? gpu.userId} 将算力状态切换为「此刻空闲」`,
        fields: [
          {
            label: "规格",
            value: `${gpu.gpuCount}×${gpu.gpuModel}（${gpu.vramGb} GB VRAM · 剩余磁盘 ${gpu.freeDiskGb} GB）`,
          },
          {
            label: "本地已缓存数据集",
            value: gpu.cachedDatasets.length > 0 ? gpu.cachedDatasets.join("、") : "暂无登记",
          },
        ],
        url: `${baseUrl.replace(/\/+$/, "")}/#/gpus`,
        data: { gpuId: gpu.id, userId: gpu.userId, gpuModel: gpu.gpuModel, gpuCount: gpu.gpuCount, status: gpu.status },
      };
      await Promise.allSettled(
        candidates.map((record) => deliverWebhookWithRetry(db, env, record, content)),
      );
    })(),
  );
}

export async function sendTestWebhook(
  db: D1Database,
  env: WorkerEnv,
  record: WebhookRecord,
  baseUrl: string,
): Promise<TestWebhookResponse> {
  return deliverWebhookWithRetry(db, env, record, {
    event: "webhook_test",
    title: "算力搭子 · Webhook 测试通知",
    headerColor: "indigo",
    summary: `这是一条来自 Lab Relay v2.1（${record.config.name}）的连通性测试消息。`,
    fields: [
      { label: "渠道类型", value: record.config.provider === "feishu" ? "飞书机器人" : "通用 Webhook" },
      { label: "订阅事件", value: record.config.events.join("、") || "无" },
    ],
    url: `${baseUrl.replace(/\/+$/, "")}/#/agent`,
    data: { webhookId: record.config.id, name: record.config.name, test: true },
  });
}
