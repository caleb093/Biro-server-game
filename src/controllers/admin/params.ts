import { Request } from "express";
import { Types } from "mongoose";
import User from "../../models/userSchema";
import { Admin } from "../../models/adminSchema";

// Shared helpers for the admin controllers: reading query parameters, finding a
// player by id or username, and day boundaries in Nigerian time.

export const DAY_MS = 86_400_000;
const WAT_OFFSET_MS = 3_600_000; // West Africa Time, UTC+1 all year (no daylight saving)
export const WAT_TIMEZONE = "+01:00"; // for MongoDB date expressions

export const isObjectId = (v: string) => /^[a-f0-9]{24}$/i.test(v);

// A query parameter as a trimmed string, or undefined if missing, empty or too long.
export function queryString(req: Request, name: string, max = 100): string | undefined {
    const v = req.query[name];
    if (typeof v !== "string") return undefined;
    const t = v.trim();
    return t && t.length <= max ? t : undefined;
}

// A whole number clamped to [min, max]; `fallback` if missing or not a number.
export function queryInt(req: Request, name: string, min: number, max: number, fallback: number): number {
    const n = Number(queryString(req, name));
    return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export const pageSize = (req: Request) => queryInt(req, "limit", 1, 100, 50);

// Lists are newest first by _id. `before` is the previous page's `nextCursor`
// (the last item's id). Returns undefined for the first page, null if it's malformed.
export function queryBefore(req: Request): Types.ObjectId | undefined | null {
    const v = queryString(req, "before", 24);
    if (v === undefined) return undefined;
    return isObjectId(v) ? new Types.ObjectId(v) : null;
}

// One page of a newest-first list: `limit + 1` were read, so a full page knows
// whether there's more. nextCursor goes in `before` for the next page.
export function pageOf<T extends { _id: Types.ObjectId }>(docs: T[], limit: number) {
    const items = docs.slice(0, limit);
    return { items, nextCursor: docs.length > limit ? items[items.length - 1]._id.toString() : null };
}

// A player given by id or username (usernames are 3–20 characters, so a 24-character
// hex string is always an id). Resolves to their id, or null if there's no such player.
export async function findUserId(ref: string): Promise<Types.ObjectId | null> {
    const query = isObjectId(ref) ? { _id: ref } : { usernameLower: ref.toLowerCase() };
    const user = await User.findOne(query).select("_id").lean();
    return user?._id ?? null;
}

// id → username for a handful of ids (to label lists).
export async function usernamesFor(ids: (Types.ObjectId | string | null | undefined)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id) => id != null).map((id) => id!.toString()))];
    if (unique.length === 0) return new Map();
    const users = await User.find({ _id: { $in: unique } }).select("username").lean();
    return new Map(users.map((u) => [u._id.toString(), u.username]));
}

// id → email for admin ids (models/adminSchema.ts).
export async function adminEmailsFor(ids: (Types.ObjectId | string | null | undefined)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id) => id != null).map((id) => id!.toString()))];
    if (unique.length === 0) return new Map();
    const admins = await Admin.find({ _id: { $in: unique } }).select("email").lean();
    return new Map(admins.map((a) => [a._id.toString(), a.email]));
}

// Midnight (Nigerian time) of the day `atMs` falls on.
export function startOfDay(atMs: number): Date {
    return new Date(Math.floor((atMs + WAT_OFFSET_MS) / DAY_MS) * DAY_MS - WAT_OFFSET_MS);
}

// "YYYY-MM-DD" (Nigerian time), matching the MongoDB dayOf() grouping below.
export const dayKey = (at: Date) => new Date(at.getTime() + WAT_OFFSET_MS).toISOString().slice(0, 10);

// MongoDB expression: the Nigerian-time day of a date field, as "YYYY-MM-DD".
export const dayOf = (field: string) => ({ $dateToString: { format: "%Y-%m-%d", date: field, timezone: WAT_TIMEZONE } });

// The smallest ObjectId created at `at` or later, so { _id: { $gte: idAt(t) } } finds
// documents created since t through the _id index (no date index needed).
export const idAt = (at: Date) => Types.ObjectId.createFromTime(Math.floor(at.getTime() / 1000));
