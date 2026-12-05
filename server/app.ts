import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { closeDatabase, openDatabase, pruneExpiredRecords } from "./db";
import { dispatchAppRoute } from "./routes/index";
import { SlidingWindowRateLimiter, type RateLimitConfig, type RouteContext } from "./routes/http";
import { SseHub } from "./sse";
import type { WebhookDispatchOptions } from "./webhooks";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const APP_VERSION = "2.1.0";
const PRUNE_INTERVAL_MS = 60 * 60 * 1000; // hourly

export interface AppServerOptions {
  db?: DatabaseSync;
  dbPath?: string;
  distDir?: string;
  agentDir?: string;
  publicUrl?: string;
  pingIntervalMs?: number;
  maxSsePerUser?: number;
  authRateLimit?: RateLimitConfig;
  allowPrivateWebhooks?: boolean;
  webhookRetryDelaysMs?: number[];
}

export interface AppServerHandle {
  server: http.Server;
  db: DatabaseSync;
  sse: SseHub;
  listen: (port?: number, host?: string) => Promise<{ host: string; port: number; url: string }>;
  close: () => Promise<void>;
}

function serveStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  distDir: string,
): boolean {
  const indexHtmlPath = path.join(distDir, "index.html");
  if (!fs.existsSync(indexHtmlPath)) return false;

  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return true;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return true;
  }

  if (decodedPath.includes("\0")) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return true;
  }

  const resolvedDist = path.resolve(distDir);
  const relPath = decodedPath.replace(/^\/+/, "");
  const candidate = path.resolve(resolvedDist, relPath || "index.html");
  const isInsideDist =
    candidate === resolvedDist || candidate.startsWith(resolvedDist + path.sep);

  let targetFile: string | null = null;
  if (isInsideDist && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    targetFile = candidate;
  }
  if (!targetFile) targetFile = indexHtmlPath;

  const ext = path.extname(targetFile).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const isImmutableAsset =
    targetFile !== indexHtmlPath &&
    targetFile.startsWith(path.join(resolvedDist, "assets") + path.sep);

  const content = fs.readFileSync(targetFile);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(content.length),
    "Cache-Control": isImmutableAsset ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (method === "HEAD") res.end();
  else res.end(content);
  return true;
}

export function createAppServer(options: AppServerOptions = {}): AppServerHandle {
  const ownsDb = !options.db;
  const db = options.db ?? openDatabase(options.dbPath ?? "./data/lab-relay.sqlite");
  const sse = new SseHub({
    pingIntervalMs: options.pingIntervalMs,
    maxConnectionsPerUser: options.maxSsePerUser,
  });
  const distDir = path.resolve(options.distDir ?? path.join(process.cwd(), "dist"));
  const agentDir = path.resolve(options.agentDir ?? path.join(process.cwd(), "agent"));
  const rateLimiter = new SlidingWindowRateLimiter(options.authRateLimit);
  const webhookOptions: WebhookDispatchOptions = {
    ...(options.allowPrivateWebhooks !== undefined
      ? { allowPrivate: options.allowPrivateWebhooks }
      : {}),
    ...(options.webhookRetryDelaysMs !== undefined
      ? { retryDelaysMs: options.webhookRetryDelaysMs }
      : {}),
  };

  // Prune expired sessions & idempotency keys on startup and hourly
  try {
    pruneExpiredRecords(db);
  } catch {
    // ignore startup prune errors
  }
  const pruneTimer = setInterval(() => {
    try {
      pruneExpiredRecords(db);
    } catch {
      // ignore if DB closed
    }
  }, PRUNE_INTERVAL_MS);
  pruneTimer.unref();

  const routeCtx: RouteContext = {
    db,
    sse,
    rateLimiter,
    publicUrl: options.publicUrl,
    agentDir,
    webhookOptions,
    startedAtMs: Date.now(),
    version: APP_VERSION,
  };

  const server = http.createServer((req, res) => {
    const host = req.headers.host || "127.0.0.1";
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://${host}`);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "非法请求 URL" } }));
      return;
    }

    void dispatchAppRoute(req, res, url, routeCtx)
      .then((handled) => {
        if (handled) return;
        if (serveStaticFile(req, res, url.pathname, distDir)) return;
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            error: {
              code: "NOT_FOUND",
              message:
                "未找到前端构建产物（dist/index.html），开发态请通过 Vite 端口访问或先执行 npm run build",
            },
          }),
        );
      })
      .catch((err) => {
        if (!res.headersSent) {
          const message = err instanceof Error ? err.message : String(err);
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: { code: "INTERNAL_ERROR", message } }));
        }
      });
  });

  const listen = (
    port: number = 8787,
    host: string = "127.0.0.1",
  ): Promise<{ host: string; port: number; url: string }> =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        const addr = server.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : port;
        const boundHost =
          typeof addr === "object" && addr && addr.address !== "::" ? addr.address : host;
        resolve({
          host: boundHost,
          port: boundPort,
          url: `http://${boundHost}:${boundPort}`,
        });
      });
    });

  const close = async (): Promise<void> => {
    clearInterval(pruneTimer);
    sse.close();
    await new Promise<void>((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    if (ownsDb) {
      closeDatabase(db);
    }
  };

  return { server, db, sse, listen, close };
}
