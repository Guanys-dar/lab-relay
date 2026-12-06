import crypto from "node:crypto";
import net from "node:net";
import type { DatabaseSync } from "node:sqlite";
import {
  canViewQuest,
  getQuestGpuHours,
  type GpuProfile,
  type Quest,
  type TestWebhookResponse,
  type WebhookEventType,
  type WebhookProvider,
} from "../shared";
import {
  listEnabledWebhooksWithOwnerRole,
  recordWebhookDelivery,
  type WebhookRecord,
} from "./db";

const WEBHOOK_TIMEOUT_MS = 5000;
const DEFAULT_RETRY_DELAYS_MS = [500, 1500];

export interface WebhookDispatchOptions {
  allowPrivate?: boolean;
  retryDelaysMs?: number[];
}

interface WebhookNotificationContent {
  event: WebhookEventType | "webhook_test";
  title: string;
  headerColor: "blue" | "orange" | "green" | "wathet" | "indigo";
  summary: string;
  fields: Array<{ label: string; value: string }>;
  url: string;
  data: Record<string, unknown>;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (ip === "::1" || ip === "::" || ip === "0:0:0:0:0:0:0:1" || ip === "0:0:0:0:0:0:0:0") {
    return true;
  }
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
    // Hex-encoded IPv4-mapped form like ::ffff:7f00:1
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
  if (net.isIPv4(host)) return isPrivateIpv4(host);
  if (net.isIPv6(host)) return isPrivateIpv6(host);
  // Reject numeric shorthand IPs (e.g. http://2130706433 or 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  return false;
}

export function validateWebhookUrl(
  rawUrl: unknown,
  allowPrivate: boolean = process.env.RELAY_ALLOW_PRIVATE_WEBHOOKS === "1",
): { ok: true; url: string } | { ok: false; message: string } {
  const urlStr = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!urlStr) {
    return { ok: false, message: "Webhook URL 不能为空" };
  }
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
      message: "出于 SSRF 安全防护，默认禁止指向本机或内网地址的 Webhook（测试环境可设置 RELAY_ALLOW_PRIVATE_WEBHOOKS=1）",
    };
  }
  return { ok: true, url: urlStr };
}

function buildFeishuPayload(
  content: WebhookNotificationContent,
  secret: string | null,
): Record<string, unknown> {
  const fieldLines = content.fields.map((f) => `**${f.label}**：${f.value}`).join("\n");
  const payload: Record<string, unknown> = {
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
    const sign = crypto.createHmac("sha256", `${timestamp}\n${secret}`).update("").digest("base64");
    payload.timestamp = timestamp;
    payload.sign = sign;
  }
  return payload;
}

function buildBodyAndHeaders(
  provider: WebhookProvider,
  content: WebhookNotificationContent,
  secret: string | null,
): { body: string; headers: Record<string, string> } {
  const rawObj =
    provider === "feishu"
      ? buildFeishuPayload(content, secret)
      : {
          event: content.event,
          timestamp: new Date().toISOString(),
          title: content.title,
          summary: content.summary,
          url: content.url,
          data: content.data,
        };
  const body = JSON.stringify(rawObj);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": "Lab-Relay/2.1",
    "X-Lab-Relay-Event": content.event,
  };
  if (provider === "generic" && secret) {
    const sig = crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
    headers["X-Lab-Relay-Signature"] = `sha256=${sig}`;
  }
  return { body, headers };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

async function deliverWebhookWithRetry(
  db: DatabaseSync,
  record: WebhookRecord,
  content: WebhookNotificationContent,
  opts: WebhookDispatchOptions = {},
): Promise<TestWebhookResponse> {
  const allowPrivate = opts.allowPrivate ?? process.env.RELAY_ALLOW_PRIVATE_WEBHOOKS === "1";
  const urlCheck = validateWebhookUrl(record.config.url, allowPrivate);
  if (!urlCheck.ok) {
    try {
      recordWebhookDelivery(db, record.config.id, null, urlCheck.message);
    } catch {
      // ignore if DB closed
    }
    return { ok: false, statusCode: null, error: urlCheck.message };
  }

  const delays = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const maxAttempts = delays.length + 1;
  let lastResult: TestWebhookResponse = { ok: false, statusCode: null, error: "未执行发送" };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await sleep(delays[attempt - 1]);
    }
    const { body, headers } = buildBodyAndHeaders(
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
        lastResult = { ok: true, statusCode: res.status };
        break;
      }

      let preview = "";
      try {
        preview = (await res.text()).slice(0, 200);
      } catch {
        // ignore read error
      }
      const errMsg = preview ? `HTTP ${res.status}: ${preview}` : `HTTP ${res.status}`;
      lastResult = { ok: false, statusCode: res.status, error: errMsg };
      // Only retry on 5xx server errors; 4xx errors are terminal
      if (res.status < 500) break;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      lastResult = { ok: false, statusCode: null, error: message };
    }
  }

  try {
    recordWebhookDelivery(
      db,
      record.config.id,
      lastResult.statusCode,
      lastResult.error ?? null,
      new Date().toISOString(),
    );
  } catch {
    // ignore if DB closed during shutdown
  }

  return lastResult;
}

function questUrl(baseUrl: string, questId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/#/q/${encodeURIComponent(questId)}`;
}

function buildQuestNotification(
  event: "quest_published" | "quest_returned" | "quest_submitted",
  quest: Quest,
  baseUrl: string,
): WebhookNotificationContent {
  const url = questUrl(baseUrl, quest.id);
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
          value: `${quest.spec.gpu.count}×${quest.spec.gpu.type}（约 ${gpuHours} 卡时，${quest.spec.gpu.resumable ? "支持续跑" : "单次跑完"}）`,
        },
        { label: "公共数据集", value: publicDatasets.length > 0 ? publicDatasets.join("、") : "无" },
        { label: "截止日期", value: quest.spec.deadline },
        ...(quest.reusesEnvFrom ? [{ label: "环境复用", value: `复用 ${quest.reusesEnvFrom}` }] : []),
      ],
      url,
      data: {
        questId: quest.id,
        title: quest.spec.title,
        ownerId: quest.ownerId,
        ownerName: quest.ownerName,
        mode: quest.spec.mode,
        gpu: {
          type: quest.spec.gpu.type,
          count: quest.spec.gpu.count,
          vramGb: quest.spec.gpu.vramGb,
          estHours: quest.spec.gpu.estHours,
          gpuHours,
        },
        publicDatasets,
        reusesEnvFrom: quest.reusesEnvFrom,
        deadline: quest.spec.deadline,
      },
    };
  }

  if (event === "quest_returned") {
    const ret = quest.returnInfo;
    return {
      event,
      title: `委托已退回 · ${quest.id}`,
      headerColor: "orange",
      summary: `${quest.assigneeName ?? quest.assigneeId ?? "冒险者"} 退回了委托「${quest.spec.title}」，请委托人修复后重跑`,
      fields: [
        { label: "问题类型", value: ret?.category ?? "other" },
        { label: "发生阶段", value: ret?.phase ?? quest.phase ?? "smoking" },
        { label: "退回说明", value: ret?.reason ?? "请登录网页查看详情" },
      ],
      url,
      data: {
        questId: quest.id,
        title: quest.spec.title,
        ownerId: quest.ownerId,
        assigneeId: quest.assigneeId,
        category: ret?.category ?? "other",
        phase: ret?.phase ?? quest.phase,
        reason: ret?.reason ?? "",
      },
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
      ...(sub?.actualGpuHours !== undefined
        ? [{ label: "实际卡时", value: `${sub.actualGpuHours} 卡时` }]
        : []),
    ],
    url,
    data: {
      questId: quest.id,
      title: quest.spec.title,
      ownerId: quest.ownerId,
      assigneeId: quest.assigneeId,
      deliverKind: sub?.deliverKind ?? quest.spec.deliver.kind,
      artifactUrl: sub?.artifactUrl ?? "",
      summary: sub?.summary ?? "",
      actualGpuHours: sub?.actualGpuHours ?? null,
    },
  };
}

export function dispatchQuestWebhooks(
  db: DatabaseSync,
  event: "quest_published" | "quest_returned" | "quest_submitted",
  quest: Quest,
  baseUrl: string,
  opts: WebhookDispatchOptions = {},
): void {
  const candidates = listEnabledWebhooksWithOwnerRole(db).filter((w) => {
    if (!w.config.events.includes(event)) return false;
    return canViewQuest(quest, { userId: w.config.userId, role: w.ownerRole });
  });
  if (candidates.length === 0) return;

  const content = buildQuestNotification(event, quest, baseUrl);
  for (const record of candidates) {
    void deliverWebhookWithRetry(db, record, content, opts).catch(() => {});
  }
}

export function dispatchGpuIdleWebhooks(
  db: DatabaseSync,
  gpu: GpuProfile,
  baseUrl: string,
  opts: WebhookDispatchOptions = {},
): void {
  if (!gpu.visible || gpu.status !== "idle_now") return;
  const candidates = listEnabledWebhooksWithOwnerRole(db).filter((w) =>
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
      ...(gpu.note ? [{ label: "备注", value: gpu.note }] : []),
    ],
    url: `${baseUrl.replace(/\/+$/, "")}/#/gpus`,
    data: {
      gpuId: gpu.id,
      userId: gpu.userId,
      ownerName: gpu.ownerName,
      label: gpu.label ?? null,
      gpuModel: gpu.gpuModel,
      gpuCount: gpu.gpuCount,
      vramGb: gpu.vramGb,
      freeDiskGb: gpu.freeDiskGb,
      status: gpu.status,
      cachedDatasets: gpu.cachedDatasets,
      note: gpu.note ?? null,
    },
  };

  for (const record of candidates) {
    void deliverWebhookWithRetry(db, record, content, opts).catch(() => {});
  }
}

export async function sendTestWebhook(
  db: DatabaseSync,
  record: WebhookRecord,
  baseUrl: string,
  opts: WebhookDispatchOptions = {},
): Promise<TestWebhookResponse> {
  const content: WebhookNotificationContent = {
    event: "webhook_test",
    title: "算力搭子 · Webhook 测试通知",
    headerColor: "indigo",
    summary: `这是一条来自 Lab Relay v2.1（${record.config.name}）的连通性测试消息。`,
    fields: [
      { label: "渠道类型", value: record.config.provider === "feishu" ? "飞书机器人" : "通用 Webhook" },
      { label: "订阅事件", value: record.config.events.join("、") || "无" },
    ],
    url: `${baseUrl.replace(/\/+$/, "")}/#/agent`,
    data: {
      webhookId: record.config.id,
      name: record.config.name,
      provider: record.config.provider,
      events: record.config.events,
      test: true,
    },
  };

  return deliverWebhookWithRetry(db, record, content, opts);
}
