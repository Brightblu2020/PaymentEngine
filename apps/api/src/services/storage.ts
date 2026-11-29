import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../env.js';

const root = () => path.resolve(env.STORAGE_ROOT);

/** Saves a file under STORAGE_ROOT and returns its path relative to the root (what we store in the DB). */
export async function saveFile(relPath: string, data: Buffer): Promise<{ relPath: string; sha256: string }> {
  const abs = resolveStored(relPath);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, data);
  return { relPath, sha256: createHash('sha256').update(data).digest('hex') };
}

export const readStored = (relPath: string) => readFile(resolveStored(relPath));

/** Deletes a stored file. A missing file is not an error. */
export const deleteStored = (relPath: string) => rm(resolveStored(relPath), { force: true });

/** Resolves a stored relative path, refusing anything that escapes STORAGE_ROOT. */
export function resolveStored(relPath: string): string {
  const abs = path.resolve(root(), relPath);
  if (!abs.startsWith(root() + path.sep)) throw new Error('Invalid storage path');
  return abs;
}
