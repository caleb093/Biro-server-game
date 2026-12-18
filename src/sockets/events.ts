import { Server, Socket } from "socket.io";
import { ArchetypeId } from "../game/archetypes";
import { SkinId } from "../game/skins";
import { TrailId } from "../game/trails";
import { Seat, Vec2 } from "../game/physics";
import { BiroPhase, RoundEndReason } from "../game/types";
import { MatchEndReason } from "../models/matchSchema";
import type { HoldEndReason } from "../managers/challengeHolds";
import type { RematchClosedReason } from "../managers/rematches";

// The socket protocol in one place. Copy these types to the frontend.
//
// Every client → server event takes (payload, ack). The ack always receives
//   { success: true, ...data }  or  { success: false, error: "ERROR_CODE" }.
// The server treats payloads as untrusted `unknown` and validates every field —
// the shapes in ClientPayloads are what a well-behaved client sends.

export interface ClientPayloads {
    ping_check: void;                                             // ack + pong_check: { serverTime } — for clock-offset estimation

    // Matchmaking + gameplay
    biro_find_match: void;
    biro_cancel_search: void;
    biro_get_state: void;                                         // ack: { match: MatchView | null, searching: boolean }
    biro_submit_setup: { matchId: string; archetype: ArchetypeId; skin?: SkinId | null; trail?: TrailId | null }; // skin, trail: must be owned (skin: for that biro)
    biro_flick: { matchId: string; contact: Vec2; drag: Vec2 };   // contact = world point on your pen, drag = pointer end − start
    biro_forfeit: { matchId: string };
    biro_rematch_request: { matchId: string };                    // the match just finished · ack: { started } (true = you were the second to ask)
    biro_rematch_decline: { matchId: string };                    // "no thanks", or leaving the result screen — closes the offer for both

    // Challenges
    challenge_send: { username: string; archetype: ArchetypeId; skin?: SkinId | null; trail?: TrailId | null; message?: string }; // ack: { challenge }
    challenge_list: void;                                         // ack: { incoming: ChallengeView[], outgoing: ChallengeView[] }
    challenge_accept: { challengeId: string };                    // ack: { matchId } — or { matchId: null, waiting: true } when held
    challenge_decline: { challengeId: string };
    challenge_cancel: { challengeId: string };
}

export type AckResponse = ({ success: true } & Record<string, unknown>) | { success: false; error: string };

export type ClientToServerEvents = {
    [K in keyof ClientPayloads]: (payload: unknown, ack?: (res: AckResponse) => void) => void;
};

// ── Views (what clients receive) ────────────────────────────────────────────

export interface PenView {
    player: Seat;
    archetype: ArchetypeId;
    skin: SkinId | null;          // null = default look
    trail: TrailId | null;        // null = no trail
    x: number;
    y: number;
    angle: number;
    length: number;
    width: number;
    offTable: boolean;
}

export interface PlayerView {
    seat: Seat;
    userId: string;
    username: string;
    archetype: ArchetypeId | null; // opponent's pick stays hidden until setup ends
    skin: SkinId | null;           // likewise
    trail: TrailId | null;         // likewise
    ready: boolean;
    connected: boolean;
    reconnectBy: number | null;
}

export interface MatchView {
    id: string;
    phase: BiroPhase;
    you: Seat | null;
    players: [PlayerView, PlayerView];
    round: number;
    maxRounds: number;
    roundsToWin: number;
    scores: { p1: number; p2: number };
    turn: Seat;
    phaseEndsAt: number | null;  // epoch ms — setup deadline / turn deadline / playback end / next round
    roundEndsAt: number | null;  // epoch ms
    pens: PenView[];
}

export interface ChallengeView {
    id: string;
    from: { userId: string; username: string; online: boolean };
    to: { userId: string; username: string };
    archetype: ArchetypeId;
    skin: SkinId | null;
    trail: TrailId | null;
    message: string;
    createdAt: string;
    expiresAt: string;
    // Accepted while the challenger was mid-match: the challengee is waiting for it
    // to end. startsAt is set once the pre-match countdown runs (epoch ms).
    hold: { startsAt: number | null } | null;
}

// The rematch offer after a finished match (managers/rematches.ts). Sent to both
// players whenever it changes; once both have asked, biro_match_found follows instead.
export interface RematchView {
    matchId: string;                    // the match that just finished
    expiresAt: number;                  // epoch ms — the offer closes by itself then
    requested: Seat[];                  // seats (in the finished match) that pressed Rematch
    closed: RematchClosedReason | null; // null = still open
    by: Seat | null;                    // who closed it (null when it expired)
}

export interface ServerToClientEvents {
    pong_check: (data: { serverTime: number }) => void;

    biro_match_found: (data: { match: MatchView }) => void;
    biro_player_ready: (data: { matchId: string; seat: Seat }) => void;
    biro_round_start: (data: { match: MatchView }) => void;
    biro_flick_resolved: (data: {
        matchId: string;
        seat: Seat;
        contact: Vec2;                 // where the server applied the flick (clamped onto the pen)
        drag: Vec2;                    // drag after the server's strength cap
        outcome: "none" | RoundEndReason;
        frames: number[][];            // [x1, y1, a1, x2, y2, a2] every frameMs — interpolate between them
        frameMs: number;
        durationMs: number;            // playback length incl. knockout reveal; hold the last frame after `frames` runs out
        pens: PenView[];               // final authoritative board — snap to this when playback ends
    }) => void;
    biro_turn: (data: { matchId: string; turn: Seat; phaseEndsAt: number; reason: "flick" | "timeout"; missedSeat?: Seat }) => void;
    biro_round_result: (data: {
        matchId: string;
        round: number;
        winnerSeat: Seat | null;       // null = drawn round
        reason: RoundEndReason;
        scores: { p1: number; p2: number };
        nextRoundAt: number | null;    // null when this was the last round
    }) => void;
    biro_match_completed: (data: {
        matchId: string;
        winnerSeat: Seat | null;       // null = drawn match
        winner: { userId: string; username: string } | null;
        reason: MatchEndReason;
        scores: { p1: number; p2: number };
    }) => void;
    // To each player, once the result is saved (shortly after biro_match_completed).
    // Not sent for abandoned matches, which count for nothing.
    biro_match_rewards: (data: {
        matchId: string;
        rating: {
            before: number;            // rounded
            after: number;
            gamesToRank: number;       // rated matches still needed to reach the leaderboard (0 = ranked)
        };
        coins: {
            earned: number;            // from this match, bonus included (0 if you left, or nobody flicked)
            bonus: number;             // the first-win-of-the-day part of `earned`
            balance: number;           // your coins now
        };
    }) => void;
    biro_player_disconnected: (data: { matchId: string; seat: Seat; reconnectBy: number }) => void;
    biro_player_reconnected: (data: { matchId: string; seat: Seat }) => void;
    biro_resume: (data: { match: MatchView }) => void;
    biro_rematch: (data: RematchView) => void;

    challenge_received: (data: ChallengeView) => void;
    challenge_declined: (data: { challengeId: string; by: string }) => void;
    challenge_cancelled: (data: { challengeId: string }) => void;
    challenge_hold: (data: { challengeId: string; startsAt: number | null }) => void;   // to both players
    challenge_hold_ended: (data: { challengeId: string; reason: HoldEndReason }) => void; // challenge is pending again (unless "gone")
}

export interface SocketData {
    user: { id: string; username: string };
}

export type IO = Server<ClientToServerEvents, ServerToClientEvents, {}, SocketData>;
export type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, {}, SocketData>;

// Rooms
export const userRoom = (userId: string) => `user:${userId}`;
export const matchRoom = (matchId: string) => `match:${matchId}`;
