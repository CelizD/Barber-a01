import { observeRoute } from "@/lib/observability/route";
import { getNotifications, patchNotifications } from "@/lib/notifications/api";
// Existing middleware confines /api/admin to the configured Staff host and gate.
export const dynamic = "force-dynamic";
export const GET = observeRoute("GET /api/admin/notifications", (request: Request) => getNotifications(request, true));
export const PATCH = observeRoute("PATCH /api/admin/notifications", (request: Request) => patchNotifications(request, true));
