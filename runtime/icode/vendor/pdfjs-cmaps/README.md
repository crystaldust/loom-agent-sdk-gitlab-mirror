# PDF.js 预定义字符映射

数据来自 npm 包 `pdfjs-dist@5.6.205` 的 `cmaps/*.bcmap`，版权及再分发条款见 [LICENSE](LICENSE)。构建将映射表编入 Runtime，运行时无需安装 pdfjs-dist 或访问网络。

`cmaps.json` 以原文件名为键，以原始二进制的 Base64 为值。更新时，从指定版本包的 cmaps 目录读取全部 .bcmap，按文件名字典序生成缩进两格、以换行结尾的 JSON 对象，同时更新许可证。用真实 Runtime 的 CJK text 集成用例检查字符映射与当前 unpdf 解析器的兼容性。
