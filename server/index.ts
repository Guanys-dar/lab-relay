import { createAppServer } from "./app";
import { closeDatabase, openDatabase } from "./db";
import { seedDemoData } from "./seed";

const port = Number(process.env.PORT ?? "8787");
const host = process.env.HOST ?? "127.0.0.1";
const dbPath = process.env.RELAY_DB_PATH ?? "./data/lab-relay.sqlite";
const publicUrl = process.env.RELAY_PUBLIC_URL || undefined;
const shouldSeedDemo = process.env.RELAY_SEED_DEMO === "1";

const db = openDatabase(dbPath);

if (shouldSeedDemo) {
  const result = await seedDemoData(db);
  if (result.seeded) {
    console.log(
      `[lab-relay] RELAY_SEED_DEMO=1: 已填充 ${result.users} 位成员、${result.gpus} 台 GPU 档案与 ${result.quests} 条委托（演示密码 demo1234）`,
    );
  }
}

const app = createAppServer({ db, publicUrl });
const bound = await app.listen(port, host);
console.log(`[lab-relay] 控制面服务已启动：${bound.url}（DB: ${dbPath}，MCP: ${bound.url}/mcp）`);

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[lab-relay] 收到 ${signal}，正在安全停止服务并执行 SQLite checkpoint...`);
  try {
    await app.close();
    closeDatabase(db);
  } finally {
    process.exit(0);
  }
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
