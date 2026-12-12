import type { NextFunction, Request, Response } from "express";
import { z } from "zod";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = "Not found") => new HttpError(404, what, "not_found");

/** Parse and validate a request body or params; throws a 400 with readable issues. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const message = result.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    throw new HttpError(400, message, "invalid_input");
  }
  return result.data;
}

export const uuidParam = z.string().uuid();

/** The authenticated user's id. requireAuth guarantees it is present on protected routes. */
export function userIdOf(req: Request): string {
  const id = req.userId;
  if (!id) throw new HttpError(401, "Not signed in", "unauthenticated");
  return id;
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { message: err.message, code: err.code, details: err.details } });
    return;
  }
  // Multer and body-parser errors carry a status.
  const status = (err as { status?: number; statusCode?: number })?.status ?? (err as { statusCode?: number })?.statusCode;
  if (status && status >= 400 && status < 500) {
    res.status(status).json({ error: { message: (err as Error).message } });
    return;
  }
  console.error("[error]", err);
  res.status(500).json({ error: { message: "Something went wrong on our side." } });
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}
