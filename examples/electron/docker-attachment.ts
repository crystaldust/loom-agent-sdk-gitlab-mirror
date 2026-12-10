import { execFile, spawn } from 'node:child_process'
import type { FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { DockerExecutionTarget } from '@loom/agent-sdk'

const exec = promisify(execFile)
const fullId = /^[0-9a-f]{64}$/

// The SDK verifies this same immutable ID when creating the session. Never
// resolve a mutable profile name again when sending the user's document.
export async function pinDockerTarget(target: DockerExecutionTarget, signal?: AbortSignal): Promise<DockerExecutionTarget> {
  if (fullId.test(target.containerId)) return target
  const { stdout } = await exec(target.dockerBinary ?? 'docker',
    ['container', 'inspect', '--format', '{{.Id}}', '--', target.containerId], { signal, timeout: 10_000 })
  const containerId = stdout.trim()
  if (!fullId.test(containerId)) throw new Error('无法锁定文档附件的 Docker 容器')
  return { ...target, containerId }
}

// The workspace can be shared between UIDs. Enter and validate the created
// directory before accessing the file relative to it, including on rollback.
const enterCreatedDirectory = `
  cd -P "./$1"
  [ "$(stat -c '%d:%i' .)" = "$3" ]
  [ ! -L "./$2" ] && [ -f "./$2" ] && [ "$(stat -c '%d:%i' "./$2")" = "$4" ] || exit 1
`

export function dockerAttachmentWorkspace(target: DockerExecutionTarget, workspace: string, signal?: AbortSignal) {
  if (!fullId.test(target.containerId)) throw new Error('文档附件需要已锁定的 Docker 容器')
  const binary = target.dockerBinary ?? 'docker'
  const args = ['--workdir', workspace, ...(target.user ? ['--user', target.user] : []), '--', target.containerId]
  const command = (script: string, params: string[], cancel?: AbortSignal) => exec(binary,
    ['exec', ...args, '/bin/sh', '-ec', script, 'attachment', ...params], { timeout: 10_000, maxBuffer: 4096, signal: cancel })
  return {
    async readable(path: string) {
      const { stdout } = await command('if [ -f "$1" ] && [ -r "$1" ]; then printf yes; fi', [path], signal)
      return stdout === 'yes'
    },
    async copy(directory: string, name: string, file: FileHandle, selectedSize: number) {
      // Create as the Runtime user (or the image default). Keep the directory
      // and file private even on bind mounts with inherited group ACLs.
      signal?.throwIfAborted()
      const { stdout } = await command(`
        umask 077
        root=$(pwd -P)
        path="\${root%/}/$1"
        mkdir -m 700 "$1"
        dirId=$(stat -c '%d:%i' "$1")
        newFile=
        trap 'if [ "$?" != 0 ]; then
          if [ -n "$newFile" ] && [ "$(stat -c "%d:%i" .)" = "$dirId" ]; then rm -f "./$2"; fi
          if [ ! -L "$path" ] && [ "$(stat -c "%d:%i" "$path")" = "$dirId" ]; then rmdir "$path"; fi
        fi' 0
        cd -P "./$1"
        [ "$(pwd -P)" = "$path" ] && [ "$(stat -c '%d:%i' .)" = "$dirId" ] || exit 1
        [ "$(stat -c %u .)" = "$(id -u)" ]
        # Shared Linux workspaces can confer setgid even with mkdir -m 700.
        chmod g-s .
        [ "$(stat -c %a .)" = 700 ]
        set -C
        : > "./$2"
        newFile=yes
        chmod 600 "./$2"
        stat -c '%d:%i' . "./$2"
      `, [directory, name])
      const identities = stdout.trim().split(/\r?\n/)
      if (identities.length !== 2 || !identities.every(id => /^\d+:\d+$/.test(id))) {
        throw new Error('无法确认 Docker 文档附件的文件身份')
      }
      const params = [directory, name, ...identities]
      const discard = async () => {
        // Cancellation still needs bounded cleanup in the same container.
        await command(`root=$(pwd -P)
          ${enterCreatedDirectory}
          rm "./$2"
          cd "$root"
          [ "$(stat -c '%d:%i' "$1")" = "$3" ] && rmdir "$1"`, params)
      }
      try {
        await new Promise<void>((resolve, reject) => {
          // The CLI inherits the already-open regular file. Document bytes and
          // the source pathname never appear in process arguments.
          const script = `${enterCreatedDirectory}
            exec 3>>"./$2"
            [ "$(stat -Lc '%d:%i' "/proc/$$/fd/3")" = "$4" ]
            head -c "$5" >&3
            [ "$(stat -Lc '%s' "/proc/$$/fd/3")" = "$5" ]`
          const child = spawn(binary, ['exec', '-i', ...args, '/bin/sh', '-ec', script, 'attachment', ...params, String(selectedSize)],
            { stdio: [file.fd, 'ignore', 'pipe'], windowsHide: true, signal, timeout: 120_000 })
          let diagnostic = ''
          child.stderr!.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1024) })
          child.once('error', reject)
          child.once('close', (code, exitSignal) => code === 0 ? resolve()
            : reject(new Error('Docker 写入附件失败（' + (exitSignal ?? code) + '）' + diagnostic)))
        })
      } catch (error) {
        try { await discard() } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Docker 附件写入失败且未能清理 ' + directory, { cause: error })
        }
        throw error
      }
      return discard
    },
  }
}
