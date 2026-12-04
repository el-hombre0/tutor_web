import { resolve } from 'node:path';

export interface MaterialUploadConfig {
  directory: string;
  maxBytes: number;
  allowedTypes: readonly string[];
}

/** Identifies the upload configuration in Nest's dependency container. */
export function materialUploadConfigToken(): string {
  return 'MaterialUploadConfig';
}

/** Resolves the supported file extensions and magic bytes for a MIME type. */
export function materialFileFormat(type: string): { extensions: readonly string[]; signature: Buffer } | undefined {
  switch (type) {
    case 'application/pdf': return { extensions: ['.pdf'], signature: Buffer.from('%PDF-') };
    case 'image/png': return { extensions: ['.png'], signature: Buffer.from('89504e470d0a1a0a', 'hex') };
    case 'image/jpeg': return { extensions: ['.jpg', '.jpeg'], signature: Buffer.from('ffd8ff', 'hex') };
    default: return undefined;
  }
}

/** Reads the file storage location, inclusive byte limit and MIME allowlist. */
export function readMaterialUploadConfig(env: NodeJS.ProcessEnv): MaterialUploadConfig {
  const maxBytes = Number(env.MATERIAL_UPLOAD_MAX_BYTES ?? 10 * 1024 * 1024);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error('MATERIAL_UPLOAD_MAX_BYTES must be a positive safe integer');
  }
  const allowedTypes = (env.MATERIAL_UPLOAD_ALLOWED_TYPES ?? 'application/pdf,image/png,image/jpeg')
    .split(',').map(type => type.trim().toLowerCase());
  if (allowedTypes.some(type => !materialFileFormat(type))) {
    throw new Error('MATERIAL_UPLOAD_ALLOWED_TYPES must list supported MIME types');
  }
  const directory = resolve(env.MATERIAL_STORAGE_DIR ?? '.material-objects');
  return { directory, maxBytes, allowedTypes };
}
