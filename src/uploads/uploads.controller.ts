import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import multer from 'multer'
import { z } from 'zod'
import type { SessionUser } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { AuthAny } from '../auth/roles.decorator'
import { ApiException } from '../common/api-exception'
import { ZodPipe } from '../common/zod.pipe'
import { MAX_UPLOAD_BYTES, UPLOAD_FOLDERS, UploadsService, canUploadTo } from './uploads.service'
import type { SignResult, UploadFolder } from './uploads.service'

const FOLDER_MESSAGE = 'Choose categories, brands, products, receipts or slides'
const signSchema = z.object({ folder: z.enum(UPLOAD_FOLDERS, FOLDER_MESSAGE) })

function assertFolderAllowed(actor: SessionUser, folder: UploadFolder): void {
  if (!canUploadTo(actor.role, folder)) throw new ApiException(403, 'FORBIDDEN', 'You do not have access to this')
}

/** One `file` part (max 5 MB) plus small text fields, kept in memory. */
const parseMultipart = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, fieldSize: 1024, parts: 8 },
}).single('file')

function readMultipart(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    parseMultipart(req, res, (err: unknown) => {
      if (!err) return resolve()
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return reject(new ApiException(400, 'BAD_FILE', 'Images can be at most 5 MB', { file: 'Images can be at most 5 MB' }))
      }
      reject(new ApiException(400, 'BAD_FILE', 'Send one image in the "file" field', { file: 'Send one image' }))
    })
  })
}

@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post('sign')
  @HttpCode(200)
  @AuthAny('catalog.edit', 'purchasing.manage', 'expenses.edit', 'content.edit')
  sign(@Body(new ZodPipe(signSchema)) body: { folder: UploadFolder }, @CurrentUser() actor: SessionUser): SignResult {
    assertFolderAllowed(actor, body.folder)
    return this.uploads.sign(body.folder)
  }

  @Post('local')
  @HttpCode(201)
  @AuthAny('catalog.edit', 'purchasing.manage', 'expenses.edit', 'content.edit')
  async local(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentUser() actor: SessionUser): Promise<{ url: string; publicId: string }> {
    if (!this.uploads.localEnabled()) throw new ApiException(404, 'NOT_FOUND', 'Not found')
    await readMultipart(req, res)
    const folder = signSchema.safeParse({ folder: (req.body as Record<string, unknown> | undefined)?.folder })
    if (!folder.success) throw new ApiException(400, 'VALIDATION', 'Please fix the highlighted fields', { folder: FOLDER_MESSAGE })
    assertFolderAllowed(actor, folder.data.folder)
    const file = (req as Request & { file?: { buffer: Buffer } }).file
    if (!file) throw new ApiException(400, 'BAD_FILE', 'Choose an image to upload', { file: 'Choose an image' })
    return this.uploads.saveLocal(folder.data.folder, file.buffer)
  }

  /** Public: files saved in local mode. Unknown folders, odd names and traversal attempts are a plain 404. */
  @Get(':folder/:file')
  async serve(@Param('folder') folder: string, @Param('file') file: string, @Res() res: Response): Promise<void> {
    const found = await this.uploads.findLocal(folder, file)
    if (!found) throw new ApiException(404, 'NOT_FOUND', 'Not found')
    res.setHeader('Content-Type', found.mime)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.sendFile(found.path)
  }
}
