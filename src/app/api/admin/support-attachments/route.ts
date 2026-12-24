import { observeRoute } from "@/lib/observability/route";
import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { downloadSupportAttachment, uploadSupportAttachment } from "@/lib/support/attachments";
export const dynamic = "force-dynamic";
async function handleGET(request: Request) {
  const auth = await requireStaffPermission("support:read");
  return "error" in auth ? auth.error : downloadSupportAttachment(request, auth.session);
}
async function handlePOST(request: Request) {
  const auth = await requireStaffPermission("support:write");
  return "error" in auth ? auth.error : uploadSupportAttachment(request, auth.session);
}

export const GET = observeRoute("GET /api/admin/support-attachments", handleGET);

export const POST = observeRoute("POST /api/admin/support-attachments", handlePOST);
