import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { config } from "../config.js";
import { HttpError, parse, userIdOf, uuidParam } from "../lib/http.js";
import { wakeWorker } from "../ingestion/worker.js";
import {
  createUpload,
  deleteDocument,
  getCurrentFile,
  getDocument,
  listDocuments,
  retryProcessing,
} from "./service.js";
import { absolutePath } from "./storage.js";

export const documentsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

documentsRouter.get("/", async (req, res) => {
  res.json({ documents: await listDocuments(userIdOf(req)) });
});

documentsRouter.post("/", upload.single("file"), async (req, res) => {
  if (!req.file) throw new HttpError(400, "Attach a file in the 'file' field.", "no_file");
  const body = parse(
    z.object({
      mode: z.enum(["auto", "new_version", "new_document"]).default("auto"),
      documentId: uuidParam.optional(),
    }),
    req.body ?? {},
  );
  // Browsers send multipart filenames as latin1; recover the UTF-8 name.
  const filename = Buffer.from(req.file.originalname, "latin1").toString("utf8");
  const result = await createUpload({
    userId: userIdOf(req),
    filename,
    data: req.file.buffer,
    mode: body.mode,
    documentId: body.documentId,
  });
  wakeWorker();
  res.status(201).json(result);
});

documentsRouter.get("/:id", async (req, res) => {
  res.json({ document: await getDocument(userIdOf(req), parse(uuidParam, req.params.id)) });
});

/** The original file, for "open at page N". Served inline but never as HTML. */
documentsRouter.get("/:id/file", async (req, res) => {
  const file = await getCurrentFile(userIdOf(req), parse(uuidParam, req.params.id));
  const isPdf = file.mime_type === "application/pdf";
  const isText = file.mime_type.startsWith("text/");
  // Text of any kind (including .md and .csv) is served as text/plain so it can never render as HTML.
  res.setHeader("Content-Type", isText ? "text/plain; charset=utf-8" : file.mime_type);
  // Chrome's built-in PDF viewer won't render under a sandbox CSP, so PDFs are exempt.
  if (!isPdf) res.setHeader("Content-Security-Policy", "sandbox");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader(
    "Content-Disposition",
    `${isPdf || isText ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
  );
  res.sendFile(absolutePath(file.storage_path));
});

documentsRouter.post("/:id/retry", async (req, res) => {
  await retryProcessing(userIdOf(req), parse(uuidParam, req.params.id));
  wakeWorker();
  res.status(202).json({ ok: true });
});

documentsRouter.delete("/:id", async (req, res) => {
  const result = await deleteDocument(userIdOf(req), parse(uuidParam, req.params.id));
  res.json(result);
});
