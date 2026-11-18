import { initBuiltinPlugins } from '../plugins/bundled/index.js'
import { initBundledSkills } from '../skills/bundled/index.js'

/**
 * Register the in-memory bundled plugins + skills that ship inside the binary.
 *
 * These are pure synchronous array pushes (<1ms, zero I/O) that getCommands()
 * reads synchronously via getBundledSkills() / getBuiltinPluginSkillCommands(), so this
 * MUST run before the first getCommands() call or that cwd memoizes an empty
 * bundled-skill list (commands/skills then silently missing from the command pool).
 *
 * Single source of truth for both entrypoints:
 *   - legacy `--print` / interactive path: main.tsx (before getCommands)
 *   - app-server daemon path (LOOM_APP_SERVER=1): bootstrapDaemonRuntime — the
 *     daemon returns from cli.tsx BEFORE main.js loads, so without calling this
 *     here all bundled skills (create-user-skill / simplify / debug / …) would be
 *     absent in every GUI host (VSCode / loomx / IntelliJ / VS).
 *
 * Skipped for the `local-agent` entrypoint (Agent SDK embed), which deliberately
 * does not expose user-facing bundled skills/plugins.
 */
export function registerBundledExtensions(): void {
  if (process.env.LOOM_ENTRYPOINT === 'local-agent') return
  initBuiltinPlugins()
  initBundledSkills()
}
