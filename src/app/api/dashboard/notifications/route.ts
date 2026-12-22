import { getNotifications, patchNotifications } from "@/lib/notifications/api";
export const dynamic = "force-dynamic";
export const GET = (request: Request) => getNotifications(request, false);
export const PATCH = (request: Request) => patchNotifications(request, false);
