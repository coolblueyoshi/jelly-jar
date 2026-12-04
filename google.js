// Verifies a Google Sign-In ID token (RS256 JWT) without any library, using the Web Crypto API.
const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
const dec = u8 => new TextDecoder().decode(u8);

let cache = { at: 0, jwks: null };
export async function fetchGoogleJwks(url = 'https://www.googleapis.com/oauth2/v3/certs') {
  if (cache.jwks && Date.now() - cache.at < 3600e3) return cache.jwks;
  const r = await fetch(url);
  if (!r.ok) throw new Error('Could not fetch Google keys');
  cache = { at: Date.now(), jwks: await r.json() };
  return cache.jwks;
}

export async function verifyGoogleToken(token, clientId, getJwks, now = Date.now()) {
  if (typeof token !== 'string' || token.split('.').length !== 3) throw new Error('Malformed token');
  const [h, p, s] = token.split('.');
  const header = JSON.parse(dec(b64u(h)));
  const payload = JSON.parse(dec(b64u(p)));
  if (header.alg !== 'RS256') throw new Error('Unexpected algorithm');
  const jwk = ((await getJwks()).keys || []).find(k => k.kid === header.kid);
  if (!jwk) throw new Error('Unknown signing key');
  const key = await crypto.subtle.importKey('jwk', { ...jwk, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), new TextEncoder().encode(h + '.' + p));
  if (!ok) throw new Error('Bad signature');
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') throw new Error('Wrong issuer');
  if (!clientId || payload.aud !== clientId) throw new Error('Wrong audience');
  if (!payload.exp || payload.exp * 1000 < now) throw new Error('Token expired');
  if (!payload.sub) throw new Error('No subject');
  return { sub: String(payload.sub) };
}
