import { observeRoute } from "@/lib/observability/route";
import { getNotifications, patchNotifications } from "@/lib/notifications/api";
export const dynamic = "force-dynamic";
export const GET = observeRoute("GET /api/dashboard/notifications", (request: Request) => getNotifications(request, false));
export const PATCH = observeRoute("PATCH /api/dashboard/notifications", (request: Request) => patchNotifications(request, false));
