import { requireRole } from "@/lib/auth/session";
import { downloadSupportAttachment, uploadSupportAttachment } from "@/lib/support/attachments";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requireRole(["OWNER"]);
  return "error" in auth ? auth.error : downloadSupportAttachment(request, auth.session);
}
export async function POST(request: Request) {
  const auth = await requireRole(["OWNER"]);
  return "error" in auth ? auth.error : uploadSupportAttachment(request, auth.session);
}
