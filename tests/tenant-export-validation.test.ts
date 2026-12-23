import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("passes tenant export recovery preflight tests without database writes", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ["--test", "--test-reporter=tap", "scripts/validate-tenant-export.test.mjs"]);
  expect(stdout).toContain("# fail 0");
});
