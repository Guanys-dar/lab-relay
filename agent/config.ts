import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface RelayConfig {
  url: string;
  token: string;
  defaultGpuId?: string;
  datasetsFile?: string;
  updatedAt?: string;
}

export interface ResolvedConfig {
  url: string;
  token: string;
  defaultGpuId?: string;
  datasetsFile: string;
  configPath: string;
  source: {
    url: "override" | "env" | "file" | "unset";
    token: "override" | "env" | "file" | "unset";
    datasetsFile: "override" | "env" | "file" | "default";
  };
}

export interface ResolveConfigOverrides {
  url?: string;
  token?: string;
  configPath?: string;
  datasetsFile?: string;
}

export function getConfigDir(): string {
  const fromEnv = process.env.RELAY_CONFIG_DIR?.trim();
  if (fromEnv) return expandHomePath(fromEnv);
  return path.join(os.homedir(), ".config", "lab-relay");
}

export function getConfigPath(explicitPath?: string): string {
  if (explicitPath?.trim()) return expandHomePath(explicitPath.trim());
  const fromEnv = process.env.RELAY_CONFIG_FILE?.trim();
  if (fromEnv) return expandHomePath(fromEnv);
  return path.join(getConfigDir(), "config.json");
}

export function getDefaultDatasetsPath(): string {
  const fromEnv = process.env.RELAY_DATASETS_FILE?.trim();
  if (fromEnv) return expandHomePath(fromEnv);
  return path.join(getConfigDir(), "datasets.yaml");
}

export function expandHomePath(filePath: string): string {
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

export function questWebUrl(baseUrl: string, questId: string): string {
  const clean = normalizeBaseUrl(baseUrl);
  return `${clean}/#/q/${encodeURIComponent(questId)}`;
}

export function boardWebUrl(baseUrl: string, route = ""): string {
  const clean = normalizeBaseUrl(baseUrl);
  const cleanRoute = route.replace(/^#?\/*/, "");
  return cleanRoute ? `${clean}/#/${cleanRoute}` : `${clean}/#/`;
}

export function loadSavedConfig(configPath?: string): Partial<RelayConfig> {
  const resolvedPath = getConfigPath(configPath);
  if (!fs.existsSync(resolvedPath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(resolvedPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const obj = parsed as Record<string, unknown>;
    return {
      ...(typeof obj.url === "string" && obj.url.trim()
        ? { url: normalizeBaseUrl(obj.url) }
        : {}),
      ...(typeof obj.token === "string" && obj.token.trim() ? { token: obj.token.trim() } : {}),
      ...(typeof obj.defaultGpuId === "string" && obj.defaultGpuId.trim()
        ? { defaultGpuId: obj.defaultGpuId.trim() }
        : {}),
      ...(typeof obj.datasetsFile === "string" && obj.datasetsFile.trim()
        ? { datasetsFile: expandHomePath(obj.datasetsFile.trim()) }
        : {}),
      ...(typeof obj.updatedAt === "string" ? { updatedAt: obj.updatedAt } : {}),
    };
  } catch {
    return {};
  }
}

export function resolveConfig(overrides: ResolveConfigOverrides = {}): ResolvedConfig {
  const configPath = getConfigPath(overrides.configPath);
  const saved = loadSavedConfig(configPath);

  let url = "";
  let urlSource: ResolvedConfig["source"]["url"] = "unset";
  if (overrides.url?.trim()) {
    url = normalizeBaseUrl(overrides.url);
    urlSource = "override";
  } else if (process.env.RELAY_URL?.trim()) {
    url = normalizeBaseUrl(process.env.RELAY_URL);
    urlSource = "env";
  } else if (saved.url) {
    url = normalizeBaseUrl(saved.url);
    urlSource = "file";
  }

  let token = "";
  let tokenSource: ResolvedConfig["source"]["token"] = "unset";
  if (overrides.token?.trim()) {
    token = overrides.token.trim();
    tokenSource = "override";
  } else if (process.env.RELAY_TOKEN?.trim()) {
    token = process.env.RELAY_TOKEN.trim();
    tokenSource = "env";
  } else if (saved.token) {
    token = saved.token;
    tokenSource = "file";
  }

  let datasetsFile: string;
  let datasetsSource: ResolvedConfig["source"]["datasetsFile"];
  if (overrides.datasetsFile?.trim()) {
    datasetsFile = expandHomePath(overrides.datasetsFile.trim());
    datasetsSource = "override";
  } else if (process.env.RELAY_DATASETS_FILE?.trim()) {
    datasetsFile = expandHomePath(process.env.RELAY_DATASETS_FILE.trim());
    datasetsSource = "env";
  } else if (saved.datasetsFile) {
    datasetsFile = expandHomePath(saved.datasetsFile);
    datasetsSource = "file";
  } else {
    datasetsFile = path.join(getConfigDir(), "datasets.yaml");
    datasetsSource = "default";
  }

  return {
    url,
    token,
    ...(saved.defaultGpuId ? { defaultGpuId: saved.defaultGpuId } : {}),
    datasetsFile,
    configPath,
    source: {
      url: urlSource,
      token: tokenSource,
      datasetsFile: datasetsSource,
    },
  };
}

export function saveConfig(config: RelayConfig, configPath?: string): string {
  const resolvedPath = getConfigPath(configPath);
  const dir = path.dirname(resolvedPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const existing = loadSavedConfig(resolvedPath);
  const merged: RelayConfig = {
    ...existing,
    ...config,
    url: normalizeBaseUrl(config.url),
    token: config.token.trim(),
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(resolvedPath, `${JSON.stringify(merged, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(resolvedPath, 0o600);
  } catch {
    // Best-effort permission tightening on non-POSIX filesystems
  }

  return resolvedPath;
}
