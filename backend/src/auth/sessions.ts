import { createHash, randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { HttpError } from "../lib/http.js";

export const SESSION_COOKIE = "docchat_session";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function createSession(res: Response, userId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + config.SESSION_TTL_DAYS * 86_400_000);
  await pool.query("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1,$2,$3)", [
    sha256(token),
    userId,
    expires,
  ]);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.COOKIE_SECURE,
    expires,
    path: "/",
  });
}

export async function destroySession(req: Request, res: Response): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) await pool.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Resolves the session cookie to req.userId. Does not reject anonymous requests. */
export async function loadSession(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string" && token.length > 0) {
    const { rows } = await pool.query<{ user_id: string }>(
      "SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()",
      [sha256(token)],
    );
    if (rows[0]) req.userId = rows[0].user_id;
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.userId) throw new HttpError(401, "Please sign in.", "unauthenticated");
  next();
}

/**
 * CSRF defence for cookie auth: state-changing requests must come from our own origin.
 * SameSite=Lax already blocks cross-site POSTs in modern browsers; this covers the rest.
 */
export function checkOrigin(req: Request, _res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (origin && origin !== config.APP_ORIGIN) {
    throw new HttpError(403, "Cross-origin request blocked.", "bad_origin");
  }
  next();
}
