import { authenticatedUser, body, json, apiError } from "../_shared";
import { optionalIdentity, limitTaskMutation } from "@/lib/identity-store";
import { listTasks, createTask } from "../_store";
import { validateTaskInput, assertSameOrigin } from "@/lib/task-domain";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try { const user = await optionalIdentity(request); return json({ tasks: await listTasks(), user }); }
  catch (error) { return apiError(error); }
}
export async function POST(request: Request) {
  try {
    const user = await authenticatedUser(request);
    assertSameOrigin(request);
    await limitTaskMutation(user, "create");
    return json({ task: await createTask(validateTaskInput(await body(request)), user) }, 201);
  } catch (error) { return apiError(error); }
}
