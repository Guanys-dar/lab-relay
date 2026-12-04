import { apiError, body, json } from "../_shared";
import { assertSameOrigin } from "@/lib/task-domain";
import { IdentityError, sessionCookie, validateDisplayName } from "@/lib/identity";
import { optionalIdentity, createIdentity, revokeIdentitySession, limitIdentityAttempt } from "@/lib/identity-store";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try { return json({ user: await optionalIdentity(request) }); }
  catch (error) { return apiError(error); }
}
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    if (await optionalIdentity(request)) throw new IdentityError("已有使用中的身份，请先退出后再创建。", 409);
    await limitIdentityAttempt(request, "create");
    const input = await body(request);
    const displayName = validateDisplayName(input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>).displayName : undefined);
    const { user, recoveryCode, sessionToken } = await createIdentity(displayName);
    const response = json({ user, recoveryCode }, 201);
    response.headers.set("Set-Cookie", sessionCookie(request, sessionToken));
    return response;
  } catch (error) { return apiError(error); }
}
export async function DELETE(request: Request) {
  try {
    assertSameOrigin(request);
    await revokeIdentitySession(request);
    const response = json({ user: null });
    response.headers.set("Set-Cookie", sessionCookie(request, "", true));
    return response;
  } catch (error) { return apiError(error); }
}
