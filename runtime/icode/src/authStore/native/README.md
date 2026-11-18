# 共享认证 OS 适配模块

本目录是 N-API 8 原生模块，提供 OS 密钥、DPAPI、目录权限、进程内锁句柄和 Windows 文件提交。JSON 协议、状态转换与 AES-GCM 封装由 authStore 的 TS 模块负责；持久提交统一经平台边界调用。

选择 .node 模块使锁与事务回调位于同一进程。外部 helper 进程被杀后，父进程可能仍执行事务，不能由 sidecar 代持认证事务锁。

| 方法 | 契约 |
|---|---|
| ensurePrivateDirectory(path) | 可信调用方传入绝对 scope 目录；仅创建最终目录，父目录必须存在。macOS 拒绝符号链接及其他用户目录，在 fd 上设置 0700、清除扩展 ACL 并复核，避免文件继续继承其他用户权限。Windows 创建时指定 CurrentUser owner 和受保护的仅当前用户 DACL，已有目录不满足则拒绝 |
| tryLock(path) | 绝对路径，稳定且不替换的锁文件。非阻塞拿到锁返回带类型标记的 external，竞争返回 null，其他错误抛出 |
| unlock(handle) | 同模块锁句柄，重复释放幂等；external finalizer 也会关闭句柄 |
| masterKey(scope) | macOS：production、development 或 e2e 对应独立 service，返回 32 字节不可变 Keychain 密钥；首次创建竞争读回胜者，不缓存失败或旧值 |
| protect(buffer)、unprotect(buffer) | Windows：CurrentUser DPAPI，禁止交互，不使用机器范围；原始 Buffer 上限 1 MiB |
| commitFile(path, buffer, createOnly) | Windows：同目录临时文件完整写入并 FlushFileBuffers，再 MoveFileExW WRITE_THROUGH；createOnly 不允许覆盖，失败不删除目标或报告成功。macOS 的提交使用 Node 文件与目录 fsync |

不同平台不支持的方法保留固定接口并抛出 AUTH_NATIVE_OS。OS 错误 message 仅为数字，入参错误为 AUTH_NATIVE_ARGUMENT，不输出凭证或路径。macOS 密钥操作保存、禁用并恢复 Keychain 交互标志；本模块密钥调用间用 mutex 串行。Windows 目录策略不代替实际跨 OS 用户验收。

调用方必须先验证实际 scope 根，不能把用户输入的任意目录传给 ensurePrivateDirectory。模块不解析环境变量、不搜索 PATH，也不加载外部配置。主进程 resolver 负责只加载可信随包资源，并验证平台、架构与分发身份。

## 编译

macOS 使用已安装的 N-API 头文件，不自动下载：

```bash
python3 resources/icode/src/authStore/native/build.py --include /usr/local/include/node --output /tmp/loom-auth-store.node
```

Windows 在 Developer Command Prompt 中运行，提供既有 node_api.h 与 N-API 导入库。编译脚本使用 cl /LD /O2 /W4 /WX，链接 Crypt32.lib、Advapi32.lib、delayimp.lib，使用 node-gyp 的标准 delay-load hook 和 /DELAYLOAD:node.exe，将 N-API 解析到当前宿主，支持 Bun 和任意命名的 Bun 编译入口。hook 的 MIT 授权随 LICENSE.node-gyp 保留；本地副本只增加默认 HOST_BINARY 定义。

```powershell
python resources/icode/src/authStore/native/build.py --include C:\node-headers\include\node --node-lib C:\node-headers\node.lib --output C:\temp\loom-auth-store.node
```

build.py 不负责产品分发或签名。正式分发必须签名 .node 及 Bun 编译入口，不能以 ad-hoc 修复继续访问共享认证。

Windows 实机已验证 MSVC 编译、Bun 1.3.13 解释器及 compiled-store.exe 加载模块，完成实际 AuthStore 创建、加密写入、另一进程恢复和退出。原 Node 提交在 Windows 打开／同步目录时返回 permission_denied，因此单独提供平台提交边界，没有忽略同步错误。[MoveFileExW 的 WRITE_THROUGH 合同](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw)提供 OS 写入语义；本次没有实测突然断电或存储控制器缓存丢失，不能据此承诺硬件级断电持久性。

--testing 编译只用于探针：macOS masterKey 必须额外传入专用临时 Keychain 绝对路径，并增加只读 interactionAllowedForTest 检查方法；此构建不允许使用默认 Keychain。正式构建不导出测试方法，也不接受 Keychain 路径。

可重跑实机证据与未测边界见 scripts/auth-store-probes/README.md；不要把测试构建放入正式安装包。
