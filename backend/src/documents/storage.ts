import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

/**
 * Uploaded files live on disk under UPLOAD_DIR/<userId>/<versionId>.
 * Paths are built only from server-generated UUIDs, never from the uploaded filename.
 */
const root = () => path.resolve(config.UPLOAD_DIR);

export function storagePathFor(userId: string, versionId: string): string {
  return path.join(userId, versionId);
}

export function absolutePath(storagePath: string): string {
  const full = path.resolve(root(), storagePath);
  if (!full.startsWith(root() + path.sep)) throw new Error("Invalid storage path");
  return full;
}

export async function saveFile(storagePath: string, data: Buffer): Promise<void> {
  const full = absolutePath(storagePath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, data, { flag: "wx" });
}

export async function readFile(storagePath: string): Promise<Buffer> {
  return fs.readFile(absolutePath(storagePath));
}

/** Removes a stored file. Missing files are fine: the goal state is "not on disk". */
export async function removeFile(storagePath: string | null | undefined): Promise<void> {
  if (!storagePath) return;
  await fs.rm(absolutePath(storagePath), { force: true });
}

export async function purgeUserFiles(userId: string): Promise<void> {
  await fs.rm(path.join(root(), userId), { recursive: true, force: true });
}
