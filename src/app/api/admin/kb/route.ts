import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { saasKbArticles } from "@/db/schema";
import { requireStaffPermission } from "@/lib/security/staff-rbac";

const createSchema = z.object({
  title: z.string().min(3).max(180),
  slug: z.string().min(3).max(120).regex(/^[a-z0-9-]+$/),
  category: z.string().min(2).max(64).default("Primeros pasos"),
  content: z.string().min(10).max(12000),
  isPublished: z.boolean().default(true),
});

const patchSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(3).max(180).optional(),
  category: z.string().min(2).max(64).optional(),
  content: z.string().min(10).max(12000).optional(),
  isPublished: z.boolean().optional(),
});

export async function GET() {
  const auth = await requireStaffPermission("overview:read");
  if ("error" in auth) return auth.error;

  const articles = await db
    .select()
    .from(saasKbArticles)
    .orderBy(desc(saasKbArticles.updatedAt));

  return NextResponse.json({
    articles: articles.map((a) => ({
      ...a,
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const auth = await requireStaffPermission("announcements:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos del artículo inválidos" }, { status: 400 });
  }

  const [created] = await db
    .insert(saasKbArticles)
    .values({
      title: parsed.data.title.trim(),
      slug: parsed.data.slug.trim().toLowerCase(),
      category: parsed.data.category.trim(),
      content: parsed.data.content.trim(),
      isPublished: parsed.data.isPublished,
      createdByUserId: auth.session.sub,
    })
    .returning();

  return NextResponse.json({ ok: true, article: created }, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = await requireStaffPermission("announcements:write");
  if ("error" in auth) return auth.error;

  const body = await request.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  await db
    .update(saasKbArticles)
    .set({
      ...(parsed.data.title ? { title: parsed.data.title.trim() } : {}),
      ...(parsed.data.category ? { category: parsed.data.category.trim() } : {}),
      ...(parsed.data.content ? { content: parsed.data.content.trim() } : {}),
      ...(parsed.data.isPublished !== undefined ? { isPublished: parsed.data.isPublished } : {}),
      updatedAt: new Date(),
    })
    .where(eq(saasKbArticles.id, parsed.data.id));

  return NextResponse.json({ ok: true });
}
