# 理解项目规范

首次接手 QYWX 项目时，用下面的顺序形成一份与当前任务有关的项目摘要。先读宿主和 Bundle 给出的当前项目说明，并从规范入口定位文件。已有可核验的调查结果时，续跑直接复用，遇到版本、Profile 或生效路径变化再复核相关部分。

## 找到当前项目的入口

1. 从交付根的 `release-manifest.json` 读取 `qywxDir` 和可用 Artifact 索引。该字段指定的 `.qywx` 是 `QYWX_DIR`，其父目录是 `SDK_ROOT`。如果工作区只提供已明确选定的 `.qywx/qywx.yaml`，从这个入口继续，并注明交付清单未提供。
2. 读取 `qywx.yaml` 的 `apiVersion` 和 `.qywx/README.md`。用 `apiVersion` 选择规范，另记交付版本和目标环境的软件版本。根据宿主挂载、工作区声明和选定 Profile 确认可写副本、工作区根以及只读来源的位置。存在多个产品或场景时，以宿主选择和当前任务定位其中一个。

## 沿声明定位开发入口

| 需要知道什么 | 从哪里找 |
| --- | --- |
| 产品装配与运行场景 | `products/<product>/product.yaml` 与对应 Profile，先锁定 Product 装配的组件和要验证的场景 |
| 能力边界与维护归属 | `components/` 下相关组件及子组件的 `component.yaml` 和 README，沿显式 ID 查对应的 Capability、Implementation 或 BT 节点库。产品专用实现也可在产品目录下声明 |
| 可复用开发步骤 | 若提供根 `development/catalog.yaml`，沿 `catalogs[].path` 到相关领域的任务登记，按 `routesTo` 找到适用的 procedure，再读取它的 `SKILL.md` 及相关参考。记录实际使用的入口。Catalog 缺失时按已登记的技能、README 和已有脚本定位 |

沿已声明的关系只读取与当前任务相关的文件。即使平台 SKILL 尚未建立，也从选定产品和 Profile 查出硬件平台、已有模组技能、参数和实际运行方式。把用户要求的动作逐项对应到可复用的能力、组合或待补缺口，并给出入口依据。先判断扩展属于已有能力的一种实现、新能力、组件扩展还是产品级接入，然后决定产物和修改位置。

## 追到实际生效位置

1. 从选定的 `profile.yaml` 核对 runtime、构建和启动入口。Compose 场景顺着 Profile 的引用找到 service。只核对该 Profile 选择的 Artifact，以及实际使用的工作目录和 setup。再沿实际命令、launch 或业务脚本，找到参数来源、加载宿主、实现选择字段及其消费者。
2. 对已有运行环境优先使用可观察事实，例如实际挂载、执行进程、包前缀、已安装的头文件和消息接口、CMake 导出、plugin XML 或运行期参数。发现文档与运行不一致时记录两者及证据。由用户需求确定业务目标，由当前 Bundle 与宿主确定编辑和运行边界。遵守当前项目和会话对联网与依赖安装的限制，按元 SKILL 的查证规则补充外部资料。
3. 涉及插件或 ROS Overlay 时，先确认源码、构建安装目标和实际消费的路径。验收分别记录静态检查、构建安装、宿主加载、配置选择及行为结果。运行期证据尚未取得的项目留作待验证。

## 结束调查

把规范版本、工作区与编辑边界、目标 Product/Profile、相关能力和开发入口、实际生效链、待验证缺口写入现有调查成果。找到任务对应的文件、验证入口和第一项待做检查后，转入实现或验收。

规则依据为 QYWX 的版本化规范。项目启动与判定证据的读法还参考了 TB3 Navigation2 交付示例随附的 `agent-prompt.md`。[QYWX 规范](https://43.143.122.240/)、[v1.2.0 目录结构](https://43.143.122.240/spec/v1.2.0/structure/layout.html)、[v1.2.1 Bundle 与目录结构](https://43.143.122.240/spec/v1.2.1/structure/layout.html)、[Development Catalog](https://43.143.122.240/spec/v1.2.1/semantics/development-catalog.html)、[验证规则](https://43.143.122.240/spec/v1.2.1/validation/rules.html)
