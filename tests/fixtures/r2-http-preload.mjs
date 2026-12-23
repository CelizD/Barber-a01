// Test-only fetch transport. Refuse any non-fixture R2 host and never call real R2.
export function installR2FixtureFetch(endpoint) {
  const target = new URL(endpoint);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1') throw Error('FIXTURE_LOOPBACK_REQUIRED');
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'fixture.r2.cloudflarestorage.com' || url.protocol !== 'https:') throw Error('FIXTURE_HOST_REQUIRED');
    const headers = new Headers(init?.headers);
    headers.set('x-fixture-original-host',url.hostname);
    return original(new URL(url.pathname+url.search,target), {...init,headers});
  };
  return () => {globalThis.fetch=original;};
}
if (process.env.BACKUP_R2_FIXTURE_ENDPOINT) installR2FixtureFetch(process.env.BACKUP_R2_FIXTURE_ENDPOINT);
