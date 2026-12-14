// Glicko-2 ratings for online matches (Mark Glickman, "Example of the Glicko-2
// system", 2013 — the step numbers below follow that paper).
//
// Every player has three numbers:
//   value — the rating itself. Everyone starts at 1500.
//   rd    — rating deviation: how unsure we are about `value`. Starts at 350
//           (very unsure), shrinks as you play, grows again while you're away.
//           Your true strength is very likely within value ± 2·rd.
//   vol   — volatility: how erratic your results are. Starts at 0.06 and only
//           drifts when your results keep surprising the system.
//
// After a match we work out how likely you were to win given both ratings (the
// "expected score"), compare that with what happened, and move your rating by
// the surprise. How far it moves depends on both RDs: an unsure rating (yours
// high) moves a lot, and a result against an unsure opponent (theirs high)
// counts for less. Each online match is rated on its own, straight away.
//
// Pure functions only: no database here (see services/matchResults.ts).

export interface Rating {
    value: number;
    rd: number;
    vol: number;
}

export interface PlayerRating extends Rating {
    games: number;        // rated matches played
    ratedAt: Date | null; // when the last one finished (null = never)
}

export const NEW_PLAYER_RATING: PlayerRating = { value: 1500, rd: 350, vol: 0.06, games: 0, ratedAt: null };

// Below this many rated matches a rating is "provisional": it's still finding your
// level, so it's shown with a "?" and kept off the leaderboard.
export const RANKED_MIN_GAMES = 5;

const SCALE = 173.7178;   // Glicko-2 does its maths on a smaller scale: (rating − 1500) / 173.7178
const TAU = 0.5;          // how quickly volatility may change (Glickman suggests 0.3–1.2)
const MAX_RD = 350;       // never less sure than a brand-new player
const DAY_MS = 86_400_000;
const EPSILON = 0.000001; // precision of the volatility search (step 5)

const toMu = (value: number) => (value - 1500) / SCALE;
const toPhi = (rd: number) => rd / SCALE;

// Step 3 helper: shrinks the weight of a result against an unsure opponent.
// g = 1 for a perfectly known opponent; smaller the higher their RD.
const g = (phi: number) => 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));

// Step 3 helper: chance (0–1) that a player at `mu` beats one at `muJ`.
const expected = (mu: number, muJ: number, gJ: number) => 1 / (1 + Math.exp(-gJ * (mu - muJ)));

// Expected score of `a` against `b`, in plain rating terms: 0.5 = even, 0.76 ≈ a 200-point favourite.
export function expectedScore(a: Rating, b: Rating): number {
    return expected(toMu(a.value), toMu(b.value), g(toPhi(b.rd)));
}

// RD today: it grows a little for every day since the player's last rated match,
// because we're less sure of a rating nobody has tested lately. One day = one
// Glicko-2 rating period (step 6's φ* = √(φ² + σ²), once per day away).
export function rdAt(p: PlayerRating | (Rating & { ratedAt: Date | null }), at: Date): number {
    if (!p.ratedAt) return Math.min(p.rd, MAX_RD);
    const days = Math.max(0, (at.getTime() - p.ratedAt.getTime()) / DAY_MS);
    const phi = toPhi(p.rd);
    return Math.min(MAX_RD, SCALE * Math.sqrt(phi * phi + days * p.vol * p.vol));
}

export interface RatedGame {
    opponent: Rating;
    score: number; // 1 win, 0.5 draw, 0 loss
}

// One Glicko-2 rating period: the player's rating after the given games.
export function glicko2(player: Rating, games: RatedGame[]): Rating {
    // Step 2: convert to the Glicko-2 scale.
    const mu = toMu(player.value);
    const phi = toPhi(player.rd);
    const sigma = player.vol;

    if (games.length === 0) {
        // Didn't play: only the uncertainty grows.
        return { value: player.value, rd: Math.min(MAX_RD, SCALE * Math.sqrt(phi * phi + sigma * sigma)), vol: sigma };
    }

    // Step 3: v = how much information these games carry (small v = very informative).
    // Step 4: Δ = the rating change the results suggest on their own.
    let infoSum = 0;
    let surpriseSum = 0; // Σ g · (actual − expected)
    for (const { opponent, score } of games) {
        const gJ = g(toPhi(opponent.rd));
        const e = expected(mu, toMu(opponent.value), gJ);
        infoSum += gJ * gJ * e * (1 - e);
        surpriseSum += gJ * (score - e);
    }
    const v = 1 / infoSum;
    const delta = v * surpriseSum;

    // Step 5: new volatility.
    const sigmaNew = newVolatility(phi, sigma, v, delta);

    // Step 6: widen the uncertainty for the time that passed (one period)...
    const phiStar = Math.sqrt(phi * phi + sigmaNew * sigmaNew);
    // Step 7: ...then narrow it with what the games told us, and move the rating.
    const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
    const muNew = mu + phiNew * phiNew * surpriseSum;

    // Step 8: back to the familiar scale.
    return { value: SCALE * muNew + 1500, rd: Math.min(MAX_RD, SCALE * phiNew), vol: sigmaNew };
}

// Step 5: find the new volatility σ' by solving f(x) = 0 for x = ln(σ'²) with the
// Illinois algorithm (a safer regula falsi), exactly as in the paper.
function newVolatility(phi: number, sigma: number, v: number, delta: number): number {
    const a = Math.log(sigma * sigma);
    const phi2 = phi * phi;
    const f = (x: number) => {
        const ex = Math.exp(x);
        const d = phi2 + v + ex;
        return (ex * (delta * delta - phi2 - v - ex)) / (2 * d * d) - (x - a) / (TAU * TAU);
    };

    let A = a;
    let B: number;
    if (delta * delta > phi2 + v) {
        B = Math.log(delta * delta - phi2 - v);
    } else {
        let k = 1;
        while (f(a - k * TAU) < 0) k++;
        B = a - k * TAU;
    }

    let fA = f(A);
    let fB = f(B);
    for (let i = 0; i < 100 && Math.abs(B - A) > EPSILON; i++) {
        const C = A + ((A - B) * fA) / (fB - fA);
        const fC = f(C);
        if (fC * fB <= 0) {
            A = B;
            fA = fB;
        } else {
            fA /= 2;
        }
        B = C;
        fB = fC;
    }
    return Math.exp(A / 2);
}

// Rate one online match for one player. `opponent` is the opponent's rating as the
// match ended (before it counted). Both RDs are first grown for any time away.
export function rateMatch(
    player: PlayerRating,
    opponent: Rating & { ratedAt: Date | null },
    score: number,
    at: Date
): PlayerRating {
    const me = { ...player, rd: rdAt(player, at) };
    const them = { ...opponent, rd: rdAt(opponent, at) };
    const next = glicko2(me, [{ opponent: them, score }]);
    return { ...next, games: player.games + 1, ratedAt: at };
}
