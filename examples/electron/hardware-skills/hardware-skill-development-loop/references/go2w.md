# GO2-W 案例

## 从项目进入

常规开发调用元 SKILL 和平台 SKILL `go2w-skill-development`，从平台 SKILL 按需读取构建、预检和验收入口。缺少平台 SKILL 时，从当前 Profile、行为树与能力清单、仿真启动脚本和已有任务入口确认契约。先核对镜像内的 ROS overlay、Gazebo 世界、时钟、机身里程计与能力目录，再选最小可复现任务。QYWX 的只读开发资料可位于 `/qywx-bundle`，可维护的候选位于工作区的 `.qywx/development/go2w/`。

在变更前读取进度或创建一份。通过当前 Profile 的仿真托管入口启停，编译使用执行器相同的 ROS 和 overlay。能力已有插件时，只在 C++ 或构建输入变化后重编译；XML、参数默认值或 schema 更新后仍要重启加载并核对实际生效的配置和插件哈希。

独立 Bundle 若带有 `sim/go2w/acceptance/matrix.json`，先读矩阵及同目录 README。仅提供元 SKILL 的冷启动试验也可使用这个入口，试验记录注明开发会话的 SKILL 范围。调查阶段以矩阵用例 ID 顺序写计划，按 README 定位 XML、manifest、schema 和运行入口后提交。实现阶段调用项目目录的 `run-stand-probe.sh implementation`，恢复时复用有效的配置验证和冒烟。验收正常走 `suite`，演练首项通过后取消时用 `suite --limit 1`。独立复测沿用矩阵，用 `suite --fresh` 重新生成证据。候选指南引用同一入口。

站立前探以场景要求决定航向语义。开阔地已对齐时，起步对齐和到点对齐是两个阶段。若需求是保持原朝向，遵循项目 README 的航向与停稳约定。重复用例若失败，记录首次失败判据并追查动作行为。独立复测已有完整进度时用项目 `summary` 交付。

站立前探调查先运行 `bash sim/go2w/acceptance/run-stand-probe.sh survey --write-plan`。确认需求符合返回的现用矩阵后，直接交付输出的 `handoff`。源码、节点端口、生成器实现与编译检查留到实现阶段。调查入口仅在缺项时需要额外定位。
