import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./db";
import { handleApiRequest } from "./routes";
import { SseHub } from "./sse";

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

export interface AppServerOptions {
  db?: DatabaseSync;
  dbPath?: string;
  distDir?: string;
  publicUrl?: string;
  pingIntervalMs?: number;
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
  if (!fs.existsSync(indexHtmlPath)) {
    return false;
  }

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

  // Strict containment check against path traversal
  const isInsideDist =
    candidate === resolvedDist || candidate.startsWith(resolvedDist + path.sep);

  let targetFile: string | null = null;
  if (isInsideDist && fs.existsSync(candidate)) {
    const stat = fs.statSync(candidate);
    if (stat.isFile()) {
      targetFile = candidate;
    }
  }

  // SPA fallback to index.html for non-asset routes
  if (!targetFile) {
    targetFile = indexHtmlPath;
  }

  const ext = path.extname(targetFile).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const isImmutableAsset =
    targetFile !== indexHtmlPath &&
    targetFile.startsWith(path.join(resolvedDist, "assets") + path.sep);
  const cacheControl = isImmutableAsset
    ? "public, max-age=31536000, immutable"
    : "no-cache";

  const content = fs.readFileSync(targetFile);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(content.length),
    "Cache-Control": cacheControl,
  });
  if (method === "HEAD") {
    res.end();
  } else {
    res.end(content);
  }
  return true;
}

export function createAppServer(options: AppServerOptions = {}): AppServerHandle {
  const ownsDb = !options.db;
  const db = options.db ?? openDatabase(options.dbPath ?? "./data/lab-relay.sqlite");
  const sse = new SseHub(options.pingIntervalMs);
  const distDir = path.resolve(options.distDir ?? path.join(process.cwd(), "dist"));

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

    if (url.pathname.startsWith("/api/") || url.pathname === "/api") {
      void handleApiRequest(req, res, url, {
        db,
        sse,
        publicUrl: options.publicUrl,
      }).catch((err) => {
        if (!res.headersSent) {
          const message = err instanceof Error ? err.message : String(err);
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              error: { code: "INTERNAL_ERROR", message },
            }),
          );
        }
      });
      return;
    }

    if (serveStaticFile(req, res, url.pathname, distDir)) {
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        error: {
          code: "NOT_FOUND",
          message: "未找到前端构建产物（dist/index.html），开发态请通过 Vite 端口访问或先执行 npm run build",
        },
      }),
    );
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
          typeof addr === "object" && addr && addr.address !== "::"
            ? addr.address
            : host;
        resolve({
          host: boundHost,
          port: boundPort,
          url: `http://${boundHost}:${boundPort}`,
        });
      });
    });

  const close = async (): Promise<void> => {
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
      db.close();
    }
  };

  return { server, db, sse, listen, close };
}
