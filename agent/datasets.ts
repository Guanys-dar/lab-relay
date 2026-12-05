import fs from "node:fs";
import { parse as parseYaml } from "yaml";
import { normalizeDatasetId, type Dependency } from "../shared";
import { expandHomePath, resolveConfig } from "./config";

export interface DatasetCatalogEntry {
  id: string;
  normalizedId: string;
  path: string;
  note?: string;
  aliases: string[];
}

export interface LoadedDatasetCatalog {
  filePath: string;
  exists: boolean;
  entries: DatasetCatalogEntry[];
  warnings: string[];
}

export interface AvailableDataset extends DatasetCatalogEntry {
  existsOnDisk: boolean;
}

export interface DatasetHit {
  id: string;
  version: string;
  sizeGb?: number;
  sizeLabel: string;
  localPath: string;
  canonicalEnvVar: string;
  declaredEnvVar?: string;
  note?: string;
}

export interface DatasetMiss {
  id: string;
  version: string;
  sizeGb?: number;
  sizeLabel: string;
  reason: "unmapped" | "path_not_found";
  configuredPath?: string;
}

export interface LocalDatasetResolution {
  catalogPath: string;
  catalogExists: boolean;
  publicTotal: number;
  privateTotal: number;
  hits: DatasetHit[];
  missing: DatasetMiss[];
  envMap: Record<string, string>;
  savedDownloadGb: number;
  savedDownloadBytes: number;
  summary: string;
}

const BYTES_PER_GB = 1024 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toDatasetEnvVarName(datasetId: string): string {
  const normalized = datasetId
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `RELAY_DATASET_${normalized || "DATA"}`;
}

export function parseDatasetsYaml(yamlText: string): {
  entries: DatasetCatalogEntry[];
  warnings: string[];
} {
  const entries: DatasetCatalogEntry[] = [];
  const warnings: string[] = [];

  if (!yamlText.trim()) {
    return { entries, warnings };
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push(`datasets.yaml 解析失败：${msg}`);
    return { entries, warnings };
  }

  if (!isRecord(parsed)) {
    warnings.push("datasets.yaml 顶层必须是对象（推荐包含 datasets 字段）");
    return { entries, warnings };
  }

  const rawMap = isRecord(parsed.datasets) ? parsed.datasets : parsed;

  for (const [rawId, rawVal] of Object.entries(rawMap)) {
    if (rawId === "version" || rawId === "schemaVersion" || rawId === "schema_version") {
      continue;
    }
    const id = rawId.trim();
    if (!id) continue;

    if (typeof rawVal === "string") {
      const resolvedPath = expandHomePath(rawVal.trim());
      if (!resolvedPath) {
        warnings.push(`数据集 ${id} 缺少本地路径`);
        continue;
      }
      entries.push({
        id,
        normalizedId: normalizeDatasetId(id),
        path: resolvedPath,
        aliases: [],
      });
      continue;
    }

    if (isRecord(rawVal)) {
      const pathVal =
        typeof rawVal.path === "string"
          ? rawVal.path.trim()
          : typeof rawVal.dir === "string"
            ? rawVal.dir.trim()
            : "";
      if (!pathVal) {
        warnings.push(`数据集 ${id} 缺少 path 字段`);
        continue;
      }
      const note = typeof rawVal.note === "string" && rawVal.note.trim() ? rawVal.note.trim() : undefined;
      const aliases = Array.isArray(rawVal.aliases)
        ? rawVal.aliases
            .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
            .map((item) => item.trim())
        : [];
      entries.push({
        id,
        normalizedId: normalizeDatasetId(id),
        path: expandHomePath(pathVal),
        ...(note ? { note } : {}),
        aliases,
      });
      continue;
    }

    warnings.push(`数据集 ${id} 配置格式无效，应为本地路径字符串或 { path, note?, aliases? }`);
  }

  return { entries, warnings };
}

export function loadDatasetCatalog(filePath?: string): LoadedDatasetCatalog {
  const resolvedPath = filePath?.trim()
    ? expandHomePath(filePath.trim())
    : resolveConfig().datasetsFile;

  if (!fs.existsSync(resolvedPath)) {
    return {
      filePath: resolvedPath,
      exists: false,
      entries: [],
      warnings: [],
    };
  }

  const text = fs.readFileSync(resolvedPath, "utf8");
  const { entries, warnings } = parseDatasetsYaml(text);
  return {
    filePath: resolvedPath,
    exists: true,
    entries,
    warnings,
  };
}

export function listLocalDatasetsStatus(
  catalogOrPath?: LoadedDatasetCatalog | string,
): {
  catalog: LoadedDatasetCatalog;
  available: AvailableDataset[];
  missingOnDisk: AvailableDataset[];
} {
  const catalog =
    typeof catalogOrPath === "string" || catalogOrPath === undefined
      ? loadDatasetCatalog(catalogOrPath)
      : catalogOrPath;

  const available: AvailableDataset[] = [];
  const missingOnDisk: AvailableDataset[] = [];

  for (const entry of catalog.entries) {
    const existsOnDisk = fs.existsSync(entry.path);
    const item: AvailableDataset = { ...entry, existsOnDisk };
    if (existsOnDisk) {
      available.push(item);
    } else {
      missingOnDisk.push(item);
    }
  }

  return { catalog, available, missingOnDisk };
}

export function listAvailableDatasetIds(
  catalogOrPath?: LoadedDatasetCatalog | string,
): string[] {
  const { available } = listLocalDatasetsStatus(catalogOrPath);
  return available.map((entry) => entry.id);
}

function buildLookupIndex(entries: DatasetCatalogEntry[]): Map<string, DatasetCatalogEntry> {
  const index = new Map<string, DatasetCatalogEntry>();
  for (const entry of entries) {
    index.set(entry.normalizedId, entry);
    for (const alias of entry.aliases) {
      index.set(normalizeDatasetId(alias), entry);
    }
  }
  return index;
}

export function resolveLocalDatasets(
  deps: Dependency[],
  catalogOrPath?: LoadedDatasetCatalog | string,
): LocalDatasetResolution {
  const catalog =
    typeof catalogOrPath === "string" || catalogOrPath === undefined
      ? loadDatasetCatalog(catalogOrPath)
      : catalogOrPath;

  const index = buildLookupIndex(catalog.entries);
  const publicDeps = deps.filter((d) => d.kind === "public_dataset");
  const privateDeps = deps.filter((d) => d.kind === "private_data");

  const hits: DatasetHit[] = [];
  const missing: DatasetMiss[] = [];
  const envMap: Record<string, string> = {};
  let savedDownloadGb = 0;

  for (const dep of publicDeps) {
    const key = normalizeDatasetId(dep.id);
    const entry = index.get(key);
    if (!entry) {
      missing.push({
        id: dep.id,
        version: dep.version,
        ...(dep.sizeGb !== undefined ? { sizeGb: dep.sizeGb } : {}),
        sizeLabel: dep.sizeLabel,
        reason: "unmapped",
      });
      continue;
    }

    if (!fs.existsSync(entry.path)) {
      missing.push({
        id: dep.id,
        version: dep.version,
        ...(dep.sizeGb !== undefined ? { sizeGb: dep.sizeGb } : {}),
        sizeLabel: dep.sizeLabel,
        reason: "path_not_found",
        configuredPath: entry.path,
      });
      continue;
    }

    const canonicalEnvVar = toDatasetEnvVarName(dep.id);
    envMap[canonicalEnvVar] = entry.path;

    const declaredEnvVar = dep.envVar?.trim();
    if (declaredEnvVar && /^[A-Za-z_][A-Za-z0-9_]*$/.test(declaredEnvVar)) {
      envMap[declaredEnvVar] = entry.path;
    }

    if (typeof dep.sizeGb === "number" && Number.isFinite(dep.sizeGb) && dep.sizeGb > 0) {
      savedDownloadGb += dep.sizeGb;
    }

    hits.push({
      id: dep.id,
      version: dep.version,
      ...(dep.sizeGb !== undefined ? { sizeGb: dep.sizeGb } : {}),
      sizeLabel: dep.sizeLabel,
      localPath: entry.path,
      canonicalEnvVar,
      ...(declaredEnvVar ? { declaredEnvVar } : {}),
      ...(entry.note ? { note: entry.note } : {}),
    });
  }

  savedDownloadGb = Math.round(savedDownloadGb * 10) / 10;
  const savedDownloadBytes = Math.round(savedDownloadGb * BYTES_PER_GB);

  let summary: string;
  if (publicDeps.length === 0) {
    summary = "无公共数据集依赖";
  } else if (hits.length === publicDeps.length) {
    const savedText = savedDownloadGb > 0 ? `，预计免下载约 ${savedDownloadGb} GB` : "";
    summary = `全部 ${publicDeps.length} 项公共数据集命中本地缓存${savedText}`;
  } else if (hits.length > 0) {
    const savedText = savedDownloadGb > 0 ? `（预计免下载约 ${savedDownloadGb} GB）` : "";
    summary = `命中 ${hits.length}/${publicDeps.length} 项公共数据集缓存${savedText}，缺失：${missing.map((m) => m.id).join(", ")}`;
  } else if (!catalog.exists) {
    summary = `未找到本地缓存映射文件 ${catalog.filePath}，${publicDeps.length} 项公共数据集均未映射`;
  } else {
    summary = `${publicDeps.length} 项公共数据集均未命中本地缓存：${missing.map((m) => m.id).join(", ")}`;
  }

  return {
    catalogPath: catalog.filePath,
    catalogExists: catalog.exists,
    publicTotal: publicDeps.length,
    privateTotal: privateDeps.length,
    hits,
    missing,
    envMap,
    savedDownloadGb,
    savedDownloadBytes,
    summary,
  };
}
