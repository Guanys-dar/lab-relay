import { authenticatedUser, body, json, apiError } from "../../../_shared";
import { limitTaskMutation } from "@/lib/identity-store";
import { actOnTask } from "../../../_store";
import { validateActionInput, assertSameOrigin } from "@/lib/task-domain";
export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await authenticatedUser(request);
    assertSameOrigin(request);
    await limitTaskMutation(user, "action");
    const { id } = await context.params;
    return json({ task: await actOnTask(id, user, validateActionInput(await body(request))) });
  } catch (error) { return apiError(error); }
}
