import { getNotifications, patchNotifications } from "@/lib/notifications/api";
// Existing middleware confines /api/admin to the configured Staff host and gate.
export const dynamic = "force-dynamic";
export const GET = (request: Request) => getNotifications(request, true);
export const PATCH = (request: Request) => patchNotifications(request, true);
