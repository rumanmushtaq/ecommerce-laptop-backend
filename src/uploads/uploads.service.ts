import { randomBytes } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Injectable } from '@nestjs/common'
import { can } from '../shared'
import type { Permission, Role } from '../shared'
import { config, isProduction } from '../config'
import { ApiException } from '../common/api-exception'
import { cloudinarySignature } from './cloudinary'
import { MIME_BY_EXT, detectImageType } from './image-type'
import type { ImageType } from './image-type'

export const UPLOAD_FOLDERS = ['categories', 'brands', 'products', 'receipts', 'slides'] as const
export type UploadFolder = (typeof UPLOAD_FOLDERS)[number]
/** Who may upload into a folder: expense receipts need expenses.edit, slider pictures content.edit, catalog pictures catalog.edit or purchasing.manage. */
export const FOLDER_PERMISSIONS: Record<UploadFolder, Permission[]> = {
  categories: ['catalog.edit', 'purchasing.manage'],
  brands: ['catalog.edit', 'purchasing.manage'],
  products: ['catalog.edit', 'purchasing.manage'],
  receipts: ['expenses.edit'],
  slides: ['content.edit'],
}

export function canUploadTo(role: Role, folder: UploadFolder): boolean {
  return FOLDER_PERMISSIONS[folder].some((p) => can(role, p))
}
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024

export type SignResult =
  | { mode: 'cloudinary'; cloudName: string; apiKey: string; timestamp: number; signature: string; folder: UploadFolder }
  | { mode: 'local' }

/** Stored names look like "c<time><random>.png": lower-case letters and digits, then a known extension. */
const STORED_NAME = /^[a-z0-9]{8,64}\.(jpg|png|webp|avif)$/

function newFileId(): string {
  return `c${Date.now().toString(36)}${randomBytes(8).toString('hex')}`
}

@Injectable()
export class UploadsService {
  /** Read on every call (not cached) so the mode follows the current config. */
  private cloudinary(): { cloudName: string; apiKey: string; apiSecret: string } | null {
    const { CLOUDINARY_CLOUD_NAME: cloudName, CLOUDINARY_API_KEY: apiKey, CLOUDINARY_API_SECRET: apiSecret } = config
    return cloudName && apiKey && apiSecret ? { cloudName, apiKey, apiSecret } : null
  }

  /** Local mode is for development: off when Cloudinary is configured or in production. */
  localEnabled(): boolean {
    return !this.cloudinary() && !isProduction
  }

  sign(folder: UploadFolder, now = Date.now()): SignResult {
    const c = this.cloudinary()
    if (!c) return { mode: 'local' }
    const timestamp = Math.floor(now / 1000)
    return {
      mode: 'cloudinary',
      cloudName: c.cloudName,
      apiKey: c.apiKey,
      timestamp,
      signature: cloudinarySignature({ folder, timestamp }, c.apiSecret),
      folder,
    }
  }

  /** Checks the bytes and writes `<UPLOAD_DIR>/<folder>/<id>.<ext>`. */
  async saveLocal(folder: UploadFolder, data: Buffer): Promise<{ url: string; publicId: string }> {
    if (data.length === 0) throw new ApiException(400, 'BAD_FILE', 'The file is empty')
    if (data.length > MAX_UPLOAD_BYTES) throw new ApiException(400, 'BAD_FILE', 'Images can be at most 5 MB')
    const type = detectImageType(data)
    if (!type) throw new ApiException(400, 'BAD_FILE', 'Upload a JPEG, PNG, WebP or AVIF image')
    const dir = path.join(config.UPLOAD_DIR, folder)
    await mkdir(dir, { recursive: true })
    const name = `${newFileId()}.${type.ext}`
    await writeFile(path.join(dir, name), data, { flag: 'wx' })
    return { url: `/api/uploads/${folder}/${name}`, publicId: `local:${folder}/${name}` }
  }

  /** Absolute path and content type of a stored file, or null (unknown folder, odd name, outside the folder, missing). */
  async findLocal(folder: string, file: string): Promise<{ path: string; mime: ImageType['mime'] } | null> {
    if (!(UPLOAD_FOLDERS as readonly string[]).includes(folder) || !STORED_NAME.test(file)) return null
    const root = path.resolve(config.UPLOAD_DIR)
    const full = path.resolve(root, folder, file)
    if (!full.startsWith(root + path.sep)) return null
    try {
      const s = await stat(full)
      if (!s.isFile()) return null
    } catch {
      return null
    }
    const ext = path.extname(file).slice(1) as ImageType['ext']
    return { path: full, mime: MIME_BY_EXT[ext] }
  }
}
