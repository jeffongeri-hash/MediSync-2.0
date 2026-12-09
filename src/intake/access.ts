// Who is using the upload and review screens. A live SMART launch wins. Demo mode, with no launch, is the
// demo provider. Otherwise nobody: the page asks them to launch from the EHR.
import { getDb } from "@/db";
import { DEMO_ACTOR, userOf, type Access } from "@/security/access";
import { demoMode, Role } from "@/security/roles";
import { currentSession } from "@/smart/next";

export async function workspaceAccess(): Promise<Access | null> {
  const session = await currentSession();
  const user = await userOf(getDb(), session);
  if (user) return user;
  if (demoMode()) return { actor: DEMO_ACTOR, role: Role.PROVIDER, session: null };
  return null;
}
