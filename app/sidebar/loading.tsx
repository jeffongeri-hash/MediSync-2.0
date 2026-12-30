import { demoMode } from "@/security/roles";
import { WorkspaceLoading } from "../demo/workspace-loading";

export default function Loading() {
  if (!demoMode()) return null;
  return <WorkspaceLoading />;
}
