import { requireStaffPermission } from "@/lib/security/staff-rbac";
import { downloadSupportAttachment, uploadSupportAttachment } from "@/lib/support/attachments";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requireStaffPermission("support:read");
  return "error" in auth ? auth.error : downloadSupportAttachment(request, auth.session);
}
export async function POST(request: Request) {
  const auth = await requireStaffPermission("support:write");
  return "error" in auth ? auth.error : uploadSupportAttachment(request, auth.session);
}
