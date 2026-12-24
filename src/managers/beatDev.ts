import { Types } from "mongoose";
import { BiroMatch } from "../game/types";
import { BeatDevPlay, BeatDevResult, BeatDevSettings, IBankSnapshot, IBeatDevSettings } from "../models/beatDevSchema";
import User from "../models/userSchema";
import {
    BeatDevHost,
    BeatDevMe,
    BeatDevRemovedReason,
    BeatDevState,
    GameSocket,
    IO,
    MaskedAccount,
    userRoom,
} from "../sockets/events";
import { isOnline } from "./presence";
import { matchManager, PlayerIdentity, Result } from "./matchManager";
import { matchmaker } from "./matchmaker";
import { challengeHolds } from "./challengeHolds";
import { rematches } from "./rematches";

// Beat the Dev: players line up to play the Dev (the game's owner) for a cash
// prize. The admin site switches it on with a number of slots and a prize; the
// Dev calls players one at a time from the game. Reference: docs/beat-the-dev.md.
//
//   join ──▶ waiting ──(Dev presses Next)──▶ called ──(accept in 30 s)──▶ playing ──▶ result
//              │  ▲                            │
//              │  └──(it broke on the Dev's side: back to the front)──────────────┘
//              └──(leave / offline > 60 s / removed)        └──(no accept: skipped)
//
// • Slots: waiting + playing + played since the batch started. "Open again" on the
//   admin site starts a new batch. Leaving or being skipped frees the slot.
// • One go per player and per bank account, used when the match starts
//   (BeatDevPlay.counts, enforced by unique indexes). A match that breaks on the
//   Dev's side doesn't count.
// • The queue is in memory, like live matches: a server restart empties it
//   (settings and plays are in MongoDB).
// • While waiting, a player can't quick-match or accept challenges; the Dev can't
//   either while it's on.

export const CALL_WINDOW_MS = 30_000;     // to accept once called
export const OFFLINE_GRACE_MS = 60_000;   // a disconnected player keeps their spot this long
export const MAX_SLOTS = 500;
export const MAX_PRIZE = 10_000_000;      // naira
const DEFAULT_MATCH_MS = 4 * 60_000;      // until there are real matches to average
const BETWEEN_MATCHES_MS = 30_000;        // calling the next player, picking a biro
const RECENT_MATCHES = 20;                // averaged for the wait estimate
const RESULT_RETRY_MS = [1_000, 5_000, 15_000, 60_000, 300_000];

type Settings = Pick<IBeatDevSettings, "status" | "slots" | "prize" | "batchStartedAt" | "devUser" | "devUsername">;

interface Entry extends PlayerIdentity {
    joinedAt: number;
    bank: IBankSnapshot;
    offlineSince: number | null;
    graceTimer?: NodeJS.Timeout;
}

interface Call {
    entry: Entry;
    until: number;
    accepting: boolean; // their accept is saving the play
    expired: boolean;   // the window ran out while accepting
    timer?: NodeJS.Timeout;
}

interface Playing {
    matchId: string;
    playId: Types.ObjectId;
    entry: Entry;
    prize: number;
    startedAt: number;
}

export const maskAccount = (b: Pick<IBankSnapshot, "bankName" | "accountName" | "accountNumber">): MaskedAccount => ({
    bankName: b.bankName,
    accountName: b.accountName,
    last4: b.accountNumber.slice(-4),
});

const fail = (error: string) => ({ ok: false as const, error });

class BeatDev {
    private io: IO | null = null;
    private settings: Settings = { status: "off", slots: 20, prize: 0, batchStartedAt: null, devUser: null, devUsername: null };
    private queue: Entry[] = [];               // front first
    private joining = new Set<string>();       // checking their bank account / past plays
    private call: Call | null = null;
    private playing: Playing | null = null;    // the Dev plays one match at a time
    private playedInBatch = 0;
    private recentMatchMs: number[] = [];
    private lastState = "";
    private lastDev: string | null = null;     // who last got btd_host
    private loaded: Promise<void> = Promise.resolve();

    init(io: IO) {
        this.io = io;
        matchManager.onCompleted((match) => {
            if (match.source === "beatdev") this.onMatchCompleted(match);
        });
        this.loaded = this.load().catch((err) => console.error("[beatdev] loading failed:", err));
    }

    private get server(): IO {
        if (!this.io) throw new Error("BeatDev used before init(io)");
        return this.io;
    }

    private async load() {
        const doc = await BeatDevSettings.findOne().lean();
        if (doc) this.settings = settingsOf(doc);
        // Matches live in memory, so a play still "playing" died with the last server
        // run. It broke on our side: it doesn't count.
        const stale = await BeatDevPlay.updateMany({ result: "playing" }, { $set: { result: "void", counts: false, endedAt: new Date() } });
        if (stale.modifiedCount > 0) console.log(`[beatdev] voided ${stale.modifiedCount} match(es) cut off by a restart`);
        this.playedInBatch = await this.countBatch();
        const recent = await BeatDevPlay.find({ result: { $in: ["win", "loss", "draw"] }, endedAt: { $ne: null } })
            .sort({ startedAt: -1 })
            .limit(RECENT_MATCHES)
            .select("startedAt endedAt")
            .lean();
        this.recentMatchMs = recent.map((p) => p.endedAt!.getTime() - p.startedAt.getTime());
        this.changed();
    }

    private async countBatch(): Promise<number> {
        if (!this.settings.batchStartedAt) return 0;
        return BeatDevPlay.countDocuments({ startedAt: { $gte: this.settings.batchStartedAt }, result: { $ne: "void" } });
    }

    private async save(patch: Partial<Settings>) {
        const doc = await BeatDevSettings.findOneAndUpdate({}, { $set: patch }, { upsert: true, returnDocument: "after" }).lean();
        this.settings = settingsOf(doc!);
    }

    // ── Lookups ─────────────────────────────────────────────────────────────

    get isOn(): boolean {
        return this.settings.status !== "off";
    }

    private get used(): number {
        return this.queue.length + this.joining.size + this.playedInBatch;
    }

    private get devId(): string | null {
        return this.settings.devUser?.toString() ?? null;
    }

    isDev(userId: string): boolean {
        return this.devId === userId;
    }

    private entryOf(userId: string): Entry | undefined {
        return this.queue.find((e) => e.userId === userId);
    }

    // Waiting (or called), or hosting while it's on: no quick match, no challenges.
    busyReason(userId: string): "IN_BEAT_DEV_QUEUE" | "HOSTING_BEAT_DEV" | null {
        if (this.entryOf(userId) || this.joining.has(userId)) return "IN_BEAT_DEV_QUEUE";
        if (this.isOn && this.isDev(userId)) return "HOSTING_BEAT_DEV";
        return null;
    }

    private get avgMatchMs(): number {
        const n = this.recentMatchMs.length;
        return n === 0 ? DEFAULT_MATCH_MS : Math.round(this.recentMatchMs.reduce((a, b) => a + b, 0) / n);
    }

    // ── Views ───────────────────────────────────────────────────────────────

    publicState(): BeatDevState {
        const { status, slots, prize } = this.settings;
        return { live: status !== "off", prize, full: status === "closing" || this.used >= slots };
    }

    meView(userId: string): BeatDevMe {
        if (this.playing?.entry.userId === userId) {
            return { status: "playing", position: null, ahead: 0, etaMs: null, calledUntil: null };
        }
        const i = this.queue.findIndex((e) => e.userId === userId);
        if (i < 0) return { status: "none", position: null, ahead: 0, etaMs: null, calledUntil: null };
        const called = this.call?.entry === this.queue[i];
        const perMatch = this.avgMatchMs + BETWEEN_MATCHES_MS;
        return {
            status: called ? "called" : "waiting",
            position: i + 1,
            ahead: i,
            etaMs: called ? 0 : (i + (this.playing ? 1 : 0)) * perMatch,
            calledUntil: called ? this.call!.until : null,
        };
    }

    hostView(withAccounts: boolean): BeatDevHost {
        const { status, slots, prize } = this.settings;
        return {
            status,
            slots,
            prize,
            used: this.used,
            played: this.playedInBatch,
            queue: this.queue.map((e) => ({
                userId: e.userId,
                username: e.username,
                joinedAt: e.joinedAt,
                online: e.offlineSince === null,
                called: this.call?.entry === e,
                ...(withAccounts ? { account: maskAccount(e.bank) } : {}),
            })),
            calling: this.call ? { userId: this.call.entry.userId, username: this.call.entry.username, until: this.call.until } : null,
            playing: this.playing
                ? { matchId: this.playing.matchId, userId: this.playing.entry.userId, username: this.playing.entry.username, startedAt: this.playing.startedAt }
                : null,
            avgMatchMs: this.avgMatchMs,
        };
    }

    // For the admin site.
    adminView() {
        return {
            ...this.hostView(true),
            batchStartedAt: this.settings.batchStartedAt,
            dev: this.devId ? { userId: this.devId, username: this.settings.devUsername, online: isOnline(this.devId) } : null,
        };
    }

    // Tell everyone what changed: the banner to all, places to the queue, the panel to the Dev.
    private changed() {
        if (!this.io) return;
        const state = this.publicState();
        const json = JSON.stringify(state);
        if (json !== this.lastState) {
            this.lastState = json;
            this.server.emit("btd_state", state);
        }
        for (const e of this.queue) this.server.to(userRoom(e.userId)).emit("btd_me", this.meView(e.userId));
        if (this.playing) this.server.to(userRoom(this.playing.entry.userId)).emit("btd_me", this.meView(this.playing.entry.userId));

        const dev = this.devId;
        if (this.lastDev && this.lastDev !== dev) this.server.to(userRoom(this.lastDev)).emit("btd_host", null);
        if (dev) this.server.to(userRoom(dev)).emit("btd_host", this.hostView(false));
        this.lastDev = dev;
    }

    // ── Players ─────────────────────────────────────────────────────────────

    private joinBlocker(userId: string): string | null {
        const { status, slots } = this.settings;
        if (status === "off") return "BEAT_DEV_OFF";
        if (this.isDev(userId)) return "YOU_ARE_THE_DEV";
        if (this.playing?.entry.userId === userId || matchManager.isInMatch(userId)) return "ALREADY_IN_MATCH";
        if (challengeHolds.isReserved(userId)) return "WAITING_FOR_CHALLENGE";
        if (status === "closing" || this.used >= slots) return "QUEUE_FULL";
        return null;
    }

    async join(user: PlayerIdentity): Promise<Result<{ me: BeatDevMe }>> {
        await this.loaded;
        if (this.entryOf(user.userId) || this.joining.has(user.userId)) return { ok: true, me: this.meView(user.userId) };
        const early = this.joinBlocker(user.userId);
        if (early) return fail(early);

        // Holds a slot while we look them up, so two can't take the last one.
        this.joining.add(user.userId);
        let bank: IBankSnapshot | null = null;
        let played = false;
        try {
            const u = await User.findById(user.userId).select("+payoutAccount").lean();
            const a = u?.payoutAccount;
            if (a) {
                bank = { bankCode: a.bankCode, bankName: a.bankName, accountNumber: a.accountNumber, accountName: a.accountName };
                played = !!(await BeatDevPlay.exists(usedGoQuery(user.userId, bank)));
            }
        } finally {
            this.joining.delete(user.userId);
        }

        const late = !bank ? "BANK_ACCOUNT_REQUIRED" : played ? "ALREADY_PLAYED" : this.joinBlocker(user.userId);
        const sameBank = bank && [...this.queue.map((e) => e.bank), ...(this.playing ? [this.playing.entry.bank] : [])].some((b) => sameAccount(b, bank!));
        if (late || sameBank || this.entryOf(user.userId)) {
            this.changed(); // the slot we held is free again
            if (!late && !sameBank) return { ok: true, me: this.meView(user.userId) };
            return fail(late ?? "ALREADY_PLAYED");
        }

        const entry: Entry = { ...user, joinedAt: Date.now(), bank: bank!, offlineSince: null };
        this.queue.push(entry);
        if (!isOnline(user.userId)) this.startGrace(entry); // went offline while we looked
        matchmaker.leave(user.userId);
        rematches.leave(user.userId);
        console.log(`[beatdev] ${user.username} joined (${this.queue.length} waiting, ${this.used}/${this.settings.slots} slots)`);
        this.changed();
        return { ok: true, me: this.meView(user.userId) };
    }

    leave(userId: string): Result {
        if (this.playing?.entry.userId === userId) return fail("ALREADY_IN_MATCH");
        const entry = this.entryOf(userId);
        if (entry) this.remove(entry, null);
        return { ok: true };
    }

    // The Dev calls the first player who's online. Players who are offline (within
    // their grace) keep their place and get called once they're back.
    next(userId: string): Result<{ username: string }> {
        if (!this.isDev(userId)) return fail("NOT_THE_DEV");
        if (!this.isOn) return fail("BEAT_DEV_OFF");
        if (this.call) return fail("ALREADY_CALLING");
        if (this.playing || matchManager.isInMatch(userId)) return fail("DEV_IN_MATCH");
        if (challengeHolds.isReserved(userId)) return fail("DEV_BUSY");
        const entry = this.queue.find((e) => e.offlineSince === null && isOnline(e.userId));
        if (!entry) return fail(this.queue.length > 0 ? "NO_ONE_ONLINE" : "QUEUE_EMPTY");

        const call: Call = { entry, until: Date.now() + CALL_WINDOW_MS, accepting: false, expired: false };
        call.timer = setTimeout(() => this.onCallExpired(call), CALL_WINDOW_MS);
        this.call = call;
        console.log(`[beatdev] calling ${entry.username}`);
        this.changed();
        return { ok: true, username: entry.username };
    }

    private onCallExpired(call: Call) {
        if (this.call !== call) return;
        if (call.accepting) {
            call.expired = true; // decided once the accept finishes
            return;
        }
        console.log(`[beatdev] ${call.entry.username} didn't accept — skipped`);
        this.remove(call.entry, "skipped");
    }

    async accept(userId: string): Promise<Result<{ matchId: string }>> {
        const call = this.call;
        if (!call || call.entry.userId !== userId) return fail("NOT_CALLED");
        if (call.accepting) return fail("ALREADY_ACCEPTING");
        const entry = call.entry;
        const dev = this.devId;
        const devName = this.settings.devUsername ?? "Dev";

        const blocker = () =>
            !this.isOn ? "BEAT_DEV_OFF"
            : this.call !== call ? "NOT_CALLED"
            : !dev || !isOnline(dev) || matchManager.isInMatch(dev) || challengeHolds.isReserved(dev) ? "DEV_UNAVAILABLE"
            : matchManager.isInMatch(userId) ? "ALREADY_IN_MATCH"
            : null;
        // The Dev isn't there after all: they stay at the front for the next call.
        const giveUp = (error: string) => {
            if (this.call === call) {
                if (call.expired) this.remove(entry, "skipped");
                else if (error === "DEV_UNAVAILABLE") this.clearCall();
                this.changed();
            }
            return fail(error);
        };

        const early = blocker();
        if (early) return giveUp(early);

        // The play is saved first: the database refuses a second go (unique indexes).
        call.accepting = true;
        let playId: Types.ObjectId;
        try {
            const play = await BeatDevPlay.create({
                user: entry.userId,
                username: entry.username,
                bank: entry.bank,
                prize: this.settings.prize,
                startedAt: new Date(),
            });
            playId = play._id;
        } catch (err: any) {
            call.accepting = false;
            if (err?.code === 11000) {
                if (this.queue.includes(entry)) this.remove(entry, "already_played");
                return fail("ALREADY_PLAYED");
            }
            giveUp("INTERNAL_ERROR");
            throw err;
        }
        call.accepting = false;

        const late = blocker();
        if (late) {
            await BeatDevPlay.deleteOne({ _id: playId }).catch((e) => console.error(`[beatdev] removing an unstarted play failed:`, e));
            return giveUp(late);
        }

        let match: BiroMatch;
        try {
            // The player flicks first.
            match = matchManager.createMatch(
                { userId: entry.userId, username: entry.username },
                { userId: dev!, username: devName },
                { source: "beatdev", firstUserId: entry.userId }
            );
        } catch (err) {
            console.error(`[beatdev] starting ${entry.username}'s match failed:`, err);
            await BeatDevPlay.deleteOne({ _id: playId }).catch(() => {});
            return giveUp("DEV_UNAVAILABLE");
        }

        this.clearCall();
        this.dropEntry(entry);
        this.playing = { matchId: match.id, playId, entry, prize: this.settings.prize, startedAt: Date.now() };
        this.playedInBatch += 1;
        void retry(`match id of ${entry.username}'s play`, () => BeatDevPlay.updateOne({ _id: playId }, { $set: { matchId: match.id } }));
        matchmaker.leave(entry.userId);
        matchmaker.leave(dev!);
        console.log(`[beatdev] ${entry.username} vs the Dev — match ${match.id}`);
        this.changed();
        return { ok: true, matchId: match.id };
    }

    private onMatchCompleted(match: BiroMatch) {
        const p = this.playing;
        if (!p || p.matchId !== match.id) return;
        this.playing = null;

        const playerSeat = match.players.find((x) => x.userId === p.entry.userId)!.seat;
        const winner = match.winnerSeat ?? null;
        const reason = match.endReason ?? "normal";
        // The Dev left, gave up or went idle, or both dropped: not the player's fault.
        const devFault = reason === "abandoned" || (reason !== "normal" && winner === playerSeat);
        const result: Exclude<BeatDevResult, "playing"> =
            devFault ? "void" : winner === null ? "draw" : winner === playerSeat ? "win" : "loss";
        const endedAt = new Date();
        const scores = playerSeat === 1 ? { player: match.scores.p1, dev: match.scores.p2 } : { player: match.scores.p2, dev: match.scores.p1 };

        const update: Record<string, unknown> = { result, endReason: reason, scores, endedAt };
        if (devFault) update.counts = false;
        if (result === "win") update.payout = { amount: p.prize, status: "pending", reference: null, paidAt: null, paidBy: null };
        void retry(`result of ${p.entry.username}'s match ${match.id} (${result}${result === "win" ? `, prize ₦${p.prize}` : ""})`, () =>
            BeatDevPlay.updateOne({ _id: p.playId }, { $set: update })
        );

        let requeued = false;
        if (devFault) {
            this.playedInBatch = Math.max(0, this.playedInBatch - 1);
            if (this.isOn) {
                // Back to the front, keeping their go.
                const entry: Entry = { ...p.entry, offlineSince: null, graceTimer: undefined };
                this.queue.unshift(entry);
                if (!isOnline(entry.userId)) this.startGrace(entry);
                requeued = true;
            }
        } else {
            this.recentMatchMs = [endedAt.getTime() - p.startedAt, ...this.recentMatchMs].slice(0, RECENT_MATCHES);
        }

        console.log(`[beatdev] ${p.entry.username}: ${result} (${reason}, ${scores.player}-${scores.dev})${requeued ? " — back at the front" : ""}`);
        this.server.to(userRoom(p.entry.userId)).emit("btd_result", {
            matchId: match.id,
            result,
            prize: p.prize,
            account: maskAccount(p.entry.bank),
            requeued,
        });
        if (!requeued) this.server.to(userRoom(p.entry.userId)).emit("btd_me", this.meView(p.entry.userId));
        this.finishIfClosing();
        this.changed();
    }

    // ── Queue plumbing ──────────────────────────────────────────────────────

    // Take someone out of the queue. reason null = they left themselves.
    private remove(entry: Entry, reason: BeatDevRemovedReason | null) {
        if (!this.queue.includes(entry)) return;
        this.dropEntry(entry);
        if (this.call?.entry === entry) this.clearCall();
        if (reason) this.server.to(userRoom(entry.userId)).emit("btd_removed", { reason });
        this.server.to(userRoom(entry.userId)).emit("btd_me", this.meView(entry.userId));
        this.finishIfClosing();
        this.changed();
    }

    private dropEntry(entry: Entry) {
        if (entry.graceTimer) clearTimeout(entry.graceTimer);
        entry.graceTimer = undefined;
        this.queue = this.queue.filter((e) => e !== entry);
    }

    private clearCall() {
        if (this.call?.timer) clearTimeout(this.call.timer);
        this.call = null;
    }

    private startGrace(entry: Entry) {
        if (entry.graceTimer) clearTimeout(entry.graceTimer);
        entry.offlineSince = Date.now();
        const check = () => {
            entry.graceTimer = undefined;
            if (entry.offlineSince === null) return;
            // Called: the call decides (they may still come back and accept). Look again after it.
            if (this.call?.entry === entry) entry.graceTimer = setTimeout(check, Math.max(1_000, this.call.until - Date.now() + 1_000));
            else this.remove(entry, "offline");
        };
        entry.graceTimer = setTimeout(check, OFFLINE_GRACE_MS);
    }

    // Closing: once the last waiting player has had their match, it switches off.
    private finishIfClosing() {
        if (this.settings.status !== "closing" || this.queue.length || this.joining.size || this.playing || this.call) return;
        this.settings.status = "off";
        console.log("[beatdev] everyone has played — switched off");
        void retry("switching Beat the Dev off", () => BeatDevSettings.updateOne({}, { $set: { status: "off" } }));
    }

    // ── Connection lifecycle (sockets/index.ts) ─────────────────────────────

    handleConnect(socket: GameSocket, userId: string) {
        const entry = this.entryOf(userId);
        if (entry && entry.offlineSince !== null) {
            if (entry.graceTimer) clearTimeout(entry.graceTimer);
            entry.graceTimer = undefined;
            entry.offlineSince = null;
            this.changed();
        }
        socket.emit("btd_state", this.publicState());
        if (entry || this.playing?.entry.userId === userId) socket.emit("btd_me", this.meView(userId));
        if (this.isDev(userId)) socket.emit("btd_host", this.hostView(false));
    }

    // Their last socket went away: they keep their place for OFFLINE_GRACE_MS.
    // Someone called keeps the call (they can come back and accept in time).
    handleOffline(userId: string) {
        const entry = this.entryOf(userId);
        if (!entry) return;
        this.startGrace(entry);
        this.changed();
    }

    // Banned: out of the queue straight away.
    kick(userId: string) {
        const entry = this.entryOf(userId);
        if (entry) this.remove(entry, "removed");
    }

    // ── Admin (controllers/admin/beatDev.ts) ────────────────────────────────

    async start(slots: number, prize: number): Promise<Result> {
        await this.loaded;
        if (this.isOn) return fail("ALREADY_ON");
        if (!this.settings.devUser) return fail("NO_DEV_ACCOUNT");
        await this.save({ status: "live", slots, prize, batchStartedAt: new Date() });
        this.playedInBatch = 0;
        console.log(`[beatdev] on — ${slots} slots, ₦${prize}`);
        this.changed();
        return { ok: true };
    }

    // A new batch: played players stop counting against the slots (waiting ones still do).
    async reopen(slots: number, prize: number): Promise<Result> {
        await this.loaded;
        if (!this.isOn) return fail("NOT_ON");
        await this.save({ status: "live", slots, prize, batchStartedAt: new Date() });
        this.playedInBatch = 0;
        console.log(`[beatdev] opened again — ${slots} slots, ₦${prize}`);
        this.changed();
        return { ok: true };
    }

    // No new players; the ones waiting still get their match, then it switches off.
    async close(): Promise<Result> {
        await this.loaded;
        if (this.settings.status !== "live") return fail("NOT_LIVE");
        await this.save({ status: "closing" });
        console.log(`[beatdev] closing — ${this.queue.length} still waiting`);
        this.finishIfClosing();
        this.changed();
        return { ok: true };
    }

    // Off now: everyone waiting is sent away (their go is kept). A match being played finishes.
    async end(): Promise<Result<{ removed: number }>> {
        await this.loaded;
        if (!this.isOn) return fail("NOT_ON");
        await this.save({ status: "off" });
        const waiting = [...this.queue];
        for (const e of waiting) this.remove(e, "ended");
        this.clearCall();
        console.log(`[beatdev] off — sent ${waiting.length} waiting player(s) away`);
        this.changed();
        return { ok: true, removed: waiting.length };
    }

    async setDev(user: PlayerIdentity): Promise<Result> {
        await this.loaded;
        if (this.call || this.playing) return fail("DEV_BUSY");
        const entry = this.entryOf(user.userId);
        if (entry) this.remove(entry, "removed");
        await this.save({ devUser: new Types.ObjectId(user.userId), devUsername: user.username });
        console.log(`[beatdev] the Dev is now ${user.username}`);
        this.changed();
        return { ok: true };
    }

    removeFromQueue(userId: string): Result {
        if (this.playing?.entry.userId === userId) return fail("ALREADY_IN_MATCH");
        const entry = this.entryOf(userId);
        if (!entry) return fail("NOT_IN_QUEUE");
        this.remove(entry, "removed");
        return { ok: true };
    }
}

function settingsOf(doc: Partial<IBeatDevSettings>): Settings {
    return {
        status: doc.status ?? "off",
        slots: doc.slots ?? 20,
        prize: doc.prize ?? 0,
        batchStartedAt: doc.batchStartedAt ?? null,
        devUser: doc.devUser ?? null,
        devUsername: doc.devUsername ?? null,
    };
}

const sameAccount = (a: IBankSnapshot, b: IBankSnapshot) => a.bankCode === b.bankCode && a.accountNumber === b.accountNumber;

// Plays that use up this player's go, or this bank account's.
export const usedGoQuery = (userId: string, bank: Pick<IBankSnapshot, "bankCode" | "accountNumber"> | null) => ({
    counts: true,
    $or: [{ user: userId }, ...(bank ? [{ "bank.bankCode": bank.bankCode, "bank.accountNumber": bank.accountNumber }] : [])],
});

// A write that must not be lost (a result is someone's prize): retried for a few
// minutes, then logged in full so it can be fixed by hand.
async function retry(label: string, write: () => Promise<unknown>) {
    for (let attempt = 0; ; attempt++) {
        try {
            await write();
            return;
        } catch (err: any) {
            if (attempt >= RESULT_RETRY_MS.length) {
                console.error(`[beatdev] GAVE UP saving ${label}:`, err?.message ?? err);
                return;
            }
            await new Promise((r) => setTimeout(r, RESULT_RETRY_MS[attempt]));
        }
    }
}

export const beatDev = new BeatDev();
