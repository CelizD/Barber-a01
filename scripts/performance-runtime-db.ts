import pg from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { localPerformanceDatabase, summarizeTimings } from "./performance-baseline-utils";

async function main() {
  const connectionString = localPerformanceDatabase(process.env.DATABASE_URL, process.env.PERF_LOCAL_CONFIRM);
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL statement_timeout='60s'");
    const { rows: [tenant] } = await c.query("INSERT INTO tenants(slug,name) VALUES($1,'Runtime fixture') RETURNING id", ["perf-runtime-"+randomUUID()]);
    const { rows: [user] } = await c.query("INSERT INTO users(tenant_id,email,password_hash,full_name,role) VALUES($1,$2,'unused','Fixture','OWNER') RETURNING id", [tenant.id, randomUUID()+"@example.invalid"]);
    const jti = randomUUID();
    await c.query("INSERT INTO user_sessions(jti,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [jti,user.id]);
    const { rows: [barber] } = await c.query("INSERT INTO barbers(tenant_id,display_name) VALUES($1,'Fixture') RETURNING id", [tenant.id]);
    const legacy = async () => {
      const record = await c.query("SELECT expires_at,session_kind,parent_jti,last_seen_at,proof_hash FROM user_sessions WHERE jti=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now() LIMIT 1", [jti,user.id]);
      const revoked = await c.query("SELECT jti FROM revoked_sessions WHERE jti=$1 LIMIT 1", [jti]);
      const identity = await c.query("SELECT u.role,u.email,u.tenant_id,u.is_active,u.totp_enabled,t.status AS tenant_status FROM users u LEFT JOIN tenants t ON t.id=u.tenant_id WHERE u.id=$1 LIMIT 1", [user.id]);
      if (!record.rowCount || revoked.rowCount || !identity.rowCount) throw Error("Unexpected fixture");
    };
    const joined = async () => {
      const result = await c.query(`SELECT s.expires_at,s.session_kind,s.parent_jti,s.last_seen_at,s.proof_hash,r.jti AS revoked_jti,u.role,u.email,u.tenant_id,u.is_active,u.totp_enabled,t.status AS tenant_status
        FROM user_sessions s INNER JOIN users u ON s.user_id=u.id LEFT JOIN tenants t ON u.tenant_id=t.id LEFT JOIN revoked_sessions r ON r.jti=s.jti
        WHERE s.jti=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() LIMIT 1`, [jti,user.id]);
      if (result.rowCount !== 1 || result.rows[0].revoked_jti !== null) throw Error("Unexpected fixture");
    };
    async function timing(fn: () => Promise<void>) {
      await fn();
      const samples: number[] = [];
      for(let i=0;i<50;i++) {const start=performance.now();await fn();samples.push(performance.now()-start);}
      return summarizeTimings(samples);
    }
    // Alternate independently generated, incompressible fixture text; never publish/render it.
    for(let i=0;i<30;i++) await c.query("INSERT INTO barber_portfolio_items(tenant_id,barber_id,title,image_url) VALUES($1,$2,$3,$4)",
      [tenant.id,barber.id,"Fixture "+i,"data:image/jpeg;base64,"+randomBytes(75_000).toString("base64")]);
    const portfolio = await c.query(`SELECT p.id,p.barber_id,b.display_name,b.specialty,p.service_id,s.name,p.title,p.caption,p.image_url,p.style_tag,p.is_featured,p.created_at
      FROM barber_portfolio_items p JOIN barbers b ON b.id=p.barber_id AND b.tenant_id=p.tenant_id
      LEFT JOIN services s ON s.id=p.service_id AND s.tenant_id=p.tenant_id
      WHERE p.tenant_id=$1 ORDER BY p.is_featured DESC,p.created_at DESC LIMIT 120`,[tenant.id]);
    console.log(JSON.stringify({
      legacySession: {queriesPerRead:3,...await timing(legacy)},
      joinedSession: {queriesPerRead:1,...await timing(joined)},
      portfolio: {oldInitialRows:portfolio.rowCount,oldInitialJsonBytes:Buffer.byteLength(JSON.stringify(portfolio.rows)),newInitialRows:0,newInitialJsonBytes:0},
    },null,2));
  } finally { await c.query("ROLLBACK"); await c.end(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
