import { Buffer } from 'buffer'
import { randomBytes } from 'crypto'
import { writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { isInBundledMode } from '../../utils/bundledMode.js'
import { logForDebugging } from '../../utils/debug.js'
import { execFileNoThrow } from '../../utils/execFileNoThrow.js'
import { getFsImplementation } from '../../utils/fsOperations.js'

export type SharpInstance = {
  metadata(): Promise<{ width: number; height: number; format: string }>
  resize(
    width: number,
    height: number,
    options?: { fit?: string; withoutEnlargement?: boolean },
  ): SharpInstance
  jpeg(options?: { quality?: number }): SharpInstance
  png(options?: {
    compressionLevel?: number
    palette?: boolean
    colors?: number
  }): SharpInstance
  webp(options?: { quality?: number }): SharpInstance
  toBuffer(): Promise<Buffer>
}

export type SharpFunction = (input: Buffer) => SharpInstance

export class UnsupportedImageFormatError extends Error {
  constructor(format: string) {
    super(
      `Built-in PNG processor does not support input format: ${format || 'unknown'}`,
    )
    this.name = 'UnsupportedImageFormatError'
  }
}

type SharpCreatorOptions = {
  create: {
    width: number
    height: number
    channels: 3 | 4
    background: { r: number; g: number; b: number }
  }
}

type SharpCreator = (options: SharpCreatorOptions) => SharpInstance

let imageProcessorModule: { default: SharpFunction } | null = null
let imageCreatorModule: { default: SharpCreator } | null = null

export async function getImageProcessor(): Promise<SharpFunction> {
  if (imageProcessorModule) {
    return imageProcessorModule.default
  }

  if (isInBundledMode()) {
    // Try to load the native image processor first
    try {
      // Use the native image processor module
      const imageProcessor = await import('image-processor-napi')
      const sharp = imageProcessor.sharp || imageProcessor.default
      // Probe that the native binding is actually loadable (not a placeholder)
      if (
        typeof imageProcessor.getNativeModule === 'function' &&
        !imageProcessor.getNativeModule()
      ) {
        throw new Error('Native image processor module not available')
      }
      imageProcessorModule = { default: sharp }
      return sharp
    } catch {
      logForDebugging(
        'Native image processor not available, falling back to sharp',
      )
    }
  }

  // Use sharp for non-bundled builds or as fallback.
  // Single structural cast: our SharpFunction is a subset of sharp's actual type surface.
  try {
    const imported = (await import(
      'sharp'
    )) as unknown as MaybeDefault<SharpFunction>
    const sharp = unwrapDefault(imported)
    imageProcessorModule = { default: sharp }
    return sharp
  } catch {
    // LOOM PATCH: single-file bun --compile binary excludes sharp (--external 'sharp')
    // and does not ship image-processor.node. Fall back to built-in processor
    // (macOS /usr/bin/sips + cross-platform pure-JS pngjs).
    logForDebugging(
      'sharp not available, using built-in fallback image processor',
    )
    const fallback = createBuiltinImageProcessor()
    imageProcessorModule = { default: fallback }
    return fallback
  }
}

export function parseImageHeaderMetadata(buf: Buffer): {
  width: number
  height: number
  format: string
} {
  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR at 16..24
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
      format: 'png',
    }
  }

  // GIF: GIF87a / GIF89a
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return {
      width: buf.readUInt16LE(6),
      height: buf.readUInt16LE(8),
      format: 'gif',
    }
  }

  // BMP: 'BM'
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return {
      width: buf.readInt32LE(18),
      height: Math.abs(buf.readInt32LE(22)),
      format: 'bmp',
    }
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 16 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    const chunk = buf.toString('ascii', 12, 16)
    if (
      chunk === 'VP8 ' &&
      buf.length >= 30 &&
      buf[23] === 0x9d &&
      buf[24] === 0x01 &&
      buf[25] === 0x2a
    ) {
      return {
        width: buf.readUInt16LE(26) & 0x3fff,
        height: buf.readUInt16LE(28) & 0x3fff,
        format: 'webp',
      }
    }
    if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21)
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
        format: 'webp',
      }
    }
    if (chunk === 'VP8X' && buf.length >= 30) {
      return {
        width: buf.readUIntLE(24, 3) + 1,
        height: buf.readUIntLE(27, 3) + 1,
        format: 'webp',
      }
    }
    return { width: 0, height: 0, format: 'webp' }
  }

  // JPEG: FF D8 ... SOF marker
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        offset++
        continue
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset++
      }
      if (offset >= buf.length) break
      const marker = buf[offset]!
      offset++
      if (
        marker === 0xd8 ||
        marker === 0xd9 ||
        (marker >= 0xd0 && marker <= 0xd7) ||
        marker === 0x01
      ) {
        continue
      }
      if (marker === 0xda || offset + 2 > buf.length) break
      const segLen = buf.readUInt16BE(offset)
      if (segLen < 2) break
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 7 <= buf.length) {
          return {
            height: buf.readUInt16BE(offset + 3),
            width: buf.readUInt16BE(offset + 5),
            format: 'jpeg',
          }
        }
        break
      }
      offset += segLen
    }
    return { width: 0, height: 0, format: 'jpeg' }
  }

  return { width: 0, height: 0, format: '' }
}

type ResizeSpec = {
  width: number
  height: number
  options?: { fit?: string; withoutEnlargement?: boolean }
}

type FormatSpec = {
  format: 'png' | 'jpeg' | 'webp'
  quality?: number
  compressionLevel?: number
  palette?: boolean
  colors?: number
}

function bmpChannel(mask: number): (pixel: number) => number {
  if (mask === 0) return () => 255
  let shift = 0
  let max = mask >>> 0
  while ((max & 1) === 0) {
    shift++
    max >>>= 1
  }
  if ((max & (max + 1)) !== 0) {
    throw new Error('Invalid BMP channel mask: bits must be contiguous')
  }
  return pixel => Math.round((((pixel & mask) >>> shift) * 255) / max)
}

function decodeBmpToRgba(buf: Buffer): {
  width: number
  height: number
  data: Buffer
} {
  if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) {
    throw new Error('Invalid BMP header')
  }
  const pixelOffset = buf.readUInt32LE(10)
  const dibSize = buf.readUInt32LE(14)
  const width = buf.readInt32LE(18)
  const rawHeight = buf.readInt32LE(22)
  const topDown = rawHeight < 0
  const height = Math.abs(rawHeight)
  const bpp = buf.readUInt16LE(28)
  const compression = buf.readUInt32LE(30)
  if (
    width <= 0 ||
    height <= 0 ||
    (bpp !== 24 && bpp !== 32) ||
    (compression !== 0 && compression !== 3) ||
    (compression === 3 && bpp !== 32)
  ) {
    throw new Error(`Unsupported BMP format (bpp=${bpp}, compression=${compression})`)
  }
  const bytesPerPixel = bpp / 8
  const rowStride = Math.floor((bpp * width + 31) / 32) * 4
  const minRequiredBytes =
    pixelOffset + (height - 1) * rowStride + width * bytesPerPixel
  if (
    dibSize < 40 ||
    pixelOffset < 14 + dibSize ||
    minRequiredBytes > buf.length
  ) {
    throw new Error('Truncated or corrupt BMP pixel data')
  }
  // BI_RGB uses BGRX, with no alpha. BI_BITFIELDS declares its channel layout.
  let redMask = 0xff0000
  let greenMask = 0xff00
  let blueMask = 0xff
  let alphaMask = 0
  if (compression === 3) {
    if ((dibSize !== 40 && dibSize < 52) || pixelOffset < 66) {
      throw new Error('Missing BMP channel masks')
    }
    redMask = buf.readUInt32LE(54)
    greenMask = buf.readUInt32LE(58)
    blueMask = buf.readUInt32LE(62)
    if (dibSize >= 56) alphaMask = buf.readUInt32LE(66)
    if (
      redMask === 0 ||
      greenMask === 0 ||
      blueMask === 0 ||
      (redMask & greenMask) !== 0 ||
      (redMask & blueMask) !== 0 ||
      (greenMask & blueMask) !== 0 ||
      (alphaMask & (redMask | greenMask | blueMask)) !== 0
    ) {
      throw new Error(
        'Invalid BMP channel masks: RGB must be nonzero and channels must not overlap',
      )
    }
  }
  const red = bmpChannel(redMask)
  const green = bmpChannel(greenMask)
  const blue = bmpChannel(blueMask)
  const alpha = bmpChannel(alphaMask)
  const out = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y
    const rowStart = pixelOffset + srcRow * rowStride
    for (let x = 0; x < width; x++) {
      const si = rowStart + x * bytesPerPixel
      const di = (y * width + x) * 4
      if (bpp === 32) {
        const pixel = buf.readUInt32LE(si)
        out[di] = red(pixel)
        out[di + 1] = green(pixel)
        out[di + 2] = blue(pixel)
        out[di + 3] = alpha(pixel)
      } else {
        out[di] = buf[si + 2]!
        out[di + 1] = buf[si + 1]!
        out[di + 2] = buf[si]!
        out[di + 3] = 255
      }
    }
  }
  return { width, height, data: out }
}

async function processWithSips(
  input: Buffer,
  meta: { width: number; height: number; format: string },
  targetDims: {
    width: number
    height: number
    fitInsideUnknownAspect?: boolean
  } | null,
  formatSpec: FormatSpec | null,
): Promise<Buffer> {
  const fs = getFsImplementation()
  const id = randomBytes(8).toString('hex')
  const inExt = meta.format || 'png'
  const requestedFormat = formatSpec?.format ?? (meta.format || 'png')
  // sips can write png and jpeg natively; map webp/bmp output to jpeg/png
  const sipsFormat =
    requestedFormat === 'jpeg' || requestedFormat === 'webp' ? 'jpeg' : 'png'
  const outExt = sipsFormat === 'jpeg' ? 'jpg' : 'png'
  const inPath = join(tmpdir(), `loom-sips-in-${id}.${inExt}`)
  const outPath = join(tmpdir(), `loom-sips-out-${id}.${outExt}`)

  try {
    writeFileSync(inPath, input)
    const args: string[] = []
    if (targetDims) {
      if (targetDims.fitInsideUnknownAspect) {
        args.push('-Z', String(Math.max(targetDims.width, targetDims.height)))
      } else {
        args.push('-z', String(targetDims.height), String(targetDims.width))
      }
    }
    args.push('-s', 'format', sipsFormat)
    if (sipsFormat === 'jpeg') {
      const quality = formatSpec?.quality ?? 80
      args.push('-s', 'formatOptions', String(quality))
    }
    args.push(inPath, '--out', outPath)

    const res = await execFileNoThrow('/usr/bin/sips', args, {
      useCwd: false,
      timeout: 15_000,
    })
    if (res.code !== 0) {
      throw new Error(`sips failed with code ${res.code}: ${res.stderr}`)
    }
    const outBuf = fs.readFileBytesSync(outPath)
    if (outBuf.length === 0) {
      throw new Error('sips produced empty output')
    }
    return outBuf
  } finally {
    try {
      fs.unlinkSync(inPath)
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(outPath)
    } catch {
      // ignore
    }
  }
}

async function processWithPngjs(
  input: Buffer,
  meta: { width: number; height: number; format: string },
  targetDims: { width: number; height: number } | null,
  formatSpec: FormatSpec | null,
): Promise<Buffer> {
  const pngjsMod = (await import('pngjs')) as {
    PNG: typeof import('pngjs').PNG
    default?: { PNG: typeof import('pngjs').PNG }
  }
  const PNG = pngjsMod.PNG ?? pngjsMod.default!.PNG

  let srcWidth: number
  let srcHeight: number
  let srcData: Buffer
  if (meta.format === 'bmp') {
    const decoded = decodeBmpToRgba(input)
    srcWidth = decoded.width
    srcHeight = decoded.height
    srcData = decoded.data
  } else if (meta.format === 'png') {
    const decoded = PNG.sync.read(input)
    srcWidth = decoded.width
    srcHeight = decoded.height
    srcData = decoded.data
  } else {
    throw new UnsupportedImageFormatError(meta.format)
  }

  const dstW = targetDims ? targetDims.width : srcWidth
  const dstH = targetDims ? targetDims.height : srcHeight
  const dst = new PNG({ width: dstW, height: dstH })

  if (dstW === srcWidth && dstH === srcHeight) {
    srcData.copy(dst.data)
  } else {
    // Area/box-averaged downsampling for crisp text screenshots
    const scaleX = srcWidth / dstW
    const scaleY = srcHeight / dstH
    for (let y = 0; y < dstH; y++) {
      const sy0 = Math.floor(y * scaleY)
      const sy1 = Math.min(srcHeight, Math.max(sy0 + 1, Math.ceil((y + 1) * scaleY)))
      for (let x = 0; x < dstW; x++) {
        const sx0 = Math.floor(x * scaleX)
        const sx1 = Math.min(srcWidth, Math.max(sx0 + 1, Math.ceil((x + 1) * scaleX)))
        let r = 0
        let g = 0
        let b = 0
        let a = 0
        let count = 0
        for (let sy = sy0; sy < sy1; sy++) {
          const rowOff = sy * srcWidth
          for (let sx = sx0; sx < sx1; sx++) {
            const si = (rowOff + sx) * 4
            r += srcData[si]!
            g += srcData[si + 1]!
            b += srcData[si + 2]!
            a += srcData[si + 3]!
            count++
          }
        }
        const di = (y * dstW + x) * 4
        dst.data[di] = Math.round(r / count)
        dst.data[di + 1] = Math.round(g / count)
        dst.data[di + 2] = Math.round(b / count)
        dst.data[di + 3] = Math.round(a / count)
      }
    }
  }

  // Apply color quantization & spatial block coalescing when lossy/palette compression is requested
  const wantsLossy =
    formatSpec?.palette === true ||
    formatSpec?.format === 'jpeg' ||
    formatSpec?.format === 'webp'
  if (wantsLossy) {
    const q = formatSpec?.quality ?? (formatSpec?.colors ? 50 : 80)
    const step = q >= 80 ? 16 : q >= 60 ? 32 : q >= 40 ? 64 : 85
    const block = q >= 80 ? 1 : q >= 40 ? 2 : 4
    for (let y = 0; y < dstH; y++) {
      const sy = block > 1 ? Math.floor(y / block) * block : y
      for (let x = 0; x < dstW; x++) {
        const sx = block > 1 ? Math.floor(x / block) * block : x
        const si = (sy * dstW + sx) * 4
        const di = (y * dstW + x) * 4
        if (si === di) {
          dst.data[di] = Math.min(255, Math.round(dst.data[si]! / step) * step)
          dst.data[di + 1] = Math.min(
            255,
            Math.round(dst.data[si + 1]! / step) * step,
          )
          dst.data[di + 2] = Math.min(
            255,
            Math.round(dst.data[si + 2]! / step) * step,
          )
        } else {
          dst.data[di] = dst.data[si]!
          dst.data[di + 1] = dst.data[si + 1]!
          dst.data[di + 2] = dst.data[si + 2]!
          dst.data[di + 3] = dst.data[si + 3]!
        }
      }
    }
  }

  return PNG.sync.write(dst, {
    deflateLevel: formatSpec?.compressionLevel ?? 9,
    filterType: 4,
  })
}

export function createBuiltinImageProcessor(opts?: {
  disableSips?: boolean
}): SharpFunction {
  return (input: Buffer): SharpInstance => {
    let resizeSpec: ResizeSpec | null = null
    let formatSpec: FormatSpec | null = null

    const instance: SharpInstance = {
      async metadata() {
        const meta = parseImageHeaderMetadata(input)
        if (!meta.format) {
          throw new Error('Unable to determine image format')
        }
        return meta
      },

      resize(width, height, options) {
        resizeSpec = { width, height, options }
        return instance
      },

      jpeg(options) {
        formatSpec = { format: 'jpeg', quality: options?.quality ?? 80 }
        return instance
      },

      png(options) {
        formatSpec = {
          format: 'png',
          compressionLevel: options?.compressionLevel,
          palette: options?.palette,
          colors: options?.colors,
        }
        return instance
      },

      webp(options) {
        formatSpec = { format: 'webp', quality: options?.quality ?? 80 }
        return instance
      },

      async toBuffer() {
        const meta = parseImageHeaderMetadata(input)
        let outW = meta.width
        let outH = meta.height
        let needsResize = false

        if (resizeSpec) {
          if (meta.width > 0 && meta.height > 0) {
            const fit = resizeSpec.options?.fit ?? 'inside'
            if (fit === 'inside') {
              let scale = Math.min(
                resizeSpec.width / meta.width,
                resizeSpec.height / meta.height,
              )
              if (resizeSpec.options?.withoutEnlargement !== false) {
                scale = Math.min(1, scale)
              }
              outW = Math.max(1, Math.round(meta.width * scale))
              outH = Math.max(1, Math.round(meta.height * scale))
            } else {
              outW =
                resizeSpec.options?.withoutEnlargement !== false
                  ? Math.min(meta.width, resizeSpec.width)
                  : resizeSpec.width
              outH =
                resizeSpec.options?.withoutEnlargement !== false
                  ? Math.min(meta.height, resizeSpec.height)
                  : resizeSpec.height
            }
            needsResize = outW !== meta.width || outH !== meta.height
          } else {
            outW = resizeSpec.width
            outH = resizeSpec.height
            needsResize = true
          }
        }

        const fitInsideUnknownAspect =
          Boolean(resizeSpec) &&
          (meta.width <= 0 || meta.height <= 0) &&
          (resizeSpec?.options?.fit ?? 'inside') === 'inside'
        const targetDims = needsResize
          ? { width: outW, height: outH, fitInsideUnknownAspect }
          : null
        if (!targetDims && !formatSpec && meta.format !== 'bmp') {
          return input
        }

        if (process.platform === 'darwin' && !opts?.disableSips) {
          try {
            return await processWithSips(input, meta, targetDims, formatSpec)
          } catch (err) {
            if (meta.format !== 'png' && meta.format !== 'bmp') {
              throw err
            }
            logForDebugging(`sips fallback failed, trying pngjs: ${err}`)
          }
        }

        return processWithPngjs(input, meta, targetDims, formatSpec)
      },
    }

    return instance
  }
}

/**
 * Get image creator for generating new images from scratch.
 * Note: image-processor-napi doesn't support image creation,
 * so this always uses sharp directly.
 */
export async function getImageCreator(): Promise<SharpCreator> {
  if (imageCreatorModule) {
    return imageCreatorModule.default
  }

  const imported = (await import(
    'sharp'
  )) as unknown as MaybeDefault<SharpCreator>
  const sharp = unwrapDefault(imported)
  imageCreatorModule = { default: sharp }
  return sharp
}

// Dynamic import shape varies by module interop mode — ESM yields { default: fn }, CJS yields fn directly.
type MaybeDefault<T> = T | { default: T }

function unwrapDefault<T extends (...args: never[]) => unknown>(
  mod: MaybeDefault<T>,
): T {
  return typeof mod === 'function' ? mod : mod.default
}
