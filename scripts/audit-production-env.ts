import { auditProductionEnv } from "./production-env-audit";

const results = auditProductionEnv(process.env);
console.log("Environment snapshot only; not an authenticated Vercel inspection.");
console.table(results);
if (results.some((row) => row.status === "BLOCK" || row.status === "MISSING")) process.exitCode = 1;
else if (results.some((row) => row.status === "REVIEW")) process.exitCode = 2;
