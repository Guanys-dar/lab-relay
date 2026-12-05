import crypto from "node:crypto";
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

interface WebhookNotificationContent {
  event: WebhookEventType | "webhook_test";
  title: string;
  headerColor: "blue" | "orange" | "green" | "wathet" | "indigo";
  summary: string;
  fields: Array<{ label: string; value: string }>;
  url: string;
  data: Record<string, unknown>;
}

function buildFeishuPayload(
  content: WebhookNotificationContent,
  secret: string | null,
): Record<string, unknown> {
  const fieldLines = content.fields.map((f) => `**${f.label}**：${f.value}`).join("\n");
  const mdText = `${content.summary}\n\n${fieldLines}`;

  const payload: Record<string, unknown> = {
    msg_type: "interactive",
    card: {
      config: {
        wide_screen_mode: true,
      },
      header: {
        template: content.headerColor,
        title: {
          tag: "plain_text",
          content: content.title,
        },
      },
      elements: [
        {
          tag: "markdown",
          content: mdText,
        },
        {
          tag: "action",
          actions: [
            {
              tag: "button",
              type: "primary",
              text: {
                tag: "plain_text",
                content: "打开算力搭子查看",
              },
              url: content.url,
            },
          ],
        },
      ],
    },
  };

  if (secret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const stringToSign = `${timestamp}\n${secret}`;
    const sign = crypto.createHmac("sha256", stringToSign).update("").digest("base64");
    payload.timestamp = timestamp;
    payload.sign = sign;
  }

  return payload;
}

function buildGenericPayload(content: WebhookNotificationContent): Record<string, unknown> {
  return {
    event: content.event,
    timestamp: new Date().toISOString(),
    title: content.title,
    summary: content.summary,
    url: content.url,
    data: content.data,
  };
}

function buildBodyAndHeaders(
  provider: WebhookProvider,
  content: WebhookNotificationContent,
  secret: string | null,
): { body: string; headers: Record<string, string> } {
  const rawObj =
    provider === "feishu"
      ? buildFeishuPayload(content, secret)
      : buildGenericPayload(content);
  const body = JSON.stringify(rawObj);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": "Lab-Relay/2.0",
    "X-Lab-Relay-Event": content.event,
  };
  if (provider === "generic" && secret) {
    const sig = crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
    headers["X-Lab-Relay-Signature"] = `sha256=${sig}`;
  }
  return { body, headers };
}

async function deliverWebhook(
  db: DatabaseSync,
  record: WebhookRecord,
  content: WebhookNotificationContent,
): Promise<TestWebhookResponse> {
  const { body, headers } = buildBodyAndHeaders(
    record.config.provider,
    content,
    record.secret,
  );
  const nowIso = new Date().toISOString();

  try {
    const res = await fetch(record.config.url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });

    let errorMsg: string | null = null;
    if (!res.ok) {
      let bodyPreview = "";
      try {
        bodyPreview = (await res.text()).slice(0, 200);
      } catch {
        // ignore read error
      }
      errorMsg = bodyPreview ? `HTTP ${res.status}: ${bodyPreview}` : `HTTP ${res.status}`;
    }

    try {
      recordWebhookDelivery(db, record.config.id, res.status, errorMsg, nowIso);
    } catch {
      // ignore if DB closed during shutdown
    }

    return {
      ok: res.ok,
      statusCode: res.status,
      ...(errorMsg ? { error: errorMsg } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      recordWebhookDelivery(db, record.config.id, null, message, nowIso);
    } catch {
      // ignore if DB closed during shutdown
    }
    return {
      ok: false,
      statusCode: null,
      error: message,
    };
  }
}

function questUrl(baseUrl: string, questId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/#/q/${encodeURIComponent(questId)}`;
}

function gpusUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/#/gpus`;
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
        {
          label: "公共数据集",
          value: publicDatasets.length > 0 ? publicDatasets.join("、") : "无",
        },
        { label: "截止日期", value: quest.spec.deadline },
        ...(quest.reusesEnvFrom
          ? [{ label: "环境复用", value: `复用 ${quest.reusesEnvFrom}` }]
          : []),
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
): void {
  const candidates = listEnabledWebhooksWithOwnerRole(db).filter((w) => {
    if (!w.config.events.includes(event)) return false;
    return canViewQuest(quest, { userId: w.config.userId, role: w.ownerRole });
  });
  if (candidates.length === 0) return;

  const content = buildQuestNotification(event, quest, baseUrl);
  for (const record of candidates) {
    void deliverWebhook(db, record, content).catch(() => {
      // swallow unhandled rejection for async dispatch
    });
  }
}

export function dispatchGpuIdleWebhooks(
  db: DatabaseSync,
  gpu: GpuProfile,
  baseUrl: string,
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
    url: gpusUrl(baseUrl),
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
    void deliverWebhook(db, record, content).catch(() => {
      // swallow unhandled rejection for async dispatch
    });
  }
}

export async function sendTestWebhook(
  db: DatabaseSync,
  record: WebhookRecord,
  baseUrl: string,
): Promise<TestWebhookResponse> {
  const content: WebhookNotificationContent = {
    event: "webhook_test",
    title: "算力搭子 · Webhook 测试通知",
    headerColor: "indigo",
    summary: `这是一条来自 Lab Relay v2（${record.config.name}）的连通性测试消息。`,
    fields: [
      { label: "渠道类型", value: record.config.provider === "feishu" ? "飞书机器人" : "通用 Webhook" },
      { label: "订阅事件", value: record.config.events.join("、") || "无" },
    ],
    url: baseUrl.replace(/\/+$/, "") + "/#/agent",
    data: {
      webhookId: record.config.id,
      name: record.config.name,
      provider: record.config.provider,
      events: record.config.events,
      test: true,
    },
  };

  return deliverWebhook(db, record, content);
}
