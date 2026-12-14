# Upgrades to consider

## Cloudflare Turnstile on sign-up

### How we got here
- Our auth rate limits are per IP, but many players share one public IP: a home's Wi-Fi, a whole school, or a mobile network (MTN, Airtel and others put hundreds of phones behind one IP). One person using up the limit blocks everyone on that IP.
- `trust proxy` only stops Render's proxy from hiding players' IPs. It can't split up a shared network.
- IP limits are also easy to dodge: someone with many IPs (proxies, botnets) gets a fresh limit on each.
- So we loosened the IP limits to flood guards only (sign-up 40/hour, login 200 per 15 min) and moved password-guessing limits to per account. Sign-up has no account to count against, so a bot could still create accounts in bulk, for example to farm coins or spam challenges.

### What it solves
- Bots can't create accounts in bulk, however many IPs they use.
- Players on a shared network don't block each other, because the sign-up IP limit can stay loose.

### How it works
1. A Turnstile widget on the sign-up form checks the browser, usually without showing a puzzle, and gives the form a one-time token.
2. The form sends the token with the username and password.
3. The register endpoint sends the token and our secret key to Cloudflare (`POST https://challenges.cloudflare.com/turnstile/v0/siteverify`) and only creates the account if Cloudflare says it's valid.

### Where it goes
- Client: the sign-up form in `client-birogame/components/pen-fight/login-modal.tsx`. Site key in `NEXT_PUBLIC_TURNSTILE_SITE_KEY`.
- Server: `register` in `src/controllers/authController.ts`. Secret key in `TURNSTILE_SECRET_KEY`.
- Optional: also ask for it on login after a few wrong passwords.
- Setup: a free Cloudflare account, then Turnstile → add the site to get both keys. The domain doesn't need to be on Cloudflare.

## Flag and hold malicious accounts

The server already decides every flick and checks biro ownership, so cheating can't win a match. What we can catch is people trying, using signals the real game never produces.

### Signals
- Kicked for flooding (`src/sockets/handler.ts`).
- `BIRO_LOCKED`: trying to use a biro they haven't bought.
- Malformed messages, such as `INVALID_FLICK` or `INVALID_ARCHETYPE`.
- Repeated `GRAB_OFF_PEN`. Lag can cause the odd one, so this needs a high threshold.
- Lots of wrong passwords.
- Later: coin farming, such as the same two accounts playing each other repeatedly with quick forfeits.

### How
1. **Flags**: a `Flag` collection (user, reason, details, time), written automatically when a signal fires.
2. **Status**: a `status` field on the user (`active` or `on_hold`) with a reason and date.
3. **Enforcing a hold**: login, `protect` and the socket auth check all read the status from the database. A held account gets "Your account is on hold for review", its live sockets are dropped, and a match in progress is forfeited. Because the status is read each time, a hold takes effect immediately.
4. **Auto-hold only for clear-cut cases**, for example 3 flood kicks in a day. Everything else is just flagged for review.
5. **Review**: start with scripts (`npm run user:flags <username>`, `user:hold`, `user:release`). An admin page can come later.

### Cautions
- Never hold by IP; shared networks would catch innocent players.
- Only count things the real game never sends, so lag and bugs don't get honest players held.
- A hold, not a ban: it can be undone, the account's data is kept, and a person makes the final call.

## Also on the list
- **Paid Render instance ($7/month)** at launch: no 15-minute sleep, and 5× the free instance's CPU.
- **Cloudflare in front of the domain**: stops floods before they reach the server. The app's own rate limits only make floods cheaper to handle, because the requests still arrive.
- **Smaller flick payloads**: about 3 KB per flick, and bandwidth on the free Hobby workspace is billed after 5 GB/month.
- **Redis**: needed to run more than one server instance (past the 1 CPU plan). Matches, the matchmaking queue and rate-limit counts live in memory today.


