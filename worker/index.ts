import { API_PATHS } from "../shared";
import type { WorkerEnv, WorkerExecutionContext } from "./env";
import { handleMcpRequest } from "./mcp";
import { errorResponse, handleApiRequest, jsonResponse } from "./routes";
import { DATASETS_EXAMPLE_YAML, SKILL_MD } from "./static-docs";

const APP_VERSION = "2.1.0";

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: WorkerExecutionContext,
  ): Promise<Response> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return errorResponse(400, "VALIDATION_ERROR", "非法请求 URL");
    }

    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    // 1. Public health check
    if (pathname === API_PATHS.health && method === "GET") {
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();
        return jsonResponse(200, {
          ok: true,
          service: "lab-relay",
          runtime: "cloudflare-workers",
          version: APP_VERSION,
          uptimeSec: 0,
          db: "ok",
          time: new Date().toISOString(),
        });
      } catch (err) {
        return jsonResponse(503, {
          ok: false,
          service: "lab-relay",
          runtime: "cloudflare-workers",
          version: APP_VERSION,
          db: "error",
          error: err instanceof Error ? err.message : String(err),
          time: new Date().toISOString(),
        });
      }
    }

    // 2. Drop-in Agent skill & dataset map template
    if (pathname === API_PATHS.skill) {
      if (method !== "GET" && method !== "HEAD") {
        return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      return new Response(method === "HEAD" ? null : SKILL_MD, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }

    if (pathname === API_PATHS.datasetsExample) {
      if (method !== "GET" && method !== "HEAD") {
        return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      return new Response(method === "HEAD" ? null : DATASETS_EXAMPLE_YAML, {
        status: 200,
        headers: {
          "Content-Type": "text/yaml; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }

    // 3. Remote 5-tool Streamable HTTP MCP endpoint
    if (pathname === API_PATHS.mcp) {
      return handleMcpRequest(request, env, ctx);
    }

    // 4. REST API under /api/*
    if (pathname.startsWith("/api/") || pathname === "/api") {
      return handleApiRequest(request, url, env, ctx);
    }

    // 5. Static frontend SPA fallback via Cloudflare Workers Assets binding
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return errorResponse(404, "NOT_FOUND", "未配置静态资源绑定（ASSETS）");
  },
};
