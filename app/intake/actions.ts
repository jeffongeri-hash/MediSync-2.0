"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { workspaceAccess } from "@/intake/access";
import { importBulkExport, BulkExportError } from "@/ingest/bulk-export";
import { acceptUpload } from "@/intake/store";
import { isUploadError, UPLOAD_FORMATS } from "@/intake/validate";
import { RULES } from "@/security/ratelimit";
import { allows, Role, RoleError } from "@/security/roles";
import { limitAction } from "@/smart/next";

const back = (q: Record<string, string>) => `/intake?${new URLSearchParams(q)}`;

export async function uploadRecord(formData: FormData) {
  const access = await workspaceAccess();
  if (!access) redirect(back({ error: "launch" }));
  if (!allows(access.role, Role.PROVIDER))
    redirect(back({ error: "role", detail: new RoleError(Role.PROVIDER, access.role).message }));
  const wait = await limitAction(RULES.ingest, access.session);
  if (wait !== null) redirect(back({ error: "rate", retry: String(wait) }));

  const format = z.enum(UPLOAD_FORMATS).safeParse(formData.get("format"));
  const file = formData.get("file");
  if (!format.success) redirect(back({ error: "format" }));
  if (!(file instanceof File) || file.size === 0) redirect(back({ error: "empty" }));
  if (file.size > 8 * 1024 * 1024) redirect(back({ error: "size" }));

  const result = await acceptUpload(getDb(), {
    filename: file.name,
    format: format.data,
    bytes: Buffer.from(await file.arrayBuffer()),
    actor: access.actor,
  });
  if (!result.ok) {
    const reason = isUploadError(result.reason) ? result.reason : "none";
    redirect(back({ error: reason }));
  }
  revalidatePath("/intake");
  revalidatePath("/review");
  redirect(back({ source: result.sourceRecordId, again: result.created ? "0" : "1" }));
}

export async function pullBulkExport(formData: FormData) {
  const access = await workspaceAccess();
  if (!access) redirect(back({ error: "launch" }));
  if (!allows(access.role, Role.PROVIDER))
    redirect(back({ error: "role", detail: new RoleError(Role.PROVIDER, access.role).message }));
  const wait = await limitAction(RULES.bulkExport, access.session);
  if (wait !== null) redirect(back({ error: "rate", retry: String(wait) }));
  const baseUrl = formData.get("baseUrl");
  if (typeof baseUrl !== "string" || baseUrl.trim() === "") redirect(back({ error: "bulk" }));
  try {
    const result = await importBulkExport(getDb(), { baseUrl: baseUrl.trim(), actor: access.actor });
    revalidatePath("/intake");
    redirect(back({ bulk: String(result.files) }));
  } catch (err) {
    if (err instanceof BulkExportError) redirect(back({ error: "bulk" }));
    throw err;
  }
}
