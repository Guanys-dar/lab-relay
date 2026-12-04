import { json, apiError } from "../../_shared";
import { optionalIdentity } from "@/lib/identity-store";
import { getTask, getEvents } from "../../_store";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await optionalIdentity(request);
    const { id } = await context.params;
    const task = await getTask(id);
    return json({ task, events: await getEvents(id), user });
  } catch (error) { return apiError(error); }
}
