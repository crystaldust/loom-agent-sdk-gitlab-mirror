import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import ts from 'typescript'

// Follow the public entry's symbols, including the types they reference. Do not
// ship the compiler's per-module declarations, which expose internal structure.
export function bundleDeclarations(outputDir) {
  const root = resolve(outputDir)
  const entry = join(root, 'index.d.ts')
  const program = ts.createProgram([entry], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    noEmit: true,
  })
  const checker = program.getTypeChecker()
  const entrySource = program.getSourceFile(entry)
  const entrySymbol = entrySource && checker.getSymbolAtLocation(entrySource)
  if (!entrySymbol) throw new Error(`Missing public declaration entry: ${entry}`)
  const selected = new Set()

  function collectSymbol(symbol) {
    if (!symbol) return
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    for (const declaration of symbol.declarations ?? []) {
      const source = declaration.getSourceFile()
      if (!resolve(source.fileName).startsWith(root + sep)) continue
      let statement = declaration
      while (statement.parent && !ts.isSourceFile(statement.parent)) statement = statement.parent
      if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || selected.has(statement)) continue
      selected.add(statement)
      function visit(node) {
        if (ts.isIdentifier(node)) collectSymbol(checker.getSymbolAtLocation(node))
        ts.forEachChild(node, visit)
      }
      visit(statement)
    }
  }

  for (const exported of checker.getExportsOfModule(entrySymbol)) collectSymbol(exported)
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
  function printDeclaration(node) {
    const transformed = ts.transform(node, [(context) => {
      function visit(current) {
        if (ts.isImportTypeNode(current) && ts.isLiteralTypeNode(current.argument) &&
            ts.isStringLiteral(current.argument.literal) && current.argument.literal.text.startsWith('.')) {
          if (!current.qualifier) throw new Error('Namespace import types cannot be flattened into the public declaration')
          return current.isTypeOf
            ? ts.factory.createTypeQueryNode(current.qualifier)
            : ts.factory.createTypeReferenceNode(current.qualifier, current.typeArguments)
        }
        return ts.visitEachChild(current, visit, context)
      }
      return (root) => ts.visitNode(root, visit)
    }])
    try {
      return printer.printNode(ts.EmitHint.Unspecified, transformed.transformed[0], node.getSourceFile())
    } finally {
      transformed.dispose()
    }
  }
  const text = [...selected]
    .sort((a, b) => a.getSourceFile().fileName.localeCompare(b.getSourceFile().fileName) || a.pos - b.pos)
    .map(printDeclaration)
    .join('\n') + '\n'
  if (/\b(?:import|export)\s+[^;]*\bfrom\s+['"]\.\.?\//.test(text)) {
    throw new Error(`Unresolved internal declaration import in ${entry}`)
  }
  rmSync(root, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
  writeFileSync(entry, text)
}
