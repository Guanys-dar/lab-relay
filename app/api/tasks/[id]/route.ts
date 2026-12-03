import { authenticatedUser, json, apiError } from "../../_shared";
import { getTask, getEvents } from "../../_store";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await authenticatedUser();
    const { id } = await context.params;
    const task = await getTask(id);
    return json({ task, events: await getEvents(id), user });
  } catch (error) { return apiError(error); }
}
