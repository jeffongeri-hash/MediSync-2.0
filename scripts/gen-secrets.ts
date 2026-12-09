// Prints new demo secrets. Paste them into the host's env. Nothing is written to disk.
import { randomBytes } from "node:crypto";

const b64 = () => randomBytes(32).toString("base64");
console.log(`DATA_KEYS=k1:${b64()}`);
console.log("DATA_KEY_ID=k1");
console.log(`SESSION_SECRET=${b64()}`);
console.log("DEMO_MODE=1");
