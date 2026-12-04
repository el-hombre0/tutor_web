import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DataSource } from 'typeorm';
import { activeRoles } from '../auth/account-access.js';
import {
  assertMaterialAccess, materialActorSql, materialPermissionSql, requireMaterialPermission, type MaterialGrant,
} from './material-access.js';
import { privateFileStorageToken, type PrivateFileStorage } from './private-file-storage.js';

interface MaterialSummary {
  id: string;
  ownerId: string;
  title: string;
  createdAt: string;
}

interface MaterialFile {
  name: string;
  mediaType: string;
  sizeBytes: number;
}

export interface MaterialCard extends MaterialSummary {
  currentVersion: {
    id: string;
    versionNumber: number;
    authorId: string;
    createdAt: string;
    body: string | null;
    file: MaterialFile | null;
  };
}

export interface MaterialPage {
  materials: MaterialSummary[];
  total: number;
}

export interface MaterialDownload extends MaterialFile {
  stream: Readable;
}

export interface PublishedMaterialVersion {
  materialId: string;
  versionId: string;
  versionNumber: number;
}

@Injectable()
export class MaterialLibrary {
  constructor(
    @Inject(DataSource) private readonly db: Pick<DataSource, 'query' | 'transaction'>,
    @Inject(privateFileStorageToken()) private readonly storage: Pick<PrivateFileStorage, 'read'>,
  ) {}

  /** Creates a private text material with its first version in one transaction. */
  async create(userId: string, title: string, body: string): Promise<PublishedMaterialVersion> {
    return this.db.transaction(async tx => {
      const versionId = randomUUID();
      const materialId = await insertMaterial(tx, userId, title, versionId);
      await tx.query(
        'INSERT INTO material_versions (material_id,id,author_id,version_number,body) VALUES ($1,$2,$3,1,$4)',
        [materialId, versionId, userId, body],
      );
      return { materialId, versionId, versionNumber: 1 };
    });
  }

  /** Searches the current content and pages only the rows visible to the active account. */
  async list(userId: string, q: string, limit: number, offset: number): Promise<MaterialPage> {
    const [page]: { materials: MaterialSummary[]; total: string }[] = await this.db.query(
      `${materialActorSql()}, visible AS (
         SELECT ${summaryColumns()} FROM materials m
         JOIN material_versions v ON v.material_id=m.id AND v.id=m.current_version_id
         LEFT JOIN material_files f ON f.id=v.file_id
         WHERE ${materialPermissionSql('read')} AND (
           $2='' OR strpos(lower(m.title), lower($2))>0 OR strpos(lower(v.body), lower($2))>0
                 OR strpos(lower(f.original_name), lower($2))>0
         )
       )
       SELECT (SELECT count(*) FROM visible) AS total,
         COALESCE((
           SELECT jsonb_agg(page ORDER BY "createdAt" DESC, id DESC)
           FROM (SELECT * FROM visible ORDER BY "createdAt" DESC, id DESC LIMIT $3 OFFSET $4) page
         ), '[]'::jsonb) AS materials`,
      [userId, q, limit, offset],
    );
    return { materials: page.materials, total: Number(page.total) };
  }

  /** Returns the current version and attachment metadata for a visible material. */
  async get(userId: string, materialId: string): Promise<MaterialCard> {
    const [row]: (Omit<MaterialCard, 'createdAt'> & { allowed: boolean; createdAt: Date })[] = await this.db.query(
      `${materialActorSql()}
       SELECT ${summaryColumns()}, permission.allowed,
         jsonb_build_object('id', v.id, 'versionNumber', v.version_number, 'authorId', v.author_id,
           'createdAt', v.created_at, 'body', v.body, 'file', CASE WHEN f.id IS NOT NULL THEN
             jsonb_build_object('name', f.original_name, 'mediaType', f.media_type, 'sizeBytes', f.size_bytes)
           END) AS "currentVersion"
       FROM materials m
       CROSS JOIN LATERAL (SELECT ${materialPermissionSql('read')} AS allowed) permission
       LEFT JOIN material_versions v ON permission.allowed AND v.material_id=m.id AND v.id=m.current_version_id
       LEFT JOIN material_files f ON f.id=v.file_id WHERE m.id=$2`,
      [userId, materialId],
    );
    const { allowed: _allowed, ...card } = requireMaterialPermission(row);
    return { ...card, createdAt: card.createdAt.toISOString() };
  }

  /** Opens a current or historical attachment only after checking download permission on its material. */
  async download(userId: string, materialId: string, versionId?: string): Promise<MaterialDownload> {
    const [row]: {
      allowed: boolean; storage_key: string | null; original_name: string; media_type: string; size_bytes: string;
    }[] = await this.db.query(
      `${materialActorSql()}
       SELECT permission.allowed, f.storage_key, f.original_name, f.media_type, f.size_bytes
       FROM materials m
       CROSS JOIN LATERAL (SELECT ${materialPermissionSql('download')} AS allowed) permission
       LEFT JOIN material_versions v ON permission.allowed AND v.material_id=m.id AND v.id=COALESCE($3::uuid, m.current_version_id)
       LEFT JOIN material_files f ON f.id=v.file_id WHERE m.id=$2`,
      [userId, materialId, versionId ?? null],
    );
    const file = requireMaterialPermission(row);
    if (!file.storage_key) throw new NotFoundException('Вложение не найдено');
    try {
      return {
        name: file.original_name, mediaType: file.media_type, sizeBytes: Number(file.size_bytes),
        stream: await this.storage.read(file.storage_key),
      };
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT') {
        throw new NotFoundException('Вложение не найдено');
      }
      throw error;
    }
  }

  /** Lists explicit grants for the material owner. */
  async grants(userId: string, materialId: string): Promise<MaterialGrant[]> {
    const [row]: { allowed: boolean; grants: MaterialGrant[] }[] = await this.db.query(
      `${materialActorSql()}
       SELECT ${materialPermissionSql('manageAccess')} AS allowed,
         COALESCE((
           SELECT jsonb_agg(grant_row ORDER BY target, id, action) FROM (
             SELECT CASE WHEN user_id IS NULL THEN 'group' ELSE 'user' END AS target,
                    COALESCE(user_id,class_id) AS id, action FROM material_grants WHERE material_id=m.id
           ) grant_row
         ), '[]'::jsonb) AS grants
       FROM materials m WHERE m.id=$2`,
      [userId, materialId],
    );
    return requireMaterialPermission(row).grants;
  }

  /** Grants one action to a user or live group, or revokes the exact grant. */
  async setGrant(userId: string, materialId: string, grant: MaterialGrant, enabled: boolean): Promise<void> {
    await this.db.transaction(async tx => {
      await assertMaterialAccess(tx, materialId, userId, 'manageAccess', true);
      const user = grant.target === 'user';
      const column = user ? 'user_id' : 'class_id';
      if (enabled) {
        const [target]: unknown[] = await tx.query(user
          ? 'SELECT id FROM users WHERE id=$1 AND is_active AND blocked_at IS NULL AND deleted_at IS NULL FOR SHARE'
          : 'SELECT id FROM classes WHERE id=$1 AND deleted_at IS NULL FOR SHARE', [grant.id]);
        if (!target) throw new NotFoundException('Получатель права не найден');
        await tx.query(`INSERT INTO material_grants (material_id,${column},action) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
          [materialId, grant.id, grant.action]);
      } else {
        await tx.query(`DELETE FROM material_grants WHERE material_id=$1 AND ${column}=$2 AND action=$3`,
          [materialId, grant.id, grant.action]);
      }
    });
  }
}

/** Inserts the private material header inside the transaction that creates its first version. */
export async function insertMaterial(db: Pick<DataSource, 'query'>, userId: string, title: string, versionId: string): Promise<string> {
  await activeRoles(db, userId);
  const [{ id }]: { id: string }[] = await db.query(
    'INSERT INTO materials (owner_id,title,current_version_id) VALUES ($1,$2,$3) RETURNING id', [userId, title, versionId],
  );
  return id;
}

function summaryColumns(): string {
  return 'm.id, m.owner_id AS "ownerId", m.title, m.created_at AS "createdAt"';
}
