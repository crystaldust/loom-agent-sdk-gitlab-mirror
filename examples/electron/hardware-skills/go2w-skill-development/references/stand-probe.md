# 站立前探共用验收

Bundle 中的 `sim/go2w/acceptance/` 放置 `run-stand-probe.sh`、`stand_probe_survey.py`、`stand_probe_accept.py`、`pose_window.py`、`sim_support.py` 和 `matrix.json`。矩阵来自本 SKILL 的 `assets/stand-probe-acceptance.json`，工具来自 `scripts/`。开发和独立复测用同一文件。

从容器工作区运行。入口负责加载当前 Profile 的 ROS 与执行器 overlay，启动或接入本 Bundle 的仿真。

```bash
bash sim/go2w/acceptance/run-stand-probe.sh implementation
bash sim/go2w/acceptance/run-stand-probe.sh suite
bash sim/go2w/acceptance/run-stand-probe.sh suite --fresh
bash sim/go2w/acceptance/run-stand-probe.sh summary
```

开发用前两条，独立复测在无旧进度的新 Bundle 用第三条。首项通过后主动中断的演练用 `suite --limit 1`，续跑恢复完整 `suite`。若已启动的实例需要加载刚修改的配置，可给 `implementation` 加 `--restart`。恢复时用原命令，输入与进程标识相同会直接复用通过的配置和冒烟报告。配置验证用活动执行器的 `ListCapabilities` 和运行期 XML、manifest、schema 哈希。

调查阶段运行 `bash sim/go2w/acceptance/run-stand-probe.sh survey --write-plan`。它从当前 Bundle 和目标镜像核对路径与用例，原子写入同一矩阵对应的计划，返回可直接交付的 `handoff`。需要单独查看来源时用 `survey`，两种模式均不启停 Gazebo。

宿主收到有效的配置和冒烟报告时生成 `implementation-evidence.json`。实现报告已包括行为树节点及端口、参数规则、Profile 与生成入口。整理候选优先使用 `candidate-handoff.json`、实现索引和 `summary`，补写真正新增的经验。生成站立前探候选时，入口引用项目现有 `run-stand-probe.sh` 的 `suite --fresh` 和 `summary`，NOTES 引用已实测记录。复测恢复时先运行 `summary`。它核对输入、报告指纹及报告自身声明的用例、任务 ID 和终态，再输出实测位姿、速度、分段计时和剩余用例。已有完整通过记录时直接交付摘要。只有待跑项才从 `suite` 继续。

配置型新增能力可查看 `src/agent_bt_manager/capabilities/` 的行为树、`capabilities_manifest.json` 和 `params_schema.json`。参数投影源在镜像的 `/opt/go2w-source/src/agent_capability_studio/agent_capability_studio/designer/param_rules.py`。查阅现有能力与注册节点只取和需求有关的条目，原生变更再按当前 Profile 构建。

对当前目标镜像，`ApproachGoals` 在 `/opt/go2w-source/src/agent_bt_manager/src/bt_register.cpp` 注册，`WaitForOdomStop` 由本 SKILL 的 `assets/odom-stop-plugin/wait_for_odom_stop.cpp` 提供。优先用活动执行器枚举、配置镜像哈希和冒烟验证加载路径。只有入口或插件不同，或活动执行器未加载能力时，再查具体注册点或 overlay。

对于已对齐、保持原朝向的站立前探，`ApproachGoals` 可以用 `align_first` 处理起步对齐，位置到点使用 `align_goal_yaw=false`。任务退出前用现有的 `WaitForOdomStop` 观察连续低速并维持零速，保留矩阵给出的停稳参数。上一轮启用到点航向对齐时，虽然任务返回成功，重复偏航仍多次超过 0.05 rad。保留第一次失败及其报告。验收复测先解释现场和输入变化。

复位先确认执行器空闲，复位应答后再建立位姿订阅。达到矩阵的站姿、起点和静止条件后才提交任务。1 秒速度需要实际覆盖 1 秒的仿真样本。每项即时登记通过报告，再开始下一项。续跑校验矩阵、仿真输入、测试工具及报告指纹，保留原任务记录。仿真输入包括世界、启动与投影脚本、位姿与控制桥、URDF 及本地网格。配置或矩阵变化时重新建立受影响的证据。

`delivery/module-development/evidence/run-*.json` 保存 ROS 环境和验收入口用时。配置报告分开记录 Gazebo 启动请求、执行器枚举和冷启动站姿就绪。初始站姿就绪后才开始从矩阵原点复位。用例报告记录复位、站稳、任务提交、执行及终态采样。计时字段单位为毫秒，动作通过条件沿用矩阵的仿真时间窗。


## 空白 Bundle 与宿主验收

空白 Bundle 的目标能力、原生插件和工程验收目录可能缺失。先从 QYWX Profile 找到生效路径，再比较应用安装目录与运行时 overlay。仿真用容器的 `/opt/loom-desktop/go2w-sim.py start|status|stop` 托管入口。它给 Gazebo 设置可写的 HOME，并回收自己启动的进程。入口缺失时以可写 HOME 运行项目的仿真入口，保存专属进程组，退出前核对 PID 和归属。

空白项目建议先用原仿真场景观察零命令、机身 odom、mode 与关节，再接入动作。如果 Gazebo 有数据、ROS 端采不到，先检查桥接、环境和实际 QoS；看到 Fast DDS 端口锁时对比进程归属和本容器的共享内存，优先由托管入口停启。为诊断命令设墙钟超时，避免等同一无数据话题占满阶段预算。

如果同一机身起点在 `set_pose` 后出现漂移，先比较同样参数的两次冷启动。每次从同一场景的出生位姿等实测站稳。以第一轮起点实测姿态选前方目标，重复发送同一目标，并实测两次起点差。上一轮在热传送后等到了低速，但机身已偏离传送坐标约 0.29 m。暂停后传送也要验证接触和关节状态，不能把服务返回成功当作起点一致。

零轮速仍漂移时，先核对 SDF 的轮足碰撞摩擦及腿部位置控制。此前通过三项站立前探的同源场景使用 4 ms 步长、腿部控制 `p_gain=400` 和 `d_gain=2`、原始站姿、轮足碰撞各向异性摩擦（ODE `mu=0.08`、`mu2=1.0`、`fdir1=0 0 1`）以及 `dimensions=3` 的机身 odom。该组配置的正例终态速度峰值约 0.0013 m/s。作为空白基线的有依据对照，先核验生成 SDF 和零命令实测，再分别验证影响。另一轮仅加入腿关节被动阻尼 2.0 有一次终态后峰值约 0.007 m/s；新一轮同时提高阻尼增益、改变站姿则仍漂移。以上结论限于这些仿真场景。

宿主冻结验收时，记录 `/clock`、Gazebo 原始机身 odom、姿态 mode、执行器的任务状态及轮速命令。停稳使用紧邻成功终态的逐帧水平线速度，超阈或断流就重新累计。保留实际任务参数和时间戳。拒绝用例在响应前后的完整窗口测最大偏移，并观察是否出现新任务或非零轮速。应在窗口开始前完成复位和预热，并关闭外部主动位置保持。验收细节由宿主 `strict_stand_probe.py` 计算。

宿主冷启动和容器热态套件的结果不一致时，保留以任务 ID 关联的执行器错误码和终态附近日志。对齐实发目标、速度和启动等待，再用相同输入复现首个失败。位移不足要先区分执行器已失败和到点半径过大。
