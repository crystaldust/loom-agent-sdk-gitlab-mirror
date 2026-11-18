/**
 * 生成与事故等效**字符规模**的合成 YAML（约 24.8 万字符 / 12,003 行），用于回归。
 * 事故原始形态是 201,882 字符 / 5,942 行——行数是它的两倍、行宽是它的一半，别把这份
 * fixture 当成「逐行同形」的复现；对行宽敏感的判据（readFileInRange 分页、
 * readCannotReturnLongestLine）要另造输入。
 * 尾部放一个唯一标记，用来验证模型确实读到了文件末尾而不是只看预览。
 */
export function generateLargeYaml(tailMarker: string): string {
  const lines: string[] = ['nodes:']
  for (let i = 0; i < 2000; i++) {
    lines.push(`  - type: task`)
    lines.push(`    title: 节点-${i}`)
    lines.push(`    _advanced:`)
    lines.push(`      id: node-${i}`)
    lines.push(`      style: '{"x":${i * 10},"y":${i * 5}}'`)
  }
  lines.push('edges:')
  for (let i = 0; i < 1000; i++) {
    lines.push(`  - source: node-${i}`)
    lines.push(`    target: node-${i + 1}`)
  }
  lines.push(`# ${tailMarker}`)
  return lines.join('\n')
}
