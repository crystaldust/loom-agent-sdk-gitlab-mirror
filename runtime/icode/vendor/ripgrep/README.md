# vendored ripgrep

本目录保存 Grep / Glob 使用的 [ripgrep 15.1.0 官方制品](https://github.com/BurntSushi/ripgrep/releases/tag/15.1.0)。交付使用 `x64-linux/rg`、`x64-win32/rg.exe`（x86_64-pc-windows-msvc）及 `arm64-darwin/rg`，另保留 `arm64-linux/rg` 供宿主开发构建。

Runtime 构建按 `MANIFEST.json` 校验目标文件的 SHA-256，并把该文件复制到编译后的 Runtime 同级。SDK 直连模式从该目录启动 ripgrep，也可由宿主显式指定绝对路径。软件包的第三方声明包含上游授权文本。

升级时校验官方发布包的摘要，更新对应二进制及 `MANIFEST.json`。macOS 制品需用 `otool -L` 和 `otool -l` 验证系统库依赖和最低系统版本。完成后执行仓库根目录的 `npm run pack:delivery` 和 `npm test`。
