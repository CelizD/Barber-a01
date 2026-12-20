import { describe, expect, it } from "vitest";
import { GET as healthGet } from "@/app/api/health/route";

describe("Health Check Endpoint", () => {
  it("returns 200 OK with connected PostgreSQL status", async () => {
    const res = await healthGet();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.db).toBe("connected");
    expect(body.service).toBe("vorantheus-barber");
  });
});
