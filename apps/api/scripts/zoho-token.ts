/**
 * Zoho Books OAuth helper (Self Client, India data center by default). Run it yourself; it prints secrets.
 *
 *   npm run zoho:token -w apps/api -- --code <grant code>
 *     Exchanges the grant code from https://api-console.zoho.in (Self Client → Generate Code, scope
 *     ZohoBooks.fullaccess.all) for a refresh token, prints it once, and lists your Zoho Books organizations so
 *     you can fill ZOHO_REFRESH_TOKEN and ZOHO_ORG_ID in .env. The code is valid for a few minutes and only once.
 *
 *   npm run zoho:token -w apps/api -- --check
 *     Uses ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET and ZOHO_REFRESH_TOKEN from .env to get an access token and checks
 *     that ZOHO_ORG_ID is one of your organizations. Writes nothing.
 *
 * Needs ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET in .env (ZOHO_DC defaults to "in"). The app itself refreshes and
 * caches access tokens (services/zoho/real.ts); this script is only for the one-time setup and checks.
 */

const dc = process.env.ZOHO_DC || 'in';
const accounts = `https://accounts.zoho.${dc}`;
const api = `https://www.zohoapis.${dc}/books/v3`;

const HINTS: Record<string, string> = {
  invalid_code: 'The grant code expired (it lasts a few minutes) or was already used. Generate a new one in the API console and run again.',
  invalid_client: 'ZOHO_CLIENT_ID or ZOHO_CLIENT_SECRET is wrong, or the client belongs to another data center (ZOHO_DC).',
  invalid_client_secret: 'ZOHO_CLIENT_SECRET is wrong.',
  invalid_redirect_uri: 'Use a Self Client: its grant code needs no redirect URI.',
  access_denied: 'Zoho refused the request; check the scope (ZohoBooks.fullaccess.all) and that the client is enabled.',
};

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing ${name} in .env.`);
    process.exit(2);
  }
  return v;
}

async function token(params: Record<string, string>) {
  const res = await fetch(`${accounts}/oauth/v2/token`, { method: 'POST', body: new URLSearchParams(params), signal: AbortSignal.timeout(20_000) });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; api_domain?: string; error?: string };
  if (!res.ok || body.error || !body.access_token) {
    const err = body.error ?? `HTTP ${res.status}`;
    console.error(`Zoho refused: ${err}. ${HINTS[err] ?? ''}`.trim());
    process.exit(1);
  }
  return body;
}

async function organizations(accessToken: string) {
  const res = await fetch(`${api}/organizations`, { headers: { Authorization: `Zoho-oauthtoken ${accessToken}` }, signal: AbortSignal.timeout(20_000) });
  const body = (await res.json().catch(() => ({}))) as { code?: number; message?: string; organizations?: { organization_id: string; name: string; gst_no?: string; is_registered_for_gst?: boolean; country?: string; currency_code?: string }[] };
  if (!res.ok || (body.code !== undefined && body.code !== 0)) {
    console.error(`Could not list organizations: ${body.message ?? `HTTP ${res.status}`}`);
    process.exit(1);
  }
  return body.organizations ?? [];
}

function printOrgs(orgs: Awaited<ReturnType<typeof organizations>>) {
  if (orgs.length === 0) return console.log('No Zoho Books organization on this login. Create one at books.zoho.in first.');
  console.log('\nYour Zoho Books organizations (ZOHO_ORG_ID = organization_id):');
  for (const o of orgs) console.log(`  ${o.organization_id}  ${o.name}  ${o.country ?? ''} ${o.currency_code ?? ''}  GST: ${o.gst_no || (o.is_registered_for_gst ? 'registered' : 'not set')}`);
}

async function main() {
  const args = process.argv.slice(2);
  const clientId = need('ZOHO_CLIENT_ID');
  const clientSecret = need('ZOHO_CLIENT_SECRET');

  if (args[0] === '--code' && args[1]) {
    const t = await token({ grant_type: 'authorization_code', code: args[1], client_id: clientId, client_secret: clientSecret });
    if (!t.refresh_token) {
      console.error('Zoho returned no refresh token. Generate the code again (Self Client) and run once more.');
      process.exit(1);
    }
    console.log(`Data center: ${dc}  •  scope: ${t.scope ?? '-'}  •  api domain: ${t.api_domain ?? '-'}`);
    console.log('\nPut this in .env (it is shown only now; keep it secret, never commit it):\n');
    console.log(`ZOHO_REFRESH_TOKEN=${t.refresh_token}`);
    printOrgs(await organizations(t.access_token!));
    console.log('\nThen set ZOHO_ORG_ID, ZOHO_MODE=test and restart the API. Check with: npm run zoho:token -w apps/api -- --check');
    return;
  }

  if (args[0] === '--check') {
    const refresh = need('ZOHO_REFRESH_TOKEN');
    const t = await token({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId, client_secret: clientSecret });
    console.log(`Refresh token OK (data center ${dc}); access token valid for ${Math.round((t.expires_in ?? 3600) / 60)} min.`);
    const orgs = await organizations(t.access_token!);
    printOrgs(orgs);
    const orgId = process.env.ZOHO_ORG_ID;
    if (!orgId) console.log('\nZOHO_ORG_ID is not set yet.');
    else if (orgs.some((o) => o.organization_id === orgId)) console.log(`\nZOHO_ORG_ID ${orgId} is one of them. ZOHO_MODE is "${process.env.ZOHO_MODE ?? 'mock'}".`);
    else {
      console.error(`\nZOHO_ORG_ID ${orgId} is not one of your organizations.`);
      process.exit(1);
    }
    return;
  }

  console.error('Usage: npm run zoho:token -w apps/api -- --code <grant code>   |   -- --check');
  process.exit(2);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
