import { describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PNG } from 'pngjs'
import {
  API_IMAGE_MAX_BASE64_SIZE,
  IMAGE_MAX_HEIGHT,
  IMAGE_MAX_WIDTH,
  IMAGE_TARGET_RAW_SIZE,
} from '../../constants/apiLimits.js'
import * as imageProcessor from '../../tools/FileReadTool/imageProcessor.js'
import {
  createBuiltinImageProcessor,
  getImageProcessor,
  parseImageHeaderMetadata,
} from '../../tools/FileReadTool/imageProcessor.js'
import {
  getImageFromClipboard,
  tryReadImageFromPath,
} from '../imagePaste.js'
import {
  compressImageBuffer,
  detectImageFormatFromBuffer,
  ImageResizeError,
  maybeResizeAndDownsampleImageBuffer,
} from '../imageResizer.js'

function createTestPng(width: number, height: number, noisy = false): Buffer {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    if (noisy) {
      // High-entropy pseudo-random pixels to force large PNG size
      const x = (i * 2654435761) >>> 0
      png.data[i] = x & 0xff
      png.data[i + 1] = (x >>> 8) & 0xff
      png.data[i + 2] = (x >>> 16) & 0xff
      png.data[i + 3] = 255
    } else {
      png.data[i] = (i >> 2) & 0xff
      png.data[i + 1] = (i >> 10) & 0xff
      png.data[i + 2] = 128
      png.data[i + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

function createTestBmp24(width: number, height: number): Buffer {
  const rowStride = Math.ceil((width * 3) / 4) * 4
  const pixelDataSize = rowStride * height
  const fileSize = 54 + pixelDataSize
  const buf = Buffer.alloc(fileSize)
  buf.write('BM', 0, 'ascii')
  buf.writeUInt32LE(fileSize, 2)
  buf.writeUInt32LE(54, 10)
  buf.writeUInt32LE(40, 14)
  buf.writeInt32LE(width, 18)
  buf.writeInt32LE(height, 22)
  buf.writeUInt16LE(1, 26)
  buf.writeUInt16LE(24, 28)
  buf.writeUInt32LE(pixelDataSize, 34)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = 54 + y * rowStride + x * 3
      buf[off] = 200 // B
      buf[off + 1] = 100 // G
      buf[off + 2] = 50 // R
    }
  }
  return buf
}

function createTestBmp32(
  pixels: number[],
  masks?: { rgb: [number, number, number]; alpha?: number },
): Buffer {
  // BITMAPINFOHEADER stores RGB masks after the header; V3 embeds RGBA masks.
  const dibSize = masks?.alpha !== undefined ? 56 : 40
  const pixelOffset = 14 + dibSize + (masks && dibSize === 40 ? 12 : 0)
  const bmp = Buffer.alloc(pixelOffset + pixels.length * 4)
  bmp.write('BM')
  bmp.writeUInt32LE(bmp.length, 2)
  bmp.writeUInt32LE(pixelOffset, 10)
  bmp.writeUInt32LE(dibSize, 14)
  bmp.writeInt32LE(pixels.length, 18)
  bmp.writeInt32LE(1, 22)
  bmp.writeUInt16LE(1, 26)
  bmp.writeUInt16LE(32, 28)
  bmp.writeUInt32LE(masks ? 3 : 0, 30)
  bmp.writeUInt32LE(pixels.length * 4, 34)
  masks?.rgb.forEach((mask, i) => bmp.writeUInt32LE(mask, 54 + i * 4))
  if (masks?.alpha !== undefined) bmp.writeUInt32LE(masks.alpha, 66)
  pixels.forEach((pixel, i) => bmp.writeUInt32LE(pixel, pixelOffset + i * 4))
  return bmp
}

describe('4K image resize & clipboard paste (bugs#1999)', () => {
  test('unsupported JPEG resizing preserves an API-sized image and its actual dimensions', async () => {
    const jpeg = readFileSync(new URL('./fixtures/3000x1800.jpg', import.meta.url))
    const processor = spyOn(imageProcessor, 'getImageProcessor').mockResolvedValue(
      createBuiltinImageProcessor({ disableSips: true }),
    )
    try {
      expect(parseImageHeaderMetadata(jpeg)).toEqual({
        width: 3000, height: 1800, format: 'jpeg',
      })
      const resized = await maybeResizeAndDownsampleImageBuffer(jpeg, jpeg.length, 'jpeg')
      expect(resized.buffer).toEqual(jpeg)
      expect(resized.mediaType).toBe('jpeg')
      expect(resized.dimensions).toEqual({
        originalWidth: 3000, originalHeight: 1800,
        displayWidth: 3000, displayHeight: 1800,
      })

      const oversized = Buffer.concat([jpeg, Buffer.alloc(API_IMAGE_MAX_BASE64_SIZE)])
      await expect(
        maybeResizeAndDownsampleImageBuffer(oversized, oversized.length, 'jpeg'),
      ).rejects.toBeInstanceOf(ImageResizeError)
    } finally {
      processor.mockRestore()
    }
  })

  test.each([
    {
      name: 'BI_RGB reserved bytes',
      bmp: createTestBmp32([0x00ff0000, 0x7f00ff00]),
      rgba: [255, 0, 0, 255, 0, 255, 0, 255],
    },
    {
      name: 'BI_BITFIELDS RGB masks',
      bmp: createTestBmp32([0xff0000ff], { rgb: [0xff, 0xff00, 0xff0000] }),
      rgba: [255, 0, 0, 255],
    },
    {
      name: 'BI_BITFIELDS RGBA masks',
      bmp: createTestBmp32([0x800000ff], {
        rgb: [0xff, 0xff00, 0xff0000], alpha: 0xff000000,
      }),
      rgba: [255, 0, 0, 128],
    },
    {
      name: 'BI_BITFIELDS 10-bit channels',
      bmp: createTestBmp32([0xc00003ff], {
        rgb: [0x3ff, 0xffc00, 0x3ff00000], alpha: 0xc0000000,
      }),
      rgba: [255, 0, 0, 255],
    },
  ])('pure-JS BMP decoding honors $name', async ({ bmp, rgba }) => {
    const processor = createBuiltinImageProcessor({ disableSips: true })
    const png = await processor(bmp).png().toBuffer()
    expect([...PNG.sync.read(png).data]).toEqual(rgba)
  })

  test('pure-JS BMP decoding rejects missing or invalid channel masks', async () => {
    const processor = createBuiltinImageProcessor({ disableSips: true })
    const noMasks = createTestBmp32([0xff0000])
    noMasks.writeUInt32LE(3, 30)
    for (const bmp of [
      noMasks,
      createTestBmp32([0xff], { rgb: [0xff, 0xff, 0xff0000] }),
      createTestBmp32([0xff], { rgb: [0xf5, 0xff00, 0xff0000] }),
      createTestBmp32([0xff], { rgb: [0, 0xff00, 0xff0000] }),
    ]) {
      await expect(processor(bmp).png().toBuffer()).rejects.toThrow()
    }
  })

  test('4K screenshot PNG (3840x1916) resizes within 2000x2000px without throwing ImageResizeError', async () => {
    const png4k = createTestPng(3840, 1916)
    expect(png4k.readUInt32BE(16)).toBe(3840)
    expect(png4k.readUInt32BE(20)).toBe(1916)

    const resized = await maybeResizeAndDownsampleImageBuffer(
      png4k,
      png4k.length,
      'png',
    )

    expect(resized.dimensions).toEqual({
      originalWidth: 3840,
      originalHeight: 1916,
      displayWidth: 2000,
      displayHeight: 998,
    })
    expect(resized.buffer.length).toBeLessThanOrEqual(IMAGE_TARGET_RAW_SIZE)
    const actualMime = detectImageFormatFromBuffer(resized.buffer)
    expect(`image/${resized.mediaType}`).toBe(actualMime)
    if (resized.mediaType === 'png') {
      expect(resized.buffer.readUInt32BE(16)).toBeLessThanOrEqual(IMAGE_MAX_WIDTH)
      expect(resized.buffer.readUInt32BE(20)).toBeLessThanOrEqual(IMAGE_MAX_HEIGHT)
    }
  })

  test('high-entropy oversized PNG (>768KB raw) compresses and mediaType matches magic bytes', async () => {
    const noisyPng = createTestPng(1200, 900, true)
    expect(noisyPng.length).toBeGreaterThan(IMAGE_TARGET_RAW_SIZE)

    const resized = await maybeResizeAndDownsampleImageBuffer(
      noisyPng,
      noisyPng.length,
      'png',
    )
    expect(resized.buffer.length).toBeLessThan(noisyPng.length)
    const actualMime = detectImageFormatFromBuffer(resized.buffer)
    expect(`image/${resized.mediaType}`).toBe(actualMime)

    const compressed = await compressImageBuffer(noisyPng, IMAGE_TARGET_RAW_SIZE, 'image/png')
    expect(compressed.mediaType).toBe(
      detectImageFormatFromBuffer(Buffer.from(compressed.base64, 'base64')),
    )
  })

  test('BMP image converts to PNG via getImageProcessor()', async () => {
    const bmp = createTestBmp24(64, 48)
    expect(parseImageHeaderMetadata(bmp)).toEqual({
      width: 64,
      height: 48,
      format: 'bmp',
    })
    const sharp = await getImageProcessor()
    const pngBuf = await sharp(bmp).png().toBuffer()
    expect(detectImageFormatFromBuffer(pngBuf)).toBe('image/png')
    expect(pngBuf.readUInt32BE(16)).toBe(64)
    expect(pngBuf.readUInt32BE(20)).toBe(48)
  })

  test('pure-JS pngjs fallback (disableSips: true) resizes 4K PNG and converts BMP on non-macOS platforms', async () => {
    const pureJsSharp = createBuiltinImageProcessor({ disableSips: true })
    const png4k = createTestPng(3840, 1916)
    const meta = await pureJsSharp(png4k).metadata()
    expect(meta).toEqual({ width: 3840, height: 1916, format: 'png' })

    const resizedBuf = await pureJsSharp(png4k)
      .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
      .toBuffer()
    expect(detectImageFormatFromBuffer(resizedBuf)).toBe('image/png')
    expect(resizedBuf.readUInt32BE(16)).toBe(2000)
    expect(resizedBuf.readUInt32BE(20)).toBe(998)

    const bmp = createTestBmp24(32, 24)
    const bmpPng = await pureJsSharp(bmp).png().toBuffer()
    expect(detectImageFormatFromBuffer(bmpPng)).toBe('image/png')
    expect(bmpPng.readUInt32BE(16)).toBe(32)
    expect(bmpPng.readUInt32BE(20)).toBe(24)
  })

  test('parseImageHeaderMetadata parses JPEG, GIF, and WebP headers accurately', () => {
    // GIF89a 320x240
    const gif = Buffer.alloc(10)
    gif.write('GIF89a', 0, 'ascii')
    gif.writeUInt16LE(320, 6)
    gif.writeUInt16LE(240, 8)
    expect(parseImageHeaderMetadata(gif)).toEqual({
      width: 320,
      height: 240,
      format: 'gif',
    })

    // JPEG with APP0 + SOF0 (1920x1080)
    const jpeg = Buffer.from([
      0xff, 0xd8, // SOI
      0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0 (len 4)
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x04, 0x38, 0x07, 0x80, 0x01, 0x01, 0x11, 0x00, // SOF0: height=1080 (0x0438), width=1920 (0x0780)
      0xff, 0xd9,
    ])
    expect(parseImageHeaderMetadata(jpeg)).toEqual({
      width: 1920,
      height: 1080,
      format: 'jpeg',
    })

    // WebP VP8X (2560x1440)
    const webp = Buffer.alloc(30)
    webp.write('RIFF', 0, 'ascii')
    webp.write('WEBP', 8, 'ascii')
    webp.write('VP8X', 12, 'ascii')
    webp.writeUIntLE(2560 - 1, 24, 3)
    webp.writeUIntLE(1440 - 1, 27, 3)
    expect(parseImageHeaderMetadata(webp)).toEqual({
      width: 2560,
      height: 1440,
      format: 'webp',
    })
  })

  test('getImageFromClipboard succeeds on 4K screenshot and cleans up temp file', async () => {
    if (process.platform !== 'darwin') return
    const png4k = createTestPng(3840, 1916)
    const fakeTmpDir = mkdtempSync(join(tmpdir(), 'loom-clip-ok-'))
    const fakeBinDir = mkdtempSync(join(tmpdir(), 'loom-clip-ok-bin-'))
    const prevTmp = process.env.LOOM_TMPDIR
    const prevPath = process.env.PATH
    const screenshotPath = join(fakeTmpDir, 'claude_cli_latest_screenshot.png')

    try {
      const payloadPath = join(fakeBinDir, 'payload4k.png')
      writeFileSync(payloadPath, png4k)
      const fakeOsascript = join(fakeBinDir, 'osascript')
      writeFileSync(
        fakeOsascript,
        `#!/bin/sh\nif echo "$*" | grep -q "open for access"; then\n  cp "${payloadPath}" "${screenshotPath}"\nfi\nexit 0\n`,
        { mode: 0o755 },
      )
      process.env.LOOM_TMPDIR = fakeTmpDir
      process.env.PATH = `${fakeBinDir}:${prevPath ?? ''}`

      const result = await getImageFromClipboard()
      expect(result).not.toBeNull()
      expect(result!.mediaType).toBe('image/png')
      expect(result!.dimensions).toEqual({
        originalWidth: 3840,
        originalHeight: 1916,
        displayWidth: 2000,
        displayHeight: 998,
      })
      const outBuf = Buffer.from(result!.base64, 'base64')
      expect(outBuf.readUInt32BE(16)).toBe(2000)
      expect(outBuf.readUInt32BE(20)).toBe(998)
      expect(existsSync(screenshotPath)).toBe(false)
    } finally {
      if (prevTmp === undefined) delete process.env.LOOM_TMPDIR
      else process.env.LOOM_TMPDIR = prevTmp
      if (prevPath === undefined) delete process.env.PATH
      else process.env.PATH = prevPath
      rmSync(fakeTmpDir, { recursive: true, force: true })
      rmSync(fakeBinDir, { recursive: true, force: true })
    }
  })

  test('corrupt oversized PNG header throws ImageResizeError from getImageFromClipboard and cleans up temp screenshot file', async () => {
    // Construct a corrupt 3840x2160 PNG header with invalid body so image processing fails
    // and fallback sees overDim=true -> throws ImageResizeError
    const corrupt4kPng = Buffer.alloc(64)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(corrupt4kPng, 0)
    corrupt4kPng.writeUInt32BE(13, 8)
    corrupt4kPng.write('IHDR', 12, 'ascii')
    corrupt4kPng.writeUInt32BE(3840, 16)
    corrupt4kPng.writeUInt32BE(2160, 20)

    const fakeTmpDir = mkdtempSync(join(tmpdir(), 'loom-clip-test-'))
    const fakeBinDir = mkdtempSync(join(tmpdir(), 'loom-clip-bin-'))
    const prevTmp = process.env.LOOM_TMPDIR
    const prevPath = process.env.PATH
    const screenshotPath = join(fakeTmpDir, 'claude_cli_latest_screenshot.png')

    try {
      // Stub osascript / xclip / powershell depending on platform, or test on darwin/linux
      if (process.platform === 'darwin') {
        const payloadPath = join(fakeBinDir, 'payload.png')
        writeFileSync(payloadPath, corrupt4kPng)
        const fakeOsascript = join(fakeBinDir, 'osascript')
        writeFileSync(
          fakeOsascript,
          `#!/bin/sh\nif echo "$*" | grep -q "open for access"; then\n  cp "${payloadPath}" "${screenshotPath}"\nfi\nexit 0\n`,
          { mode: 0o755 },
        )
        process.env.LOOM_TMPDIR = fakeTmpDir
        process.env.PATH = `${fakeBinDir}:${prevPath ?? ''}`

        await expect(getImageFromClipboard()).rejects.toBeInstanceOf(ImageResizeError)
        // Wait briefly for fire-and-forget deleteFile or synchronous unlink
        await new Promise(r => setTimeout(r, 50))
        expect(existsSync(screenshotPath)).toBe(false)
      }
    } finally {
      if (prevTmp === undefined) delete process.env.LOOM_TMPDIR
      else process.env.LOOM_TMPDIR = prevTmp
      if (prevPath === undefined) delete process.env.PATH
      else process.env.PATH = prevPath
      rmSync(fakeTmpDir, { recursive: true, force: true })
      rmSync(fakeBinDir, { recursive: true, force: true })
    }
  })

  test('small BMP converts to PNG in both maybeResizeAndDownsampleImageBuffer and compressImageBuffer', async () => {
    const bmp = createTestBmp24(40, 30)
    const resized = await maybeResizeAndDownsampleImageBuffer(
      bmp,
      bmp.length,
      'bmp',
    )
    expect(resized.mediaType).toBe('png')
    expect(detectImageFormatFromBuffer(resized.buffer)).toBe('image/png')

    const compressed = await compressImageBuffer(
      bmp,
      IMAGE_TARGET_RAW_SIZE,
      'image/bmp',
    )
    expect(compressed.mediaType).toBe('image/png')
    expect(
      detectImageFormatFromBuffer(Buffer.from(compressed.base64, 'base64')),
    ).toBe('image/png')
  })

  test('truncated oversized BMP and corrupt oversized JPEG throw ImageResizeError', async () => {
    // Truncated 3840x2160 BMP header (only 54 bytes, no pixel data)
    const truncatedBmp = Buffer.alloc(54)
    truncatedBmp.write('BM', 0, 'ascii')
    truncatedBmp.writeUInt32LE(54 + 3840 * 2160 * 3, 2)
    truncatedBmp.writeUInt32LE(54, 10)
    truncatedBmp.writeUInt32LE(40, 14)
    truncatedBmp.writeInt32LE(3840, 18)
    truncatedBmp.writeInt32LE(2160, 22)
    truncatedBmp.writeUInt16LE(1, 26)
    truncatedBmp.writeUInt16LE(24, 28)

    await expect(
      maybeResizeAndDownsampleImageBuffer(
        truncatedBmp,
        truncatedBmp.length,
        'bmp',
      ),
    ).rejects.toBeInstanceOf(ImageResizeError)

    // Corrupt 3840x2160 JPEG header (SOI + SOF0 with 3840x2160, truncated scan data)
    const corruptJpeg = Buffer.from([
      0xff, 0xd8, // SOI
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x08, 0x70, 0x0f, 0x00, 0x01, 0x01, 0x11, 0x00, // SOF0: height=2160 (0x0870), width=3840 (0x0f00)
    ])
    // A decoder failure must not be treated as an unavailable codec. Simulate
    // that failure explicitly so this assertion also runs without macOS/sips.
    const processor = spyOn(imageProcessor, 'getImageProcessor').mockResolvedValue(
      input => {
        const instance = createBuiltinImageProcessor({ disableSips: true })(input)
        instance.toBuffer = async () => {
          throw new Error('Input buffer contains corrupt image')
        }
        return instance
      },
    )
    try {
      await expect(
        maybeResizeAndDownsampleImageBuffer(
          corruptJpeg,
          corruptJpeg.length,
          'jpeg',
        ),
      ).rejects.toBeInstanceOf(ImageResizeError)
    } finally {
      processor.mockRestore()
    }
  })

  test('tryReadImageFromPath rethrows ImageResizeError for corrupt oversized image file', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'loom-path-test-'))
    const badPngPath = join(tmpDir, 'bad-4k.png')
    try {
      const corrupt4kPng = Buffer.alloc(64)
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(
        corrupt4kPng,
        0,
      )
      corrupt4kPng.writeUInt32BE(13, 8)
      corrupt4kPng.write('IHDR', 12, 'ascii')
      corrupt4kPng.writeUInt32BE(3840, 16)
      corrupt4kPng.writeUInt32BE(2160, 20)
      writeFileSync(badPngPath, corrupt4kPng)

      await expect(tryReadImageFromPath(badPngPath)).rejects.toBeInstanceOf(
        ImageResizeError,
      )
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
