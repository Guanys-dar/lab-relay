import { desc, eq, asc } from "drizzle-orm";
import { getDb } from "@/db";
import { tasks, taskEvents } from "@/db/schema";
import { TaskError, transitionTask, ACTION_LABELS, type Task, type TaskInput, type UserIdentity, type ActionInput } from "@/lib/task-domain";
import { UPDATE_TASK_SQL, INSERT_EVENT_SQL } from "./_mutation";

type TaskRow = typeof tasks.$inferSelect;
function publicTask(row: TaskRow): Task {
  const { version: _version, mutationId: _mutation, ...task } = row;
  return task as Task;
}
async function taskRow(id: string) {
  const [row] = await getDb().select().from(tasks).where(eq(tasks.id, id)).limit(1);
  if (!row) throw new TaskError("任务不存在。", 404);
  return row;
}
export async function listTasks() {
  const rows = await getDb().select().from(tasks).orderBy(desc(tasks.createdAt)).limit(200);
  return rows.map(publicTask);
}
export async function getTask(id: string) { return publicTask(await taskRow(id)); }
export async function getEvents(id: string) {
  const rows = await getDb().select().from(taskEvents).where(eq(taskEvents.taskId, id)).orderBy(asc(taskEvents.taskVersion), asc(taskEvents.createdAt), asc(taskEvents.id));
  return rows.map(({ taskVersion: _taskVersion, ...event }) => event);
}
export async function createTask(input: TaskInput, user: UserIdentity) {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const task = {
    ...input, id, ownerId: user.userId, ownerName: user.displayName,
    assigneeId: null, assigneeName: null, status: "open", createdAt: now, updatedAt: now,
    resultUrl: null, resultNote: null, version: 0, mutationId: crypto.randomUUID(),
  };
  const db = getDb();
  await db.batch([
    db.insert(tasks).values(task),
    db.insert(taskEvents).values({ id: crypto.randomUUID(), taskId: id, actorName: user.displayName, type: "create", body: ACTION_LABELS.create, createdAt: now, taskVersion: 0 }),
  ]);
  return publicTask(task);
}
export async function actOnTask(id: string, user: UserIdentity, input: ActionInput) {
  const original = await taskRow(id);
  const patch = transitionTask(publicTask(original), user, input);
  const now = new Date().toISOString();
  const mutationId = crypto.randomUUID();
  const client = getDb().$client;
  const results = await client.batch([
    client.prepare(UPDATE_TASK_SQL).bind(patch.status, patch.assigneeId, patch.assigneeName, patch.resultUrl, patch.resultNote, now, mutationId, id, original.version),
    client.prepare(INSERT_EVENT_SQL).bind(crypto.randomUUID(), id, user.displayName, input.action, input.note || ACTION_LABELS[input.action], now, original.version + 1, id, mutationId),
  ]);
  if (results[0].meta.changes !== 1) throw new TaskError("任务刚被其他人更新，请刷新后重试。", 409);
  return getTask(id);
}
