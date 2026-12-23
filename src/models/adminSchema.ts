import mongoose, { HydratedDocument, Schema } from "mongoose";

// Admin site accounts: email + password, separate from game accounts. Created by
// POST /api/admin/signup, which only works while there are no admins: the first
// person to sign up is the admin, and sign-up closes after that.

export interface IAdmin {
    email: string;          // lowercased; not verified
    passwordHash: string;   // scrypt hash, never selected by default
    first?: boolean;        // set on the sign-up account; unique, so two sign-ups at once can't both win
    createdAt: Date;
}

const adminSchema = new Schema<IAdmin>(
    {
        email: { type: String, required: true, unique: true, trim: true, lowercase: true },
        passwordHash: { type: String, required: true, select: false },
        first: { type: Boolean, default: undefined },
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

adminSchema.index({ first: 1 }, { unique: true, partialFilterExpression: { first: true } });

export type AdminDocument = HydratedDocument<IAdmin>;
export const Admin = mongoose.model<IAdmin>("Admin", adminSchema);
