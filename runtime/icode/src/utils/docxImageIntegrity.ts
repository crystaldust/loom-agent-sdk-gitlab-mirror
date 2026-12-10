import { crc32 } from 'node:zlib'

// Small images are forwarded unchanged by the shared image processor. Verify
// bounded container framing before forwarding, without decompressing pixels.
function completePng(bytes: Buffer) {
  let haveData = false
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at)
    const end = at + 8 + length
    if (end + 4 > bytes.length) return false
    const type = bytes.toString('latin1', at + 4, at + 8)
    if (at === 8 && (type !== 'IHDR' || length !== 13)) return false
    if (crc32(bytes.subarray(at + 4, end)) !== bytes.readUInt32BE(end)) return false
    if (type === 'IDAT' && length > 0) haveData = true
    if (type === 'IEND') return haveData && length === 0
    at = end + 4
  }
  return false
}

function completeJpeg(bytes: Buffer) {
  let at = 2, inScan = false, haveScanData = false
  while (at < bytes.length) {
    if (inScan) {
      const marker = bytes.indexOf(0xff, at)
      if (marker < 0) return false
      if (marker > at) haveScanData = true
      at = marker
    }
    if (bytes[at] !== 0xff) return false
    do { at++ } while (bytes[at] === 0xff)
    if (at >= bytes.length) return false
    const marker = bytes[at++]!
    if (inScan && marker === 0x00) { haveScanData = true; continue }
    if (inScan && marker >= 0xd0 && marker <= 0xd7) continue
    if (marker === 0xd9) return haveScanData
    if (marker === 0x01) continue // TEM has no segment length.
    if (at + 2 > bytes.length || marker === 0x00 || marker === 0xd8) return false
    const size = bytes.readUInt16BE(at)
    if (size < 2 || at + size > bytes.length) return false
    // Skip entire APP segments, including any EXIF thumbnail and its EOI.
    // Progressive JPEG has multiple SOS segments. DNL can interrupt a scan.
    inScan = marker === 0xda || (inScan && marker === 0xdc)
    at += size
  }
  return false
}

export function validateDocxImage(bytes: Buffer, type: string) {
  const isPng = type === 'image/png'
  const signature = isPng ? '89504e470d0a1a0a' : 'ffd8ff'
  if (!bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex'))) {
    throw new Error('DOCX image bytes do not match the declared PNG or JPEG format.')
  }
  if (!(isPng ? completePng(bytes) : completeJpeg(bytes))) {
    throw new Error('Damaged or incomplete embedded DOCX image.')
  }
}
