# JellyJar

Daily jelly bean guessing game.

Each jar is a real physics simulation: the day's beans are poured in through the neck, fall, tumble and pile up on each other, then the settled pile is photographed as a turntable. Cloudflare Worker (API) + D1 (database) + R2 (jar images) + a static page.

How the answer stays secret: each jar is drawn offline with exactly the secret number of beans and saved as turntable images.
The browser only ever receives pictures. The count lives in the database and is revealed to a player only after they finish that day.
The jar for a day is served only once that day (US Eastern) has started, so tomorrow's jar can't be previewed.

## One-time setup

You need Node 20+ and a free Cloudflare account.

```bash
npm install
npx playwright install chromium          # used to draw the jars
npx wrangler login

npx wrangler d1 create jelly-jar        # copy the database_id it prints into wrangler.toml
npx wrangler r2 bucket create jelly-jar-images
npx wrangler d1 execute jelly-jar --remote --file schema.sql
```

## Add jars (do this at least a few days ahead; 30 at a time is comfortable)

```bash
# draws 30 jars starting tomorrow. First jar is number 1. Slow: every jar is a physics simulation, and a 30,000 bean jar can take 15 minutes or more.
npm run render -- --days 30 --first-no 1   # about 1 hour of computer time for 30 jars on a laptop
npm run upload                                          # images -> R2
npx wrangler d1 execute jelly-jar --remote --file out/seed.sql   # secret counts -> database
```

Next batch: pass `--start YYYY-MM-DD` (the day after your last jar) and `--first-no` (last number + 1).
`out/seed.sql` contains the answers. Never commit it or share it (it's in .gitignore).
Set a calendar reminder to add a new batch before the schedule runs out. If a day has no jar, the API returns an error for that day.

The midnight swap needs no scheduled job: the Worker looks up the jar for the current date in US Eastern time (America/New_York), including daylight saving, so at 12:00 AM ET every player simply gets the next row.

## Google sign-in (optional but recommended)

Players can always play as guests. Sign-in adds streaks and stats on every device, and lets you keep the leaderboard honest.
We store only Google's anonymous account id, never an email or name.

1. Go to https://console.cloud.google.com -> APIs & Services -> Credentials -> Create credentials -> OAuth client ID -> Web application.
   (If asked, set up the consent screen first: app name "JellyJar", your email.)
2. Under **Authorized JavaScript origins**, add your site's address, for example `https://yourdomain.com` and your `*.workers.dev` address.
   No redirect URI is needed.
3. Copy the Client ID and add it to `wrangler.toml`:

```toml
[vars]
GOOGLE_CLIENT_ID = "1234-abcd.apps.googleusercontent.com"
BOARD_REQUIRES_SIGNIN = "false"   # set to "true" so only signed-in players appear on the leaderboard
```

Why `BOARD_REQUIRES_SIGNIN`: a guest is just a cookie, so clearing cookies gives a guest fresh guesses.
That only matters for the leaderboard. With "true", guests still play and get a result, but only signed-in players are ranked.
Signing in can never reset a day's guesses: if you played as a guest and then sign in, the play with more guesses used is kept.

## Deploy

```bash
npm run deploy
```

You get a `*.workers.dev` address. To use your own domain: Cloudflare dashboard -> Workers & Pages -> jelly-jar -> Settings ->
Domains & Routes -> Add custom domain. (The domain's DNS needs to be on Cloudflare, which is free.)

## Before you announce it

- Cloudflare dashboard -> Security -> WAF -> Rate limiting rules: limit `/api/guess` to about 30 requests a minute per IP.
- The game allows 5 guesses per player per day. Players are identified by a cookie, so clearing cookies gives a new guest.
  With Google sign-in on and `BOARD_REQUIRES_SIGNIN = "true"`, the leaderboard is one-play-per-person.
- Leaderboard names are not filtered for bad words. Add a word list before a big launch.
- Check that the name "JellyJar" is free to use, and add a privacy policy page (the site sets one cookie, `bc_pid`).

## Local testing

```bash
npx wrangler d1 execute jelly-jar --local --file schema.sql
npm run render -- --start <today> --days 2 --frames 6 --counts 30000,1000
npx wrangler d1 execute jelly-jar --local --file out/seed.sql
npm run upload -- --local
npx wrangler dev          # http://localhost:8787
```
(Set CHROME_PATH to a Chrome/Chromium binary if Playwright's browser isn't installed.)

## API

| Route | What it does |
|---|---|
| GET /api/today | Today's jar number, frame count, your guesses so far. Includes the answer only after you finish. |
| POST /api/guess `{"guess":"12500"}` | A whole number with 2 to 5 digits, up to 30000. Returns higher/lower, % off, and whether you won. |
| GET /api/stats | Played, solved %, current and best streak, guess distribution. |
| POST /api/auth/google `{"credential":"..."}` | Verifies a Google sign-in token and signs the player in. |
| POST /api/auth/signout | Signs out (starts a new guest). |
| POST /api/nick `{"nick":"..."}` | Sets your leaderboard name. |
| GET /api/leaderboard | Top 150 solvers today: fewest guesses first, then closest, then earliest. Includes your rank if you're outside the top 150. |
| GET /jar/YYYY-MM-DD/N.webp | Jar image frames, only for today and earlier. |

## Not built yet

- Email sign-in (Google only for now).
- Past-jar archive.
- Server-side tests beyond the manual run in this README.
