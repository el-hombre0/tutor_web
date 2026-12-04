import {
  Inject, Injectable, Logger, PayloadTooLargeException, UnsupportedMediaTypeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { DataSource, QueryFailedError } from 'typeorm';
import { assertMaterialAccess } from './material-access.js';
import { insertMaterial, type PublishedMaterialVersion } from './material-library.service.js';
import { materialFileFormat, materialUploadConfigToken, type MaterialUploadConfig } from './material-upload-config.js';
import { privateFileStorageToken, type PrivateFileStorage } from './private-file-storage.js';

export interface MaterialUpload {
  name: string;
  type: string;
  content: AsyncIterable<Buffer>;
  signal: AbortSignal;
}

@Injectable()
export class MaterialUploads {
  private readonly logger = new Logger(MaterialUploads.name);

  constructor(
    @Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>,
    @Inject(privateFileStorageToken()) private readonly storage: Pick<PrivateFileStorage, 'write' | 'remove'>,
    @Inject(materialUploadConfigToken()) private readonly config: MaterialUploadConfig,
  ) {}

  /** Stores a file and publishes the first or next version in a database transaction. */
  async publish(
    userId: string,
    target: { title: string } | { materialId: string },
    upload: MaterialUpload,
  ): Promise<PublishedMaterialVersion> {
    const format = materialFileFormat(upload.type);
    if (!format || !this.config.allowedTypes.includes(upload.type) ||
        !format.extensions.includes(extname(upload.name).toLowerCase())) {
      throw new UnsupportedMediaTypeException('Недопустимый формат файла');
    }
    const existing = 'materialId' in target;
    if (existing) await assertMaterialAccess(this.db, target.materialId, userId, 'edit');

    const key = randomUUID();
    let size = 0;
    await this.storage.write(key, validateContent(
      upload.content, this.config.maxBytes, format.signature, bytes => { size = bytes; },
    ), upload.signal);

    let readyToCommit = false;
    try {
      return await this.db.transaction(async tx => {
        upload.signal.throwIfAborted();
        const versionId = randomUUID();
        const materialId = existing ? target.materialId : await insertMaterial(tx, userId, target.title, versionId);
        if (existing) {
          await assertMaterialAccess(tx, materialId, userId, 'edit', true);
        }
        const [{ id: fileId }]: { id: string }[] = await tx.query(
          'INSERT INTO material_files (storage_key, original_name, media_type, size_bytes) VALUES ($1,$2,$3,$4) RETURNING id',
          [key, upload.name, upload.type, size],
        );
        const [{ version_number: versionNumber }]: { version_number: number }[] = await tx.query(
          `INSERT INTO material_versions (material_id, id, author_id, version_number, file_id)
           SELECT $1, $2, $3, COALESCE(MAX(version_number), 0) + 1, $4
           FROM material_versions WHERE material_id=$1 RETURNING version_number`, [materialId, versionId, userId, fileId]);
        if (existing) {
          await tx.query('UPDATE materials SET current_version_id=$1 WHERE id=$2', [versionId, materialId]);
        }
        upload.signal.throwIfAborted();
        readyToCommit = true;
        return { materialId, versionId, versionNumber };
      });
    } catch (error) {
      // Preserve the completed object if the database might have committed without acknowledging it.
      if (readyToCommit && !constraintFailed(error)) {
        this.logger.error(`Commit outcome is unknown for material object ${key}`, error);
        throw error;
      }
      try {
        await this.storage.remove(key);
      } catch (cleanupError) {
        this.logger.error(`Failed to remove material object ${key}`, cleanupError);
      }
      throw error;
    }
  }
}

function constraintFailed(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const { code } = error.driverError as { code?: string };
  return code?.startsWith('23') ?? false;
}

async function* validateContent(
  chunks: AsyncIterable<Buffer>, maxBytes: number, signature: Buffer, setSize: (size: number) => void,
): AsyncGenerator<Buffer> {
  const prefix = Buffer.alloc(signature.length);
  let size = 0;
  let checked = false;
  for await (const chunk of chunks) {
    const previous = size;
    size += chunk.length;
    if (size > maxBytes) throw new PayloadTooLargeException('Файл превышает допустимый размер');
    if (!checked) {
      chunk.copy(prefix, previous, 0, signature.length - previous);
      if (size >= signature.length) {
        if (!prefix.equals(signature)) throw new UnsupportedMediaTypeException('Содержимое файла не соответствует формату');
        checked = true;
      }
    }
    yield chunk;
  }
  if (!checked) throw new UnsupportedMediaTypeException('Содержимое файла не соответствует формату');
  setSize(size);
}
