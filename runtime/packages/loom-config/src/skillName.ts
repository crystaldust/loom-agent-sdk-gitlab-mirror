/**
 * 远端技能名安全校验（宿主层单一来源）。
 *
 * 技能名来自 Loom 服务端返回的技能列表 —— 是不可信输入。它会被直接拼成本地目录名
 * `~/.loom/skills/<name>` 用于落盘，并参与 `fs.rm(target, { recursive: true })`
 * 删除旧目录。一旦 name 含 `.` / `..` / 路径分隔符，`path.join(skillsDir, name)`
 * 会上溯出 skills 目录：
 *  - name = "."  → target = `~/.loom/skills`   → 递归删除整片本地技能
 *  - name = ".." → target = `~/.loom`           → 连登录凭证 / 设置 / 插件一起删
 *
 * 故同步前必须确认 name 是「单段、无穿越」的合法目录名。zip entry 名的防穿越
 * （isZipEntryPathSafe）只能挡归档内部条目，挡不住「用 name 拼出的外层目录」——
 * 两道防线针对的是两个不同的不可信输入，缺一不可。
 *
 * 规则取三平台的并集、比任一平台更严，确保「在任一平台非法的名字」三端一致拒绝：
 *  - 非空、长度 ≤ 255
 *  - 首尾无空白（避免误建带空格目录，也堵 " .." 这类视觉绕过）
 *  - 不是 `.` 或 `..`，且不以 `.` 结尾（Windows 裁尾点 → 与裁后名碰撞）
 *  - 不含控制字符（含 NUL，恶意截断）
 *  - 不含非法字符 `<>:"/\|?*`：覆盖路径分隔 `/` `\`、盘符与 NTFS ADS 的 `:`
 *    （如 `demo:stream` 会写进 `demo` 的备用数据流而非目录）、以及 Windows 文件名非法字符
 *  - 不是 Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9，不分大小写，含带扩展名形态
 *    如 CON.txt）
 *
 * 空格不在非法字符内：合法名可含内部空格与数字；首尾空格已由 trim 判定单独拦。
 */
const ILLEGAL_SKILL_NAME_CHARS = /[<>:"/\\|?*]/
// Windows 保留设备名：基名（首个点之前）为保留字即非法，扩展名不解除保留性
// （CON.txt / NUL.md / COM1.foo 在 Windows 仍是保留设备名形态）；`console`/`contains`
// 这类「以保留字开头但非整段」不受影响。
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

export function isValidSkillName(name: string): boolean {
  if (typeof name !== "string") return false
  if (name.length === 0 || name.length > 255) return false
  if (name !== name.trim()) return false
  if (name === "." || name === "..") return false
  if (name.endsWith(".")) return false
  // 控制字符（含 NUL）：显式按码点判，避免在正则里写控制字符范围。
  for (let i = 0; i < name.length; i++) {
    if (name.charCodeAt(i) < 0x20) return false
  }
  if (ILLEGAL_SKILL_NAME_CHARS.test(name)) return false
  if (WINDOWS_RESERVED_NAME.test(name)) return false
  return true
}

/** isValidSkillName 的抛错版本，用作技能同步前置守卫。 */
export function assertValidSkillName(name: string): void {
  if (!isValidSkillName(name)) {
    throw new Error(
      `非法技能名「${name}」：技能名必须是单段目录名，不能为空、不能包含路径分隔符 / ` +
        `".." / 盘符 / 非法字符（疑似路径穿越或非法路径，已拒绝同步）。`,
    )
  }
}
