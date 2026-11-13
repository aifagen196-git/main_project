// Prints the service key for the jobs database's REST API (a JWT signed with
// JOBS_DB_JWT_SECRET that tells PostgREST to act as service_role).
//
// Run on the server from the project folder, so the secret never leaves it:
//   docker run --rm --env-file .env -v "$PWD/jobs-db:/w:ro" node:22-alpine node /w/make-key.mjs
//
// The key does not expire. To revoke it, change JOBS_DB_JWT_SECRET, restart
// jobs-rest, and make a new key.
import crypto from "node:crypto";

const secret = process.env.JOBS_DB_JWT_SECRET;
if (!secret || secret.length < 32) {
  console.error("JOBS_DB_JWT_SECRET must be set and at least 32 characters long.");
  process.exit(1);
}

const part = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
const header = part({ alg: "HS256", typ: "JWT" });
const payload = part({ role: "service_role", iss: "aifagen-jobs-db", iat: Math.floor(Date.now() / 1000) });
const signature = crypto.createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");

console.log(`${header}.${payload}.${signature}`);
