import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalWindowsDirectoryPath, inspectWindowsDirectory } from '../windowsDirectory.js'

describe('Windows canonical directory paths', () => {
  it('preserves native drive paths and case supplied by the file handle', () => {
    expect(canonicalWindowsDirectoryPath('\\\\?\\C:\\工程\\Project')).toBe('C:\\工程\\Project')
    expect(canonicalWindowsDirectoryPath('\\\\?\\D:\\')).toBe('D:\\')
    expect(canonicalWindowsDirectoryPath('C:\\CaseSensitive\\project')).toBe('C:\\CaseSensitive\\project')
  })

  it('rejects UNC, device and non-drive canonical paths', () => {
    for (const path of ['\\\\?\\UNC\\server\\share', '\\\\server\\share', '\\\\.\\pipe\\x', '/C:/project', 'C:project']) {
      expect(() => canonicalWindowsDirectoryPath(path)).toThrow()
    }
  })
})

describe.skipIf(process.platform !== 'win32' || process.arch !== 'x64')('native Windows directory access', () => {
  it('uses the handle canonical path and reports a readable ACL-only directory without writing probes', () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-directory-acl-'))
    const directory = join(root, '工程 Project')
    mkdirSync(directory)
    writeFileSync(join(directory, 'sentinel.txt'), 'unchanged')
    const setAccess = (rights: 'ReadAndExecute' | 'FullControl') => {
      const path = `'${directory.replaceAll("'", "''")}'`
      // Restore only this fixture's DACL. Set-Acl can request SeSecurityPrivilege
      // when restoring a read-only directory under an ordinary Windows account.
      const script = rights === 'FullControl'
        ? `$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; & "$env:SystemRoot\\System32\\icacls.exe" ${path} /grant:r ('*'+$sid+':(OI)(CI)F'); exit $LASTEXITCODE`
        : `$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=[System.Security.AccessControl.DirectorySecurity]::new(); $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false); $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')); Set-Acl -LiteralPath ${path} -AclObject $acl`
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')])
    }
    try {
      const canonical = realpathSync(directory)
      const inspected = inspectWindowsDirectory(directory.replaceAll('\\', '/'))
      expect(inspected).toMatchObject({ platform: 'win32', remoteCwd: canonical, readable: true, writable: true })
      expect(inspected.sid).toMatch(/^S-1-/)
      expect(inspected).not.toHaveProperty('uid')
      setAccess('ReadAndExecute')
      expect(inspectWindowsDirectory(directory)).toMatchObject({ remoteCwd: canonical, readable: true, writable: false })
      expect(readdirSync(directory)).toEqual(['sentinel.txt'])
    } finally {
      setAccess('FullControl')
      rmSync(root, { recursive: true, force: true })
    }
  })
})
