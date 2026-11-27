import { randomBytes, scrypt as _scrypt, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 16384;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64, { N });
  return `scrypt$${N}$${salt.toString("base64")}$${key.toString("base64")}`;
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, s, k] = stored.split("$");
  if (alg !== "scrypt" || !n || !s || !k) return false;
  const key = await scrypt(pw, Buffer.from(s, "base64"), 64, { N: Number(n) });
  const expected = Buffer.from(k, "base64");
  return key.length === expected.length && timingSafeEqual(key, expected);
}
export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
export const randomToken = () => randomBytes(32).toString("base64url");
