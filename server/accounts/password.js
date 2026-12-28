const { randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");

const derive = promisify(scrypt);
const settings = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const placeholder = { salt: randomBytes(16).toString("hex"), key: randomBytes(32).toString("hex") };
let active = 0;

// Bound concurrent memory use, including requests for unknown usernames.
async function keyFor(password, salt) {
  if (active >= 2) throw Object.assign(new Error("Sign-in is busy. Please try again shortly."), { accountStatus: 429 });
  active++;
  try { return await derive(password, Buffer.from(salt, "hex"), 32, settings); }
  finally { active--; }
}

async function createPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const key = await keyFor(password, salt);
  return { algorithm: "scrypt-v1", salt, key: key.toString("hex") };
}

async function matchesPassword(password, stored) {
  const record = stored?.algorithm === "scrypt-v1" ? stored : placeholder;
  const key = await keyFor(password, record.salt);
  return timingSafeEqual(key, Buffer.from(record.key, "hex")) && record !== placeholder;
}

module.exports = { createPassword, matchesPassword };
