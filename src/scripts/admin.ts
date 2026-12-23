// Admin site accounts. The admin signs up on the admin site (the first sign-up wins,
// then sign-up closes); this script is for looking and for getting back in.
//
//   npm run admin -- list             → the admin accounts
//   npm run admin -- remove <email>   → deletes that admin; with none left, sign-up opens again
//
// Runs against MONGO_URI (the same database as the server). Forgot the password?
// Remove the account, then sign up again on the admin site.

import mongoose from "mongoose";
import { env } from "../config/env";
import { Admin } from "../models/adminSchema";

async function main() {
    const [command, email] = process.argv.slice(2);
    if (!["list", "remove"].includes(command) || (command === "remove" && !email)) {
        console.log("Usage: npm run admin -- list | remove <email>");
        process.exitCode = 1;
        return;
    }

    await mongoose.connect(env.mongoUri);
    console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}\n`);

    if (command === "list") {
        const admins = await Admin.find().sort({ _id: 1 }).select("email createdAt").lean();
        console.log(admins.length ? admins.map((a) => `  ${a.email}  (since ${a.createdAt.toISOString().slice(0, 10)})`).join("\n") : "  (no admins: sign-up is open)");
        return;
    }

    const removed = await Admin.findOneAndDelete({ email: email.trim().toLowerCase() }).lean();
    if (!removed) {
        console.log(`No admin with the email ${email}.`);
        process.exitCode = 1;
        return;
    }
    const left = await Admin.countDocuments({});
    console.log(`Removed ${removed.email}. Their admin site session stops working straight away.`);
    console.log(left === 0 ? "No admins left, so sign-up is open again on the admin site." : `${left} admin(s) left.`);
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
