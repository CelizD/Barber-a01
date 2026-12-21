import { NextResponse } from "next/server";

const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#101014"/><path d="M18 15h8l10 17 10-17h8L40 37l14 12h-9L32 38 19 49h-9l18-12L18 15z" fill="#d4b06a"/></svg>`;

export function GET() {
  return new NextResponse(icon, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}
