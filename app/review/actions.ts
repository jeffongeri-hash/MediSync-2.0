"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { workspaceAccess } from "@/intake/access";
import { closeIssueAs, IssueActionError } from "@/intake/store";
import { RULES } from "@/security/ratelimit";
import { RoleError } from "@/security/roles";
import { limitAction } from "@/smart/next";

const back = (severity: string | undefined, q: Record<string, string>) => {
  const params = new URLSearchParams(q);
  if (severity) params.set("severity", severity);
  const s = params.toString();
  return s ? `/review?${s}` : "/review";
};

export async function closeReviewItem(formData: FormData) {
  const severity = z.enum(["ERROR", "WARNING", "INFO"]).safeParse(formData.get("severity"));
  const keep = severity.success ? severity.data : undefined;
  const access = await workspaceAccess();
  if (!access) redirect(back(keep, { error: "launch" }));
  const wait = await limitAction(RULES.review, access.session);
  if (wait !== null) redirect(back(keep, { error: "rate", retry: String(wait) }));

  const parsed = z
    .object({
      issueId: z.uuid(),
      status: z.enum(["RESOLVED", "IGNORED"]),
    })
    .safeParse({ issueId: formData.get("issueId"), status: formData.get("status") });
  if (!parsed.success) redirect(back(keep, { error: "bad" }));
  try {
    await closeIssueAs(getDb(), access, parsed.data);
  } catch (err) {
    if (err instanceof RoleError) redirect(back(keep, { error: "role", detail: err.message }));
    if (err instanceof IssueActionError) redirect(back(keep, { error: "closed" }));
    throw err;
  }
  revalidatePath("/review");
  redirect(back(keep, { closed: parsed.data.issueId }));
}
