import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { HttpError, parse, userIdOf } from "../lib/http.js";
import { purgeUserFiles } from "../documents/storage.js";
import { getDummyHash, hashPassword, verifyPassword } from "./password.js";
import { createSession, destroySession, requireAuth } from "./sessions.js";

export const authRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { message: "Too many attempts. Try again in a few minutes." } },
});

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, "must be at least 8 characters").max(200),
});

authRouter.post("/signup", authLimiter, async (req, res) => {
  const { email, password } = parse(credentials, req.body);
  const hash = await hashPassword(password);
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users(email, password_hash) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING RETURNING id",
    [email, hash],
  );
  if (!rows[0]) throw new HttpError(409, "An account with this email already exists.", "email_taken");
  await createSession(res, rows[0].id);
  res.status(201).json({ user: { id: rows[0].id, email } });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const { email, password } = parse(credentials.extend({ password: z.string().min(1).max(200) }), req.body);
  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE email = $1",
    [email],
  );
  const user = rows[0];
  const ok = await verifyPassword(password, user?.password_hash ?? (await getDummyHash()));
  if (!user || !ok) throw new HttpError(401, "Email or password is incorrect.", "bad_credentials");
  await createSession(res, user.id);
  res.json({ user: { id: user.id, email } });
});

authRouter.post("/logout", async (req, res) => {
  await destroySession(req, res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const { rows } = await pool.query<{ id: string; email: string }>("SELECT id, email FROM users WHERE id = $1", [
    userIdOf(req),
  ]);
  if (!rows[0]) throw new HttpError(401, "Please sign in.", "unauthenticated");
  res.json({ user: rows[0] });
});

/** Delete the account and everything in it: rows cascade, files are removed from disk. */
authRouter.delete("/account", requireAuth, async (req, res) => {
  const userId = userIdOf(req);
  const { password } = parse(z.object({ password: z.string().min(1) }), req.body);
  const { rows } = await pool.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [
    userId,
  ]);
  if (!rows[0] || !(await verifyPassword(password, rows[0].password_hash))) {
    throw new HttpError(401, "Password is incorrect.", "bad_credentials");
  }
  await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  await purgeUserFiles(userId);
  res.clearCookie("docchat_session", { path: "/" });
  res.status(204).end();
});
