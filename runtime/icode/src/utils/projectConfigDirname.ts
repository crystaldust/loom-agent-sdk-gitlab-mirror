/**
 * 返回项目级配置目录名（CLI 启动时用于扫描 `<cwd>/<dirname>/agents`、
 * `commands`、`skills`、`rules`、`settings.json` 等）。
 *
 * 默认 `.loom`（向后兼容）。Loomx 等 Loom 系列产品启动时设
 * `LOOM_PROJECT_CONFIG_DIRNAME=.loom` 让 CLI 改读 `.loom/`，并在
 * `.loom/worktrees/` 新建管理的 Git worktree，实现项目级配置与 Claude 隔离。
 *
 * 空字符串 fallback 到默认，避免误设 env 导致 CLI 读 cwd 根目录。
 */
export function getProjectConfigDirname(): string {
  const v = process.env.LOOM_PROJECT_CONFIG_DIRNAME
  return v && v.length > 0 ? v : '.loom'
}
