import { Seat } from "../game/physics";
import { BiroMatch, Loadout } from "../game/types";
import { IO, RematchView, userRoom } from "../sockets/events";
import { isOnline } from "./presence";
import { matchManager, PlayerIdentity, Result } from "./matchManager";
import { matchmaker } from "./matchmaker";
import { challengeHolds } from "./challengeHolds";

// Rematches. When a match ends, its two players get REMATCH_WINDOW_MS to both
// press Rematch; then a new match starts straight away with the exact same
// loadouts (no biro selection), and the loser of the last one flicks first.
//
// The finished match itself is already gone from matchManager; all that's kept is
// this small offer, in memory, until it starts, someone backs out or it expires.
// Backing out = pressing "no thanks", leaving the result screen, searching for a
// new match, accepting a challenge, going offline, or being put in another match.

export const REMATCH_WINDOW_MS = 30_000;

// Why an offer closed. Not sent when it starts (biro_match_found says that).
//   declined — someone said no, left the result screen or went to find a new match
//   offline  — someone disconnected
//   busy     — someone ended up in another match (e.g. an accepted challenge)
//   expired  — nobody (or only one player) asked within the window
export type RematchClosedReason = "declined" | "offline" | "busy" | "expired";

interface Side extends PlayerIdentity {
    seat: Seat;           // in the finished match
    loadout: Loadout;
    requested: boolean;
}

interface Offer {
    matchId: string;      // the finished match
    sides: [Side, Side];  // seat 1, seat 2
    firstUserId: string;  // flicks first in the rematch
    expiresAt: number;
    timer?: NodeJS.Timeout;
}

class Rematches {
    private io: IO | null = null;
    private byMatch = new Map<string, Offer>();
    private byUser = new Map<string, Offer>();

    init(io: IO) {
        this.io = io;
        // Registered after challengeHolds, so a held challenge that just started its
        // countdown has already reserved its players when we look.
        matchManager.onCompleted((match) => this.open(match));
        matchManager.onCreated((match) => {
            for (const p of match.players) this.closeFor(p.userId, "busy");
        });
    }

    private get server(): IO {
        if (!this.io) throw new Error("Rematches used before init(io)");
        return this.io;
    }

    // A match just ended: offer a rematch if both players can still take one.
    private open(match: BiroMatch) {
        // Played to the end (or an idle loss) only: after a forfeit or a disconnect
        // someone has already left.
        if (match.endReason !== "normal" && match.endReason !== "afk") return;
        if (match.source === "beatdev") return; // one go each
        const [p1, p2] = match.players;
        if (!p1.archetype || !p2.archetype) return;
        for (const p of match.players) {
            if (!isOnline(p.userId) || matchManager.isInMatch(p.userId) || challengeHolds.isReserved(p.userId)) return;
        }

        const side = (p: BiroMatch["players"][number]): Side => ({
            userId: p.userId,
            username: p.username,
            seat: p.seat,
            loadout: { archetype: p.archetype!, skin: p.skin, trail: p.trail },
            requested: false,
        });
        // The loser flicks first; after a draw, whoever went second last time.
        const { p1: s1, p2: s2 } = match.scores;
        const firstUserId = s1 > s2 ? p2.userId : s2 > s1 ? p1.userId : p2.userId;

        const offer: Offer = { matchId: match.id, sides: [side(p1), side(p2)], firstUserId, expiresAt: Date.now() + REMATCH_WINDOW_MS };
        for (const s of offer.sides) this.closeFor(s.userId, "busy"); // can't be in two (shouldn't happen)
        offer.timer = setTimeout(() => this.close(offer, "expired", null), REMATCH_WINDOW_MS);
        this.byMatch.set(offer.matchId, offer);
        for (const s of offer.sides) this.byUser.set(s.userId, offer);
        this.emit(offer, null, null);
    }

    // Press Rematch. Starts the match once both have.
    request(matchId: string, userId: string): Result<{ started: boolean }> {
        const offer = this.byMatch.get(matchId);
        if (!offer) return { ok: false, error: "REMATCH_UNAVAILABLE" };
        const me = offer.sides.find((s) => s.userId === userId);
        if (!me) return { ok: false, error: "NOT_IN_MATCH" };
        if (me.requested) return { ok: true, started: false };

        me.requested = true;
        if (offer.sides.every((s) => s.requested)) {
            this.start(offer);
            return { ok: true, started: true };
        }
        this.emit(offer, null, null);
        return { ok: true, started: false };
    }

    // "No thanks" or leaving the result screen: the offer closes for both.
    decline(matchId: string, userId: string): Result {
        const offer = this.byMatch.get(matchId);
        if (!offer) return { ok: true }; // already closed — nothing to undo
        if (!offer.sides.some((s) => s.userId === userId)) return { ok: false, error: "NOT_IN_MATCH" };
        this.closeFor(userId, "declined");
        return { ok: true };
    }

    // Searching for a new match, accepting a challenge: they've moved on.
    leave(userId: string) {
        this.closeFor(userId, "declined");
    }

    // Their last socket went away.
    handleOffline(userId: string) {
        this.closeFor(userId, "offline");
    }

    // Open offers, for the admin site. Read-only.
    adminList() {
        return [...this.byMatch.values()].map((o) => ({
            matchId: o.matchId,
            expiresAt: o.expiresAt,
            players: o.sides.map((s) => ({ userId: s.userId, username: s.username, requested: s.requested })),
        }));
    }

    private start(offer: Offer) {
        this.forget(offer);
        const [a, b] = offer.sides;
        const blocker = offer.sides.find((s) => !isOnline(s.userId));
        if (blocker) return this.emit(offer, "offline", blocker.seat);
        const busy = offer.sides.find((s) => matchManager.isInMatch(s.userId) || challengeHolds.isReserved(s.userId));
        if (busy) return this.emit(offer, "busy", busy.seat);

        for (const s of offer.sides) matchmaker.leave(s.userId);
        try {
            matchManager.createMatch(a, b, {
                source: "rematch",
                presets: { [a.userId]: a.loadout, [b.userId]: b.loadout },
                firstUserId: offer.firstUserId,
            });
        } catch (err) {
            console.error(`[rematch] starting after ${offer.matchId} failed:`, err);
            this.emit(offer, "busy", null);
        }
    }

    // Close whatever offer this user is part of, blaming them.
    private closeFor(userId: string, reason: RematchClosedReason) {
        const offer = this.byUser.get(userId);
        if (!offer) return;
        this.close(offer, reason, offer.sides.find((s) => s.userId === userId)!.seat);
    }

    private close(offer: Offer, reason: RematchClosedReason, by: Seat | null) {
        if (this.byMatch.get(offer.matchId) !== offer) return;
        this.forget(offer);
        this.emit(offer, reason, by);
    }

    private forget(offer: Offer) {
        if (offer.timer) clearTimeout(offer.timer);
        offer.timer = undefined;
        if (this.byMatch.get(offer.matchId) === offer) this.byMatch.delete(offer.matchId);
        for (const s of offer.sides) {
            if (this.byUser.get(s.userId) === offer) this.byUser.delete(s.userId);
        }
    }

    private emit(offer: Offer, closed: RematchClosedReason | null, by: Seat | null) {
        const view: RematchView = {
            matchId: offer.matchId,
            expiresAt: offer.expiresAt,
            requested: offer.sides.filter((s) => s.requested).map((s) => s.seat),
            closed,
            by,
        };
        for (const s of offer.sides) this.server.to(userRoom(s.userId)).emit("biro_rematch", view);
    }
}

export const rematches = new Rematches();
