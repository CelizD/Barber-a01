import { observeRoute } from "@/lib/observability/route";
import { requireRole } from "@/lib/auth/session";
import { downloadSupportAttachment, uploadSupportAttachment } from "@/lib/support/attachments";
export const dynamic = "force-dynamic";
async function handleGET(request: Request) {
  const auth = await requireRole(["OWNER"]);
  return "error" in auth ? auth.error : downloadSupportAttachment(request, auth.session);
}
async function handlePOST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  return "error" in auth ? auth.error : uploadSupportAttachment(request, auth.session);
}

export const GET = observeRoute("GET /api/support/attachments", handleGET);

export const POST = observeRoute("POST /api/support/attachments", handlePOST);
