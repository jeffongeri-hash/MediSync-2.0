// Who is using the upload and review screens. A live SMART launch wins. Demo mode, with no launch, is the
// demo provider. Otherwise nobody: the page asks them to launch from the EHR.
import { cookies } from "next/headers";
import { getDb } from "@/db";
import { DEMO_COOKIE, demoIdentity, userOf, type Access } from "@/security/access";
import { demoMode } from "@/security/roles";
import { currentSession } from "@/smart/next";

export async function workspaceAccess(): Promise<Access | null> {
  const session = await currentSession();
  const user = await userOf(getDb(), session);
  if (user) return user;
  if (!demoMode()) return null;
  const jar = await cookies();
  return { ...demoIdentity(jar.get(DEMO_COOKIE)?.value), session: null };
}
