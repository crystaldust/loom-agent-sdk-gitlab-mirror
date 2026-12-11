import type { SaxesParser, SaxesTagNS } from 'saxes'
import type { Entry, ZipFile } from 'yauzl'
import { type Media, type Parts, documentRelationships, imageBytes, maxDocument, maxMetadata, parsePart, relNamespaces, withDocx } from './docxPackage.js'

const wordNs = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
])
// In particular, w:tab inside w:pPr defines a tab stop, not a visible tab.
const ignoredWordElements = new Set([
  'pPr', 'rPr', 'tblPr', 'tblGrid', 'tcPr', 'trPr', 'sectPr',
  'del', 'moveFrom', 'object', 'txbxContent',
])
const attr = (tag: SaxesTagNS, key: string) => tag.attributes[key]?.value
const wordAttr = (tag: SaxesTagNS, key: string) =>
  Object.values(tag.attributes).find(a => wordNs.has(a.uri) && a.local === key)?.value
const enabled = (value: string | undefined) => value !== '0' && value !== 'false' && value !== 'off'
const unverifiedStyle = 'DOCX style visibility cannot be verified. Export a copy containing only visible content.'

async function readStyleVisibility(zip: ZipFile, part: Entry | undefined, signal: AbortSignal) {
  type Style = { type?: string; parent?: string; hidden: boolean; conditional: boolean }
  const styles = new Map<string, Style>()
  const defaults = new Map<string, string>()
  let current: Style | undefined
  let depth = 0, defaultsDepth = 0, conditionalDepth = 0
  let hiddenByDefault = false
  if (part) await parsePart(zip, part, maxMetadata, signal, parser => {
    parser.on('opentag', tag => {
      if (++depth > 256 || (depth === 1 && (!wordNs.has(tag.uri) || tag.local !== 'styles'))) {
        throw new Error(unverifiedStyle)
      }
      if (!wordNs.has(tag.uri)) return
      if (depth === 2 && tag.local === 'style') {
        const id = wordAttr(tag, 'styleId')
        if (!id || styles.has(id)) throw new Error(unverifiedStyle)
        const type = wordAttr(tag, 'type')
        current = { type, hidden: false, conditional: false }
        styles.set(id, current)
        const defaultValue = wordAttr(tag, 'default')
        if (type && defaultValue && enabled(defaultValue)) {
          if (defaults.has(type)) throw new Error(unverifiedStyle)
          defaults.set(type, id)
        }
      }
      if (depth === 2 && tag.local === 'docDefaults') defaultsDepth = depth
      if (depth === 3 && tag.local === 'basedOn' && current) current.parent = wordAttr(tag, 'val')
      if (depth === 3 && tag.local === 'tblStylePr' && current) conditionalDepth = depth
      if ((tag.local === 'vanish' || tag.local === 'webHidden') && enabled(wordAttr(tag, 'val'))) {
        if (current) {
          if (conditionalDepth) current.conditional = true
          else current.hidden = true
        } else if (defaultsDepth) hiddenByDefault = true
      }
    })
    parser.on('closetag', () => {
      if (depth === 2) current = undefined
      if (defaultsDepth === depth) defaultsDepth = 0
      if (conditionalDepth === depth) conditionalDepth = 0
      depth--
    })
  })

  const resolved = new Map<string, boolean>()
  function hidden(id: string | undefined): boolean {
    if (!id || !styles.has(id)) return false
    const previous = resolved.get(id)
    if (previous !== undefined) return previous
    const chain = new Set<string>()
    let next: string | undefined = id
    let invisible = false
    while (next) {
      if (chain.has(next)) throw new Error(unverifiedStyle)
      chain.add(next)
      const style: Style | undefined = styles.get(next)
      if (!style) throw new Error(unverifiedStyle)
      if (style.conditional || (style.type === 'table' && style.hidden)) throw new Error(unverifiedStyle)
      invisible ||= style.hidden
      next = style.parent
    }
    resolved.set(id, invisible)
    return invisible
  }

  return { hiddenByDefault, hidden, defaultStyle: (type: string) => hidden(defaults.get(type)) }
}

const drawingNamespace = (part: string) => new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/' + part,
  'http://purl.oclc.org/ooxml/drawingml/' + part,
])
const drawingNs = drawingNamespace('main')
const pictureNs = drawingNamespace('picture')
const wpNs = drawingNamespace('wordprocessingDrawing')
const vmlNs = 'urn:schemas-microsoft-com:vml'
const supportedNamespaces = new Set([...wordNs, ...drawingNs, ...pictureNs, ...wpNs, ...relNamespaces, vmlNs])

// Only one branch of AlternateContent belongs to the visible document.
function compatibilityFilter(parser: SaxesParser<{ xmlns: true }>) {
  const ns = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
  const groups: { depth: number; selected: boolean }[] = []
  return {
    skip(tag: SaxesTagNS, depth: number) {
      if (tag.uri !== ns) return false
      if (tag.local === 'AlternateContent') {
        groups.push({ depth, selected: false })
        return false
      }
      const group = groups.at(-1)
      if (!group || depth !== group.depth + 1 || !['Choice', 'Fallback'].includes(tag.local)) return false
      if (group.selected) return true
      if (tag.local === 'Choice') {
        const required = attr(tag, 'Requires')?.trim()
        if (!required || !required.split(/\s+/).every(p => supportedNamespaces.has(parser.resolve(p) ?? ''))) return true
      }
      group.selected = true
      return false
    },
    close(depth: number) {
      if (groups.at(-1)?.depth === depth) groups.pop()
    },
  }
}

// Accumulate only selected logical lines. Account for separators before allocating them.
function selectedLines(offset: number, limit: number | undefined, maxBytes: number) {
  const startLine = Math.max(1, offset)
  const fragments: string[] = []
  let length = 0, totalLines = 0, numLines = 0, begun = false
  const selected = () => totalLines + 1 >= startLine && (limit === undefined || totalLines + 1 - startLine < limit)
  function check(bytes: number) {
    if (bytes > maxBytes - length) throw new Error('DOCX text exceeds the Read budget. Use offset and limit for fewer lines.')
  }
  function write(s: string) {
    if (!selected()) return
    const newline = !begun && numLines > 0
    const bytes = Buffer.byteLength(s) + (newline ? 1 : 0)
    check(bytes)
    if (newline) fragments.push('\n')
    if (s) fragments.push(s)
    length += bytes
    begun = true
  }
  return {
    write,
    gaps(count: number, separator: '\t' | ' ') {
      if (!selected() || !count) return
      check(count + (!begun && numLines > 0 ? 1 : 0))
      write(separator.repeat(count))
    },
    line() {
      if (selected()) { write(''); numLines++ }
      totalLines++
      begun = false
    },
    result: () => ({ content: fragments.join(''), startLine, numLines, totalLines }),
  }
}

function tableGrid(output: ReturnType<typeof selectedLines>) {
  const rows: { depth: number; hasCell: boolean; after: number }[] = []
  const cells: { depth: number; blocks: number; span: number }[] = []
  let properties: 'tcPr' | 'trPr' | undefined
  // Nested rows are inside one outer cell. Reserve tabs for actual outer columns.
  const gaps = (n: number) => output.gaps(n, rows.length === 1 ? '\t' : ' ')
  return {
    get inCell() { return cells.length !== 0 },
    clearProperties() { properties = undefined },
    property(tag: SaxesTagNS, depth: number, skip: number) {
      const { local } = tag
      if (!skip) {
        if (local === 'tcPr' && cells.at(-1)?.depth === depth - 1) properties = 'tcPr'
        if (local === 'trPr' && rows.at(-1)?.depth === depth - 1) properties = 'trPr'
        return
      }
      // Read only current, direct properties, not saved values inside revision markup.
      if (skip !== 1 || !((properties === 'tcPr' && local === 'gridSpan') ||
          (properties === 'trPr' && (local === 'gridBefore' || local === 'gridAfter')))) return
      const val = Object.values(tag.attributes).find(a => a.uri === tag.uri && a.local === 'val')?.value
      const count = Number(val)
      if (!val || !/^\+?\d+$/.test(val) || !Number.isSafeInteger(count) || (local === 'gridSpan' && count === 0)) {
        throw new Error('Invalid DOCX table column count.')
      }
      if (local === 'gridSpan') cells[cells.length - 1].span = count
      else if (local === 'gridAfter') rows[rows.length - 1].after = count
      else gaps(count)
    },
    open(local: string, depth: number) {
      // A paragraph or nested row is one block of the enclosing cell. Separate
      // it from a preceding block without leaving a separator after the last.
      const parentCell = cells.at(-1)
      if ((local === 'p' || local === 'tr') && parentCell && parentCell.blocks++ > 0) output.write(' ')
      if (local === 'tr') rows.push({ depth, hasCell: false, after: 0 })
      if (local === 'tc') {
        const row = rows.at(-1)
        if (row?.hasCell) gaps(1)
        if (row) row.hasCell = true
        cells.push({ depth, blocks: 0, span: 1 })
      }
    },
    close(local: string) {
      if (local === 'tc') gaps((cells.pop()?.span ?? 1) - 1)
      if (local === 'p' && !cells.length) output.line()
      if (local === 'tr') {
        gaps(rows.at(-1)?.after ?? 0)
        rows.pop()
        if (!rows.length) output.line()
      }
    },
  }
}

// Non-visual properties precede the picture data. Limit their effect to the
// owning frame or picture so a hidden sibling cannot shift visible image IDs.
function drawingVisibility() {
  let hiddenUntil = 0
  const vml: { depth: number; hidden: boolean }[] = []
  return {
    hidden(tag: SaxesTagNS, depth: number, drawingDepth: number) {
      if (hiddenUntil) return true
      if (attr(tag, 'hidden') === '1' || attr(tag, 'hidden') === 'true') {
        if (wpNs.has(tag.uri) && tag.local === 'anchor') hiddenUntil = depth
        if (wpNs.has(tag.uri) && tag.local === 'docPr') hiddenUntil = Math.max(drawingDepth, depth - 1)
        if (pictureNs.has(tag.uri) && tag.local === 'cNvPr') hiddenUntil = Math.max(drawingDepth, depth - 2)
      }
      if (tag.uri === vmlNs) {
        const declarations = attr(tag, 'style')?.toLowerCase().split(';') ?? []
        let visibility: string | undefined, display: string | undefined
        for (const declaration of declarations) {
          const [key, value] = declaration.split(':', 2)
          if (key?.trim() === 'visibility') visibility = value?.trim()
          if (key?.trim() === 'display') display = value?.trim()
        }
        if (display === 'none') hiddenUntil = depth
        if (visibility === 'hidden' || visibility === 'visible') vml.push({ depth, hidden: visibility === 'hidden' })
      }
      return hiddenUntil !== 0 || vml.at(-1)?.hidden === true
    },
    close(depth: number) {
      if (hiddenUntil === depth) hiddenUntil = 0
      if (vml.at(-1)?.depth === depth) vml.pop()
    },
  }
}

// A top-level table row occupies one logical line. Formatting runs stay joined.
function bodyReader(offset: number, limit: number | undefined, maxBytes: number,
  styles: Awaited<ReturnType<typeof readStyleVisibility>>, image: (id?: string) => string) {
  const output = selectedLines(offset, limit, maxBytes)
  const grid = tableGrid(output)
  let drawingDepth = 0
  let runDepth = 0, runPropertiesDepth = 0, hiddenRunDepth = 0
  let paragraphDepth = 0, paragraphPropertiesDepth = 0, tablePropertiesDepth = 0
  let paragraphHidden = false
  let body = false, seenBody = false, depth = 0, skip = 0, text = false
  function configure(parser: SaxesParser<{ xmlns: true }>) {
    const compatibility = compatibilityFilter(parser)
    const visibility = drawingVisibility()
    parser.on('opentag', tag => {
      if (++depth > 256) throw new Error('DOCX XML nesting is too deep.')
      const word = wordNs.has(tag.uri)
      if (depth === 1 && (!word || tag.local !== 'document')) throw new Error('Invalid Word document root.')
      if (!body) {
        if (word && depth === 2 && tag.local === 'body') { body = true; seenBody = true }
        return
      }
      if (word && !drawingDepth && !hiddenRunDepth) {
        grid.property(tag, depth, skip)
        // Direct run properties precede the content. Ignore old formatting inside rPrChange.
        if (!skip && runDepth && tag.local === 'rPr' && depth === runDepth + 1) runPropertiesDepth = depth
        if (!skip && paragraphDepth && tag.local === 'pPr' && depth === paragraphDepth + 1) paragraphPropertiesDepth = depth
        if (!skip && tag.local === 'tblPr') tablePropertiesDepth = depth
        if (runPropertiesDepth && depth === runPropertiesDepth + 1) {
          if ((tag.local === 'vanish' || tag.local === 'webHidden') && enabled(wordAttr(tag, 'val')) ||
              tag.local === 'rStyle' && styles.hidden(wordAttr(tag, 'val'))) hiddenRunDepth = runDepth
        }
        if (paragraphPropertiesDepth && depth === paragraphPropertiesDepth + 1 && tag.local === 'pStyle') {
          paragraphHidden = styles.hidden(wordAttr(tag, 'val'))
        }
        if (tablePropertiesDepth && depth === tablePropertiesDepth + 1 && tag.local === 'tblStyle') {
          if (styles.hidden(wordAttr(tag, 'val'))) throw new Error(unverifiedStyle)
        }
      }
      if (skip || hiddenRunDepth || (word && ignoredWordElements.has(tag.local)) || compatibility.skip(tag, depth)) {
        skip++
        return
      }
      if (word && (tag.local === 'drawing' || tag.local === 'pict') && !drawingDepth) drawingDepth = depth
      if (drawingDepth) {
        if (visibility.hidden(tag, depth, drawingDepth)) return
        const modern = tag.local === 'blip' && drawingNs.has(tag.uri)
        const legacy = tag.local === 'imagedata' && tag.uri === vmlNs
        if (modern || legacy) {
          const id = Object.values(tag.attributes).find(a => relNamespaces.has(a.uri) && a.local === (modern ? 'embed' : 'id'))?.value
          output.write(image(id))
        }
        return
      }
      if (!word) return
      grid.open(tag.local, depth)
      switch (tag.local) {
        case 'p': paragraphDepth = depth; paragraphHidden = styles.defaultStyle('paragraph'); break
        case 'tbl': styles.defaultStyle('table'); break
        case 'r':
          runDepth = depth
          if (paragraphHidden || styles.hiddenByDefault || styles.defaultStyle('character')) hiddenRunDepth = runDepth
          break
        case 't': text = true; break
        case 'tab': output.write(grid.inCell ? ' ' : '\t'); break
        case 'cr': case 'br': if (grid.inCell) output.write(' '); else output.line(); break
      }
    })
    parser.on('closetag', tag => {
      if (skip) {
        if (--skip === 0) grid.clearProperties()
      } else if (drawingDepth) {
        if (depth === drawingDepth) drawingDepth = 0
      } else if (body && wordNs.has(tag.uri)) {
        grid.close(tag.local)
        if (tag.local === 't') text = false
        if (tag.local === 'body') body = false
      }
      visibility.close(depth)
      compatibility.close(depth)
      if (depth === runPropertiesDepth) runPropertiesDepth = 0
      if (depth === paragraphPropertiesDepth) paragraphPropertiesDepth = 0
      if (depth === tablePropertiesDepth) tablePropertiesDepth = 0
      if (depth === paragraphDepth) { paragraphDepth = 0; paragraphHidden = false }
      if (depth === hiddenRunDepth) hiddenRunDepth = 0
      if (depth === runDepth) runDepth = 0
      depth--
    })
    const characters = (s: string) => {
      if (text && !skip && !drawingDepth) output.write(s.replace(grid.inCell ? /[\t\r\n]/g : /[\r\n]/g, ' '))
    }
    parser.on('text', characters)
    parser.on('cdata', characters)
  }
  return { configure, result() {
    if (!seenBody) throw new Error('DOCX has no document body.')
    return output.result()
  } }
}


async function readBody(zip: ZipFile, parts: Parts, signal: AbortSignal,
  offset: number, limit: number | undefined, maxBytes: number, requested?: number) {
  const { targets, styles } = await documentRelationships(zip, parts, signal)
  let number = 0, selected: Media | undefined
  const body = bodyReader(offset, limit, maxBytes, await readStyleVisibility(zip, styles, signal), id => {
    const media = id && targets.get(id)
    if (!media) return '[图片不可读取，仅支持内嵌 PNG/JPEG]'
    number++
    if (number === requested) selected = media
    return `[内嵌图片，未读取：docx_image=${number}]`
  })
  await parsePart(zip, parts.entries.get(parts.main), maxDocument, signal, body.configure)
  return { text: body.result(), selected }
}

export function readDocxText(path: string, offset: number, limit: number | undefined, maxBytes: number, signal: AbortSignal) {
  return withDocx(path, signal, async (zip, parts) =>
    (await readBody(zip, parts, signal, offset, limit, maxBytes)).text)
}

export function readDocxImage(path: string, number: number, signal: AbortSignal) {
  return withDocx(path, signal, async (zip, parts) => {
    // Scan visible image references from the beginning, without retaining any text.
    const { selected } = await readBody(zip, parts, signal, 1, 0, 0, number)
    if (!selected) throw new Error('No such DOCX image. Read the body to find a valid docx_image number.')
    return imageBytes(zip, selected, signal)
  })
}
