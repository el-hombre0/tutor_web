import { lstat, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface PrivateFileStorage {
  /** Opens a private object for server-side streaming. */
  read(key: string): Promise<Readable>;
  /** Writes a new object, removing partial bytes if the stream fails or is cancelled. */
  write(key: string, content: AsyncIterable<Buffer>, signal: AbortSignal): Promise<void>;
  /** Removes an object after publication fails. */
  remove(key: string): Promise<void>;
}

/** Identifies the private storage provider in Nest's dependency container. */
export function privateFileStorageToken(): string {
  return 'PrivateFileStorage';
}

export class LocalPrivateFileStorage implements PrivateFileStorage {
  private constructor(private readonly directory: string) {}

  /** Opens a directory owned by the API user and accessible only to that user. */
  static async create(directory: string): Promise<LocalPrivateFileStorage> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const metadata = await lstat(directory);
    if (!metadata.isDirectory() || (metadata.mode & 0o077) !== 0 ||
        (process.getuid && metadata.uid !== process.getuid())) {
      throw new Error('MATERIAL_STORAGE_DIR must be a private directory owned by the API user');
    }
    return new LocalPrivateFileStorage(directory);
  }

  /** Opens a private object by its server-generated key. */
  async read(key: string): Promise<Readable> {
    const file = await open(this.objectPath(key), 'r');
    return file.createReadStream();
  }

  /** Streams a new private object to disk and waits for the file to flush and close. */
  async write(key: string, content: AsyncIterable<Buffer>, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const file = await open(this.objectPath(key), 'wx', 0o600);
    try {
      await pipeline(content, file.createWriteStream({ flush: true }), { signal });
    } catch (error) {
      await this.remove(key);
      throw error;
    }
  }

  /** Deletes an object by its server-generated key. */
  async remove(key: string): Promise<void> {
    await rm(this.objectPath(key), { force: true });
  }

  private objectPath(key: string): string {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key)) {
      throw new Error('Invalid private object key');
    }
    return join(this.directory, key);
  }
}
