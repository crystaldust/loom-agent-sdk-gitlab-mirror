// Bun 1.3.11 StandaloneModuleGraph.zig defines Offsets, CompiledModuleGraphFile
// and the trailer. Use the same section and bounds as the executable loader.
const TRAILER = Buffer.from('\n---- Bun! ----\n')
const OFFSETS_SIZE = 32
const MODULE_SIZE = 52

function check(condition, message) {
  if (!condition) throw new Error(`Invalid Bun standalone executable: ${message}`)
}

function slice(buffer, offset, size) {
  check(Number.isSafeInteger(size) && offset >= 0 && size >= 0 && offset + size <= buffer.length,
    'section or module points outside its container')
  return buffer.subarray(offset, offset + size)
}

function prefixedGraph(section) {
  check(section.length >= 8 && section.readBigUInt64LE() === BigInt(section.length - 8),
    'invalid module graph length prefix')
  return section.subarray(8)
}

function peGraph(executable) {
  const dos = slice(executable, 0, 64)
  check(dos.toString('ascii', 0, 2) === 'MZ', 'missing DOS header')
  const offset = dos.readUInt32LE(60)
  const header = slice(executable, offset, 24)
  check(header.toString('latin1', 0, 4) === 'PE\0\0', 'missing PE header')
  const tableOffset = offset + header.length + header.readUInt16LE(20)
  const sections = slice(executable, tableOffset, header.readUInt16LE(6) * 40)
  for (let entry = 0; entry < sections.length; entry += 40) {
    if (sections.toString('latin1', entry, entry + 8) !== '.bun\0\0\0\0') continue
    const size = sections.readUInt32LE(entry + 8)
    const rawSize = sections.readUInt32LE(entry + 16)
    const rawOffset = sections.readUInt32LE(entry + 20)
    return prefixedGraph(slice(slice(executable, rawOffset, rawSize), 0, size))
  }
  throw new Error('Invalid Bun standalone executable: missing PE .bun section')
}

function machoGraph(executable) {
  const header = slice(executable, 0, 32)
  check(header.readUInt32LE() === 0xfeedfacf, 'missing little-endian Mach-O 64 header')
  const commands = slice(executable, header.length, header.readUInt32LE(20))
  let offset = 0
  for (let i = 0; i < header.readUInt32LE(16); i++) {
    const metadata = slice(commands, offset, 8)
    const size = metadata.readUInt32LE(4)
    check(size >= metadata.length, 'invalid Mach-O load command size')
    const command = slice(commands, offset, size)
    offset += command.length
    if (command.readUInt32LE() !== 0x19) continue // LC_SEGMENT_64
    check(size >= 72, 'invalid Mach-O segment command')
    if (command.toString('latin1', 8, 24).replace(/\0+$/, '') !== '__BUN') continue
    check(command.readUInt32LE(64) === 1 && size === 152, 'unrecognized Mach-O __BUN segment layout')
    const section = command.subarray(72)
    check(section.toString('latin1', 0, 16).replace(/\0+$/, '') === '__bun', 'missing Mach-O __bun section')
    const rawOffset = section.readUInt32LE(48)
    const rawSize = Number(section.readBigUInt64LE(40))
    return prefixedGraph(slice(executable, rawOffset, rawSize))
  }
  throw new Error('Invalid Bun standalone executable: missing Mach-O __BUN segment')
}

export function assertNoEmbeddedSourceMaps(executable, platform) {
  let container
  switch (platform) {
    case 'linux':
      check(executable.length >= 64 && executable.subarray(0, 6).equals(Buffer.from('\x7fELF\x02\x01', 'latin1')),
        'missing little-endian ELF 64 header')
      container = executable.subarray(0, -8)
      check(executable.readBigUInt64LE(container.length) === BigInt(executable.length), 'invalid ELF executable footer')
      break
    case 'win32':
      container = peGraph(executable)
      break
    case 'darwin':
      container = machoGraph(executable)
      break
    default:
      throw new Error(`Unsupported platform for Bun source map verification: ${platform}`)
  }

  const trailerOffset = container.length - TRAILER.length
  const offsetsStart = trailerOffset - OFFSETS_SIZE
  check(slice(container, trailerOffset, TRAILER.length).equals(TRAILER), 'missing module graph trailer')
  const offsets = slice(container, offsetsStart, OFFSETS_SIZE)
  const size = Number(offsets.readBigUInt64LE())
  const graphStart = offsetsStart - size
  check(platform === 'linux' ? graphStart >= 64 : graphStart === 0, 'invalid module graph bounds')
  const graph = slice(container, graphStart, size)
  const modulesOffset = offsets.readUInt32LE(8)
  const modulesSize = offsets.readUInt32LE(12)
  const moduleCount = modulesSize / MODULE_SIZE
  check(Number.isInteger(moduleCount) && moduleCount > 0 && offsets.readUInt32LE(16) < moduleCount,
    'invalid module table size or entry point')
  const modules = slice(graph, modulesOffset, modulesSize)
  const moduleData = graph.subarray(0, modulesOffset)
  for (let entry = 0; entry < modules.length; entry += MODULE_SIZE) {
    const size = modules.readUInt32LE(entry + 20)
    if (size !== 0) throw new Error(`Bun executable contains an embedded source map (${size} bytes in module ${entry / MODULE_SIZE})`)
    const contents = slice(moduleData, modules.readUInt32LE(entry + 8), modules.readUInt32LE(entry + 12))
    if (contents.includes('sourceMappingURL') && /(?:\/\/|\/\*)[#@]\s*sourceMappingURL\s*=\s*data:/.test(contents.toString('utf8'))) {
      throw new Error('Bun executable contains an inline source map in module contents')
    }
  }
  return moduleCount
}
