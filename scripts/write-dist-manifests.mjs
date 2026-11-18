import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

mkdirSync(join(process.cwd(), 'dist', 'esm'), { recursive: true })
mkdirSync(join(process.cwd(), 'dist', 'cjs'), { recursive: true })
writeFileSync(join(process.cwd(), 'dist', 'esm', 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n')
writeFileSync(join(process.cwd(), 'dist', 'cjs', 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n')
