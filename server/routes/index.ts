import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { API_PATHS, type HealthResponse } from "../../shared";
import { handleMcpHttpRequest } from "../mcp-http";
import { handleAuthRoutes } from "./auth";
import { handleGpuRoutes } from "./gpus";
import {
  assertCsrfSafe,
  HttpError,
  requireAuth,
  sendError,
  sendJson,
  type RouteContext,
} from "./http";
import { handleQuestRoutes } from "./quests";
import { handleWebhookRoutes } from "./webhooks";

function serveTextArtifact(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  contentType: string,
): void {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return;
  }
  if (!fs.existsSync(filePath)) {
    sendError(res, 404, "NOT_FOUND", "请求的 Agent 分发文件不存在");
    return;
  }
  const content = fs.readFileSync(filePath);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(content.length),
    "Cache-Control": "no-cache",
  });
  if (method === "HEAD") res.end();
  else res.end(content);
}

export async function dispatchAppRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: RouteContext,
): Promise<boolean> {
  const pathname = url.pathname;
  const method = (req.method ?? "GET").toUpperCase();

  // 1. Public health check
  if (pathname === API_PATHS.health && method === "GET") {
    try {
      ctx.db.prepare("SELECT 1 AS ok").get();
      const body: HealthResponse = {
        ok: true,
        service: "lab-relay",
        version: ctx.version,
        uptimeSec: Math.floor((Date.now() - ctx.startedAtMs) / 1000),
        db: "ok",
        time: new Date().toISOString(),
      };
      sendJson(res, 200, body);
    } catch (err) {
      sendJson(res, 503, {
        ok: false,
        service: "lab-relay",
        version: ctx.version,
        uptimeSec: Math.floor((Date.now() - ctx.startedAtMs) / 1000),
        db: "error",
        error: err instanceof Error ? err.message : String(err),
        time: new Date().toISOString(),
      });
    }
    return true;
  }

  // 2. Public drop-in Agent skill & dataset map template
  if (pathname === API_PATHS.skill) {
    serveTextArtifact(
      req,
      res,
      path.join(ctx.agentDir, "SKILL.md"),
      "text/markdown; charset=utf-8",
    );
    return true;
  }

  if (pathname === API_PATHS.datasetsExample) {
    serveTextArtifact(
      req,
      res,
      path.join(ctx.agentDir, "datasets.example.yaml"),
      "text/yaml; charset=utf-8",
    );
    return true;
  }

  // 3. Remote Streamable HTTP MCP endpoint (/mcp)
  if (pathname === API_PATHS.mcp) {
    await handleMcpHttpRequest(req, res, ctx);
    return true;
  }

  // 4. REST API & SSE under /api/*
  if (!pathname.startsWith("/api/") && pathname !== "/api") {
    return false;
  }

  try {
    assertCsrfSafe(req, ctx);

    if (pathname === API_PATHS.eventsStream && method === "GET") {
      const auth = requireAuth(req, ctx.db);
      ctx.sse.addClient(req, res, { userId: auth.user.id, role: auth.user.role });
      return true;
    }

    if (await handleAuthRoutes(req, res, pathname, method, ctx)) return true;
    if (await handleGpuRoutes(req, res, pathname, method, ctx)) return true;
    if (await handleQuestRoutes(req, res, url, pathname, method, ctx)) return true;
    if (await handleWebhookRoutes(req, res, pathname, method, ctx)) return true;

    sendError(res, 404, "NOT_FOUND", `未知 API 路径：${method} ${pathname}`);
    return true;
  } catch (err) {
    if (err instanceof HttpError) {
      sendError(res, err.status, err.code, err.message, {
        details: err.details,
        next: err.next,
        headers: err.headers,
      });
      return true;
    }
    const message = err instanceof Error ? err.message : String(err);
    sendError(res, 500, "INTERNAL_ERROR", `服务端内部错误：${message}`);
    return true;
  }
}
