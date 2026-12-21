// ponytail: Yahoo-only CORS relay, replacing corsproxy.io (which now requires a paid API key).
// Only Yahoo Finance hosts are allowed so this can't be used as an open proxy.
// Deployed with --no-verify-jwt because the app uses a publishable key, not a JWT.
const ALLOWED_HOSTS = new Set(['query1.finance.yahoo.com', 'query2.finance.yahoo.com']);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

    let target: URL;
    try {
        target = new URL(new URL(req.url).searchParams.get('url') ?? '');
    } catch {
        return new Response('Missing or invalid url', { status: 400, headers: CORS });
    }
    if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname)) {
        return new Response('Only Yahoo Finance URLs are allowed', { status: 403, headers: CORS });
    }

    const res = await fetch(target, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    return new Response(res.body, {
        status: res.status,
        headers: {
            ...CORS,
            'Content-Type': res.headers.get('Content-Type') ?? 'application/json',
            // Browser reuses a price for 60s, so quick re-renders/refreshes don't hit Yahoo again.
            'Cache-Control': 'public, max-age=60',
        },
    });
});
