import crypto from "node:crypto";
import type http from "node:http";
import {
  canViewQuest,
  type GpuProfile,
  type Quest,
  type QuestEvent,
  type SseEvent,
  type UserRole,
} from "../shared";

interface SseClient {
  id: string;
  userId: string;
  role: UserRole;
  res: http.ServerResponse;
}

export interface SseHubOptions {
  pingIntervalMs?: number;
  maxConnectionsPerUser?: number;
}

export class SseHub {
  private readonly clients = new Map<string, SseClient>();
  private readonly pingTimer: ReturnType<typeof setInterval>;
  private readonly maxPerUser: number;

  constructor(options: SseHubOptions = {}) {
    const pingIntervalMs = options.pingIntervalMs ?? 25_000;
    this.maxPerUser = Math.max(1, options.maxConnectionsPerUser ?? 8);
    this.pingTimer = setInterval(() => {
      if (this.clients.size === 0) return;
      const event: SseEvent = {
        type: "ping",
        serverTime: new Date().toISOString(),
      };
      for (const client of this.clients.values()) {
        this.writeEvent(client, event);
      }
    }, pingIntervalMs);
    this.pingTimer.unref();
  }

  addClient(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    viewer: { userId: string; role: UserRole },
  ): void {
    // Enforce per-user connection cap by gracefully closing oldest stream(s)
    const userClients: SseClient[] = [];
    for (const c of this.clients.values()) {
      if (c.userId === viewer.userId) userClients.push(c);
    }
    while (userClients.length >= this.maxPerUser) {
      const oldest = userClients.shift()!;
      this.removeAndEnd(oldest);
    }

    const id = crypto.randomUUID();
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    const client: SseClient = {
      id,
      userId: viewer.userId,
      role: viewer.role,
      res,
    };
    this.clients.set(id, client);

    const cleanup = () => {
      this.clients.delete(id);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);

    this.writeEvent(client, {
      type: "connected",
      userId: viewer.userId,
      serverTime: new Date().toISOString(),
    });
  }

  broadcastQuestUpdate(quest: Quest, event: QuestEvent): void {
    if (this.clients.size === 0) return;
    const payload: SseEvent = {
      type: "quest.updated",
      questId: quest.id,
      state: quest.state,
      version: quest.version,
      eventType: event.type,
      actorId: event.actorId,
      summary: event.summary,
      ts: event.createdAt,
    };

    for (const client of this.clients.values()) {
      if (!canViewQuest(quest, { userId: client.userId, role: client.role })) {
        continue;
      }
      this.writeEvent(client, payload);
    }
  }

  broadcastGpuUpdate(gpu: GpuProfile): void {
    if (this.clients.size === 0) return;
    const payload: SseEvent = {
      type: "gpu.updated",
      gpuId: gpu.id,
      userId: gpu.userId,
      status: gpu.status,
      ts: gpu.updatedAt,
    };

    for (const client of this.clients.values()) {
      if (!gpu.visible && client.userId !== gpu.userId) {
        continue;
      }
      this.writeEvent(client, payload);
    }
  }

  clientCount(userId?: string): number {
    if (!userId) return this.clients.size;
    let count = 0;
    for (const c of this.clients.values()) {
      if (c.userId === userId) count++;
    }
    return count;
  }

  close(): void {
    clearInterval(this.pingTimer);
    for (const client of [...this.clients.values()]) {
      this.removeAndEnd(client);
    }
    this.clients.clear();
  }

  private removeAndEnd(client: SseClient): void {
    this.clients.delete(client.id);
    try {
      if (!client.res.writableEnded && !client.res.destroyed) {
        client.res.end();
      }
    } catch {
      // ignore close error
    }
  }

  private writeEvent(client: SseClient, event: SseEvent): void {
    if (client.res.writableEnded || client.res.destroyed) {
      this.clients.delete(client.id);
      return;
    }
    try {
      client.res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      this.clients.delete(client.id);
    }
  }
}
