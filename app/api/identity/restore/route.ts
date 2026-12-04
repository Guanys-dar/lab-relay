import { apiError, body, json } from "../../_shared";
import { assertSameOrigin } from "@/lib/task-domain";
import { IdentityError, sessionCookie, validateRecoveryCode } from "@/lib/identity";
import { optionalIdentity, restoreIdentity, limitIdentityAttempt } from "@/lib/identity-store";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    if (await optionalIdentity(request)) throw new IdentityError("已有使用中的身份，请先退出后再恢复其他身份。", 409);
    await limitIdentityAttempt(request, "restore");
    const input = await body(request);
    const code = validateRecoveryCode(input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>).recoveryCode : undefined);
    const { user, sessionToken } = await restoreIdentity(code);
    const response = json({ user });
    response.headers.set("Set-Cookie", sessionCookie(request, sessionToken));
    return response;
  } catch (error) { return apiError(error); }
}
