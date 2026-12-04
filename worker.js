// JellyJar API. Runs on Cloudflare Workers with D1 (database) and R2 (jar images).
import { verifyGoogleToken, fetchGoogleJwks } from './google.js';
const MAX_GUESSES = 5;
const MAX_NUMBER = 30000;
const WIN_PCT = 1;          // within 1% of the real count wins
const BOARD_SIZE = 150;

const etDay = (d = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d); // YYYY-MM-DD

function msUntilEtMidnight() {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date()).forEach(x => (p[x.type] = +x.value));
  return (86400 - (p.hour * 3600 + p.minute * 60 + p.second)) * 1000;
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

function getPlayer(req) {
  const m = /(?:^|;\s*)jj_pid=([0-9a-f-]{36})/.exec(req.headers.get('cookie') || '');
  if (m) return { id: m[1], cookie: null };
  const id = crypto.randomUUID();
  return { id, cookie: `jj_pid=${id}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` };
}

const feedback = (n, count) => {
  const off = Math.abs(n - count) / count * 100;
  const hit = off <= WIN_PCT;
  return { dir: hit ? 'hit' : n < count ? 'up' : 'down', off: Math.round(off * 100) / 100, hit };
};


const dayNum = d => Date.parse(d + 'T12:00:00Z') / 864e5;

async function computeStats(env, pid) {
  const rows = (await env.DB.prepare('SELECT day, solved, tries FROM plays WHERE player_id = ? AND done = 1 ORDER BY day').bind(pid).all()).results;
  const dist = [0, 0, 0, 0, 0];
  let won = 0, run = 0, best = 0, lastSolved = null;
  for (const r of rows) {
    if (r.solved) {
      won++; dist[r.tries - 1]++;
      run = lastSolved !== null && dayNum(r.day) - lastSolved === 1 ? run + 1 : 1;
      lastSolved = dayNum(r.day);
      best = Math.max(best, run);
    } else { run = 0; lastSolved = null; }
  }
  const current = lastSolved !== null && lastSolved >= dayNum(etDay()) - 1 ? run : 0;
  return { played: rows.length, won, winPct: rows.length ? Math.round(won / rows.length * 100) : 0, current, best, dist };
}

async function playerRow(env, pid) {
  return env.DB.prepare("SELECT id, google_sub, COALESCE(nick, 'Guest ' || substr(id, 1, 4)) AS nick FROM players WHERE id = ?").bind(pid).first();
}

const guestCookie = id => `jj_pid=${id}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;

async function handleGoogleSignIn(req, env, guestId) {
  const body = await req.json().catch(() => null);
  let sub;
  try {
    const getJwks = () => fetchGoogleJwks(env.GOOGLE_JWKS_URL || undefined);
    ({ sub } = await verifyGoogleToken(body && body.credential, env.GOOGLE_CLIENT_ID, getJwks));
  } catch (e) {
    return json({ error: 'Google sign-in could not be verified. Try again.' }, 401);
  }
  await env.DB.prepare('INSERT OR IGNORE INTO players(id, nick, created) VALUES (?, NULL, ?)').bind(guestId, Date.now()).run();
  const guest = await playerRow(env, guestId);
  const acct = await env.DB.prepare('SELECT id FROM players WHERE google_sub = ?').bind(sub).first();
  let finalId;
  if (!acct) {
    // First sign-in: the current guest becomes the account, keeping its history.
    if (guest.google_sub) return json({ error: 'This browser is signed in to a different account. Sign out first.' }, 409);
    await env.DB.prepare('UPDATE players SET google_sub = ? WHERE id = ?').bind(sub, guestId).run();
    finalId = guestId;
  } else if (acct.id === guestId) {
    finalId = guestId;
  } else {
    // Returning account on a browser with a different guest id: fold the guest's plays in.
    // Today's guesses can never be reset by signing in: the play with more guesses used wins.
    finalId = acct.id;
    const day = etDay();
    const g = await env.DB.prepare('SELECT tries FROM plays WHERE day = ? AND player_id = ?').bind(day, guestId).first();
    const a = await env.DB.prepare('SELECT tries FROM plays WHERE day = ? AND player_id = ?').bind(day, finalId).first();
    if (g && (!a || g.tries > a.tries)) {
      await env.DB.prepare('DELETE FROM plays WHERE day = ? AND player_id = ?').bind(day, finalId).run();
      await env.DB.prepare('UPDATE plays SET player_id = ? WHERE day = ? AND player_id = ?').bind(finalId, day, guestId).run();
    }
    await env.DB.prepare('UPDATE OR IGNORE plays SET player_id = ? WHERE player_id = ?').bind(finalId, guestId).run();
  }
  const me = await playerRow(env, finalId);
  return json({ signedIn: true, nick: me.nick }, 200, { 'set-cookie': guestCookie(finalId) });
}

function handleSignOut() {
  return json({ signedIn: false }, 200, { 'set-cookie': guestCookie(crypto.randomUUID()) });
}

async function todayJar(env) {
  return env.DB.prepare('SELECT day, jar_no, count, frames FROM jars WHERE day = ?').bind(etDay()).first();
}

async function handleToday(env, pid) {
  const jar = await todayJar(env);
  if (!jar) return json({ error: 'No jar is scheduled for today.' }, 503);
  await env.DB.prepare('INSERT OR IGNORE INTO players(id, nick, created) VALUES (?, NULL, ?)').bind(pid, Date.now()).run();
  const play = await env.DB.prepare('SELECT guesses, done, solved FROM plays WHERE day = ? AND player_id = ?').bind(jar.day, pid).first();
  const me = await playerRow(env, pid);
  const guesses = play ? JSON.parse(play.guesses).map(g => ({ g, ...feedback(+g, jar.count) })) : [];
  const done = !!(play && play.done);
  return json({
    day: jar.day, jarNo: jar.jar_no, frames: jar.frames, maxGuesses: MAX_GUESSES, maxNumber: MAX_NUMBER,
    guesses, done, won: !!(play && play.solved), answer: done ? jar.count : undefined,
    nick: me.nick, signedIn: !!me.google_sub, googleClientId: env.GOOGLE_CLIENT_ID || null,
    boardRequiresSignIn: env.BOARD_REQUIRES_SIGNIN === 'true', msToReset: msUntilEtMidnight(),
  });
}

async function handleGuess(req, env, pid) {
  const body = await req.json().catch(() => null);
  const raw = body && (typeof body.guess === 'string' ? body.guess.trim() : Number.isInteger(body.guess) ? String(body.guess) : '');
  if (!/^\d{2,5}$/.test(raw)) return json({ error: 'Enter a whole number with 2 to 5 digits, up to 30,000.' }, 400);
  const n = Number(raw);
  if (n > MAX_NUMBER) return json({ error: 'Every jar holds 30,000 beans or fewer. Try a lower number.' }, 400);
  const g = String(n); // stored without leading zeros
  const jar = await todayJar(env);
  if (!jar) return json({ error: 'No jar is scheduled for today.' }, 503);

  await env.DB.prepare('INSERT OR IGNORE INTO players(id, nick, created) VALUES (?, NULL, ?)').bind(pid, Date.now()).run();
  await env.DB.prepare("INSERT OR IGNORE INTO plays(day, player_id) VALUES (?, ?)").bind(jar.day, pid).run();
  const play = await env.DB.prepare('SELECT guesses, tries, done FROM plays WHERE day = ? AND player_id = ?').bind(jar.day, pid).first();
  if (play.done) return json({ error: 'You have already finished today\'s jar.' }, 409);

  const guesses = JSON.parse(play.guesses);
  if (guesses.includes(g)) return json({ error: 'You already guessed that number. Try a different one.' }, 400);
  const fb = feedback(n, jar.count);
  guesses.push(g);
  const tries = guesses.length;
  const done = fb.hit || tries >= MAX_GUESSES;
  // Compare-and-set on `tries` so two simultaneous requests cannot both spend the same guess slot.
  const r = await env.DB.prepare(
    'UPDATE plays SET guesses = ?, tries = ?, solved = ?, done = ?, best_off = ?, solved_at = ? WHERE day = ? AND player_id = ? AND tries = ? AND done = 0'
  ).bind(JSON.stringify(guesses), tries, fb.hit ? 1 : 0, done ? 1 : 0, fb.hit ? fb.off : null, fb.hit ? Date.now() : null, jar.day, pid, play.tries).run();
  if (!r.meta || r.meta.changes === 0) return json({ error: 'That guess did not go through. Try again.' }, 409);

  return json({ g, ...fb, tries, done, won: fb.hit, answer: done ? jar.count : undefined });
}

async function handleNick(req, env, pid) {
  const body = await req.json().catch(() => null);
  const nick = body && typeof body.nick === 'string' ? body.nick.trim() : '';
  if (!/^[A-Za-z0-9 _.\-]{2,16}$/.test(nick)) return json({ error: 'Use 2 to 16 letters, numbers, spaces, dots, dashes or underscores.' }, 400);
  await env.DB.prepare('INSERT OR IGNORE INTO players(id, nick, created) VALUES (?, NULL, ?)').bind(pid, Date.now()).run();
  await env.DB.prepare('UPDATE players SET nick = ? WHERE id = ?').bind(nick, pid).run();
  return json({ nick });
}

async function handleBoard(env, pid) {
  const day = etDay();
  const onlyAccounts = env.BOARD_REQUIRES_SIGNIN === 'true' ? 1 : 0;
  const rows = (await env.DB.prepare(
    `SELECT COALESCE(p.nick, 'Guest ' || substr(p.id, 1, 4)) AS nick, pl.tries, pl.best_off AS off, (pl.player_id = ?) AS me
       FROM plays pl JOIN players p ON p.id = pl.player_id
      WHERE pl.day = ? AND pl.solved = 1 AND (? = 0 OR p.google_sub IS NOT NULL)
      ORDER BY pl.tries, pl.best_off, pl.solved_at LIMIT ?`
  ).bind(pid, day, onlyAccounts, BOARD_SIZE).all()).results;
  const stats = await env.DB.prepare(
    'SELECT COUNT(*) AS players, COALESCE(SUM(solved),0) AS solved, COALESCE(SUM(solved = 1 AND tries = 1),0) AS t1, COALESCE(SUM(solved = 1 AND tries = 2),0) AS t2, COALESCE(SUM(solved = 1 AND tries = 3),0) AS t3 FROM plays WHERE day = ?'
  ).bind(day).first();
  const mine = await env.DB.prepare('SELECT tries, best_off, solved_at FROM plays WHERE day = ? AND player_id = ? AND solved = 1').bind(day, pid).first();
  const meRow = await playerRow(env, pid);
  const eligible = !onlyAccounts || !!meRow.google_sub;
  let you = null;
  if (mine && eligible && !rows.some(r => r.me)) {
    const ahead = await env.DB.prepare(
      `SELECT COUNT(*) AS c FROM plays WHERE day = ? AND solved = 1 AND
         (tries < ? OR (tries = ? AND best_off < ?) OR (tries = ? AND best_off = ? AND solved_at < ?))
         AND (? = 0 OR player_id IN (SELECT id FROM players WHERE google_sub IS NOT NULL))`
    ).bind(day, mine.tries, mine.tries, mine.best_off, mine.tries, mine.best_off, mine.solved_at, onlyAccounts).first();
    you = { rank: ahead.c + 1, tries: mine.tries, off: mine.best_off };
  }
  return json({ day, size: BOARD_SIZE, requiresSignIn: onlyAccounts === 1, eligible, stats, rows: rows.map((r, i) => ({ rank: i + 1, nick: r.nick, tries: r.tries, off: r.off, me: !!r.me })), you });
}

async function handleJarImage(url, env) {
  const m = /^\/jar\/(\d{4}-\d{2}-\d{2})\/(\d{1,2})\.webp$/.exec(url.pathname);
  if (!m) return new Response('Not found', { status: 404 });
  if (m[1] > etDay()) return new Response('Not found', { status: 404 }); // tomorrow's jar stays hidden
  const obj = await env.JARS.get(`jars/${m[1]}/${m[2]}.webp`);
  if (!obj) return new Response('Not found', { status: 404 });
  return new Response(obj.body, { headers: { 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400, immutable' } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/jar/')) return handleJarImage(url, env);
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);

      const player = getPlayer(req);
      let res;
      if (url.pathname === '/api/today' && req.method === 'GET') res = await handleToday(env, player.id);
      else if (url.pathname === '/api/guess' && req.method === 'POST') res = await handleGuess(req, env, player.id);
      else if (url.pathname === '/api/nick' && req.method === 'POST') res = await handleNick(req, env, player.id);
      else if (url.pathname === '/api/leaderboard' && req.method === 'GET') res = await handleBoard(env, player.id);
      else if (url.pathname === '/api/stats' && req.method === 'GET') res = json(await computeStats(env, player.id));
      else if (url.pathname === '/api/auth/google' && req.method === 'POST') res = await handleGoogleSignIn(req, env, player.id);
      else if (url.pathname === '/api/auth/signout' && req.method === 'POST') res = handleSignOut();
      else res = json({ error: 'Not found' }, 404);
      if (player.cookie && !res.headers.has('set-cookie')) res.headers.append('set-cookie', player.cookie);
      return res;
    } catch (e) {
      console.error(e);
      return json({ error: 'Something went wrong on our side. Try again in a moment.' }, 500);
    }
  },
};
