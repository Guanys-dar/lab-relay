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

export class SseHub {
  private readonly clients = new Map<string, SseClient>();
  private readonly pingTimer: ReturnType<typeof setInterval>;

  constructor(pingIntervalMs: number = 25_000) {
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

  clientCount(): number {
    return this.clients.size;
  }

  close(): void {
    clearInterval(this.pingTimer);
    for (const client of this.clients.values()) {
      try {
        client.res.end();
      } catch {
        // ignore close error
      }
    }
    this.clients.clear();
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
