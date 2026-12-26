// One-time approval codes for orders, used when the client cannot show the person a question.
import { randomInt } from "node:crypto";

const TTL_MS = 10 * 60_000;
const MAX_PENDING = 1000;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Each code belongs to one exact set of order details. It works once, for 10 minutes, and a wrong attempt uses it up. */
export class Approvals {
  readonly #pending = new Map<string, { code: string; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(details: string): string {
    for (const [key, p] of this.#pending) if (p.expiresAt <= this.now()) this.#pending.delete(key);
    this.#pending.delete(details);
    const oldest = this.#pending.keys().next();
    if (this.#pending.size >= MAX_PENDING && !oldest.done) this.#pending.delete(oldest.value);
    const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    this.#pending.set(details, { code, expiresAt: this.now() + TTL_MS });
    return code;
  }

  redeem(details: string, code: string): boolean {
    const p = this.#pending.get(details);
    this.#pending.delete(details);
    return p !== undefined && p.expiresAt > this.now() && p.code === code.trim().toUpperCase();
  }
}
