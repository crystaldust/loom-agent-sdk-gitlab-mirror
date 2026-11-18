import { getProjectConfigDirname } from '../../utils/projectConfigDirname.js'

export function getEnterWorktreeToolPrompt(): string {
  const worktreesDir = getProjectConfigDirname() === '.loom' ? '.loom' : '.loom'
  return `Use this tool ONLY when the user explicitly asks to work in a worktree. This tool either creates a new isolated git worktree, or switches the current session into an existing one.

## When to Use

- The user explicitly says "worktree" (e.g., "start a worktree", "work in a worktree", "create a worktree", "use a worktree", "switch back to my existing worktree")

## When NOT to Use

- The user asks to create a branch, switch branches, or work on a different branch — use git commands instead
- The user asks to fix a bug or work on a feature — use normal git workflow unless they specifically mention worktrees
- Never use this tool unless the user explicitly mentions "worktree"

## Requirements

- Must be in a git repository, OR have WorktreeCreate/WorktreeRemove hooks configured in settings.json
- Must not already be in a worktree

## Behavior

- **\`name\` mode (new worktree)**: in a git repository, creates a new git worktree inside \`${worktreesDir}/worktrees/\` with a new branch based on HEAD. Existing managed worktrees can still be resumed by name without moving them. Outside a git repository, delegates to WorktreeCreate/WorktreeRemove hooks for VCS-agnostic isolation.
- **\`path\` mode (existing worktree)**: switches the session into an existing worktree of the current repository. The path must appear in \`git worktree list\` for the current repo. Not supported when a WorktreeCreate hook is configured.
- Switches the session's working directory to the worktree.
- Use ExitWorktree to leave the worktree mid-session (keep or remove). On session exit, if still in the worktree, the user will be prompted to keep or remove it.

## Parameters

- \`name\` (optional): A name for a new worktree. If neither \`name\` nor \`path\` is provided, a random name is generated. Mutually exclusive with \`path\`.
- \`path\` (optional): Absolute path to an existing worktree to switch into. Mutually exclusive with \`name\`.
`
}
