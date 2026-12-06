# 站立前探共用验收

把本目录所属技能的 `scripts/stand_probe_accept.py`、`scripts/pose_window.py` 和 `scripts/sim_support.py` 放到独立 Bundle 的 `sim/go2w/acceptance/`，把 `assets/stand-probe-acceptance.json` 以 `matrix.json` 放在同目录。现有矩阵随开发交付给独立复测。工具不包含能力实现。

容器中加载 Profile 对应的 ROS 与执行器 overlay，从工作区运行：

```bash
source /opt/ros/humble/setup.bash
source /opt/go2w-install/local_setup.bash
source /opt/go2w-release/local_setup.bash
export ROS_LOCALHOST_ONLY=1 GZ_PARTITION=go2w-simulator
python3 sim/go2w/acceptance/stand_probe_accept.py prepare --restart
python3 sim/go2w/acceptance/stand_probe_accept.py smoke
python3 sim/go2w/acceptance/stand_probe_accept.py go2w_stand_probe_forward
python3 sim/go2w/acceptance/stand_probe_accept.py go2w_stand_probe_forward_repeat
python3 sim/go2w/acceptance/stand_probe_accept.py go2w_stand_probe_missing_target
```

配置验证通过需要活动执行器的 `ListCapabilities` 和运行期 XML、manifest、schema 哈希各自吻合。只改配置时，检查已有插件入口并重启加载能力。冒烟使用短距离探针，正式验收用矩阵声明的距离和容差。

每次复位先确认执行器空闲，复位应答后才建立位姿订阅。达到矩阵的站姿、起点和静止条件后才提交任务。1 秒速度需要覆盖实际 1 秒的有效仿真样本。样本不足时返回失败并保留证据。矩阵中的复位高度只适用于这个 GO2-W 模型和测试场景。

每个用例的尝试写独立报告。正式通过的报告交给元 SKILL 的进度工具，矩阵、测试工具、能力配置和仿真输入纳入指纹。续跑跳过已通过用例并保留原任务记录。配置或矩阵变化时重新建立相关证据。
