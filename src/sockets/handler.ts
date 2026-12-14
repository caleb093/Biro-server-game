import { AckResponse, ClientPayloads, GameSocket, userRoom } from "./events";
import { Vec2 } from "../game/physics";

// Flood guard. Normal play is a handful of events per turn; this only bites on spam.
//   • Over RATE_LIMIT calls of one event in a window → that call is answered RATE_LIMITED.
//   • Still going at KICK_AFTER (or KICK_AFTER_TOTAL across all events) → every socket
//     of that user is disconnected, and they can't reconnect for KICK_COOLDOWN_MS.
//     The cooldown is longer than the match reconnect grace, so a spammer in a match
//     loses it by disconnect.
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 5_000;
const KICK_AFTER = 60;
const KICK_AFTER_TOTAL = 120;
const KICK_COOLDOWN_MS = 60_000;

// Calls counted in fixed windows of RATE_WINDOW_MS.
class WindowCounter {
    private start = 0;
    private count = 0;
    hit(now: number): number {
        if (now - this.start > RATE_WINDOW_MS) {
            this.start = now;
            this.count = 0;
        }
        return ++this.count;
    }
}

const totals = new WeakMap<GameSocket, WindowCounter>(); // all events of one socket
const kickedUntil = new Map<string, number>();            // userId → when they may reconnect

// Checked when a socket connects (before any database work).
export function isKicked(userId: string): boolean {
    const until = kickedUntil.get(userId);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    kickedUntil.delete(userId);
    return false;
}

function kick(socket: GameSocket, reason: string) {
    const { id, username } = socket.data.user;
    if (isKicked(id)) return; // already on its way out
    kickedUntil.set(id, Date.now() + KICK_COOLDOWN_MS);
    console.warn(`[socket] kicked ${username} for flooding (${reason})`);
    socket.nsp.in(userRoom(id)).disconnectSockets(true);
}

// Register a client → server event. Handlers get the raw (untrusted) payload
// and return an AckResponse; this wrapper delivers it to the client's ack
// (if they sent one), and turns thrown errors into INTERNAL_ERROR instead of
// unhandled rejections.
export function on(
    socket: GameSocket,
    event: keyof ClientPayloads,
    handler: (payload: unknown) => AckResponse | Promise<AckResponse>
) {
    const perEvent = new WindowCounter();
    if (!totals.has(socket)) totals.set(socket, new WindowCounter());
    const total = totals.get(socket)!;

    socket.on(event, async (payload: unknown, ack?: unknown) => {
        const reply = typeof ack === "function" ? (ack as (res: AckResponse) => void) : () => {};

        const now = Date.now();
        const count = perEvent.hit(now);
        if (count > KICK_AFTER) return kick(socket, `${event} ×${count}`);
        if (total.hit(now) > KICK_AFTER_TOTAL) return kick(socket, `over ${KICK_AFTER_TOTAL} events`);
        if (count > RATE_LIMIT) return reply(fail("RATE_LIMITED"));

        try {
            reply(await handler(payload));
        } catch (err) {
            console.error(`[socket] "${event}" failed for ${socket.data.user.username}:`, err);
            reply(fail("INTERNAL_ERROR"));
        }
    });
}

export const ok = (data: Record<string, unknown> = {}): AckResponse => ({ success: true, ...data });
export const fail = (error: string): AckResponse => ({ success: false, error });

// Turn a manager Result into an ack.
export const toAck = (r: { ok: true } | { ok: false; error: string }, data: Record<string, unknown> = {}): AckResponse =>
    r.ok ? ok(data) : fail(r.error);

// ── Validators — payloads are untrusted ─────────────────────────────────────

export const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);

export const isNonEmptyString = (v: unknown, max = 200): v is string =>
    typeof v === "string" && v.length > 0 && v.length <= max;

// Finite numbers within a sane range (the world is 1800×860; anything far
// outside is garbage, and huge values could overflow the maths).
export const isVec2 = (v: unknown): v is Vec2 =>
    isObject(v) &&
    typeof v.x === "number" && typeof v.y === "number" &&
    Number.isFinite(v.x) && Number.isFinite(v.y) &&
    Math.abs(v.x) < 10_000 && Math.abs(v.y) < 10_000;
