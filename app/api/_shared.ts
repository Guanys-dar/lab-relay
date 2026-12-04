import { optionalIdentity } from "@/lib/identity-store";
import { IdentityError } from "@/lib/identity";
import { TaskError, type UserIdentity } from "@/lib/task-domain";

export function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
export async function authenticatedUser(request: Request): Promise<UserIdentity> {
  const user = await optionalIdentity(request);
  if (!user) throw new TaskError("请先创建或恢复身份，再操作实验。", 401);
  return user;
}
export async function body(request: Request): Promise<unknown> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new TaskError("请求内容必须是 JSON。", 415);
  if (Number(request.headers.get("content-length")) > 65536) throw new TaskError("提交内容过长。", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new TaskError("请提交任务信息。");
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) { await reader.cancel(); throw new TaskError("提交内容过长。", 413); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) { if (error instanceof TaskError) throw error; throw new TaskError("无法读取提交内容，请检查后重试。"); }
}
export function apiError(error: unknown): Response {
  if (error instanceof TaskError || error instanceof IdentityError) return json({ error: error.message }, error.status);
  // Never log raw database errors: query bindings may contain credentials.
  console.error("Task API error", error instanceof Error ? error.name : "Unknown error");
  return json({ error: "服务暂时不可用，请稍后重试。" }, 500);
}
