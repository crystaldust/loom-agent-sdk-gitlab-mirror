#include <agent_bt_manager/bt_plugin.hpp>
#include <behaviortree_cpp/action_node.h>
#include <nav_msgs/msg/odometry.hpp>
#include <rclcpp/rclcpp.hpp>

#include <atomic>
#include <chrono>
#include <cmath>
#include <optional>

namespace {

using Clock = std::chrono::steady_clock;
using Duration = std::chrono::nanoseconds;
using Odometry = nav_msgs::msg::Odometry;
using namespace std::chrono_literals;

// Gazebo regression fixture. Source timestamps measure the settle window and
// monotonic wall time bounds the wait even if the simulation clock stops.
class WaitForOdomStop : public BT::StatefulActionNode {
 public:
  using BT::StatefulActionNode::StatefulActionNode;

  static BT::PortsList providedPorts() {
    return {
        BT::InputPort<std::string>("odom_topic"),
        BT::InputPort<double>("linear_mps", "maximum planar speed"),
        BT::InputPort<double>("angular_radps", "maximum yaw rate"),
        BT::InputPort<int>("settle_ms", "required continuous interval in odometry time"),
        BT::InputPort<int>("timeout_ms", "wall-clock timeout"),
    };
  }

  BT::NodeStatus onStart() override {
    const auto topic = getInput<std::string>("odom_topic");
    const auto linear = getInput<double>("linear_mps");
    const auto angular = getInput<double>("angular_radps");
    const auto settle_ms = getInput<int>("settle_ms");
    const auto timeout_ms = getInput<int>("timeout_ms");
    if (!topic || topic->empty() || topic->front() != '/' ||
        !linear || !angular || !std::isfinite(*linear) || !std::isfinite(*angular) ||
        *linear <= 0.0 || *angular <= 0.0 || !settle_ms || !timeout_ms ||
        *settle_ms <= 0 || *timeout_ms <= *settle_ms) {
      RCLCPP_ERROR(rclcpp::get_logger("go2w_odom_stop"), "Invalid WaitForOdomStop ports");
      return BT::NodeStatus::FAILURE;
    }
    linear_limit_ = *linear;
    angular_limit_ = *angular;
    settle_ = std::chrono::milliseconds(*settle_ms);
    deadline_ = Clock::now() + std::chrono::milliseconds(*timeout_ms);
    last_stamp_.reset();
    settled_from_.reset();
    if (!node_) {
      static std::atomic<unsigned> next_id{0};
      node_ = rclcpp::Node::make_shared("go2w_odom_stop_" + std::to_string(++next_id),
                                        rclcpp::NodeOptions().use_global_arguments(false));
      executor_.add_node(node_);
    }
    subscription_ = node_->create_subscription<Odometry>(
        *topic, rclcpp::SensorDataQoS(),
        [this](const Odometry& msg) { observe(msg); });
    return BT::NodeStatus::RUNNING;
  }

  BT::NodeStatus onRunning() override {
    executor_.spin_some(5ms);
    const auto now = Clock::now();
    if (now >= deadline_) {
      subscription_.reset();
      RCLCPP_WARN(node_->get_logger(), "Odometry stop gate timed out");
      return BT::NodeStatus::FAILURE;
    }
    if (last_stamp_ && settled_from_ && now - last_rx_ <= max_receive_gap_ &&
        *last_stamp_ - *settled_from_ >= settle_) {
      subscription_.reset();
      return BT::NodeStatus::SUCCESS;
    }
    return BT::NodeStatus::RUNNING;
  }

  void onHalted() override { subscription_.reset(); }

 private:
  void observe(const Odometry& msg) {
    const auto now = Clock::now();
    const auto stamp = std::chrono::seconds(msg.header.stamp.sec) +
                       Duration(msg.header.stamp.nanosec);
    if (stamp <= Duration::zero() || (last_stamp_ && stamp < *last_stamp_)) {
      last_stamp_.reset();
      settled_from_.reset();
      return;
    }
    if (last_stamp_ && stamp == *last_stamp_) return;

    const auto& twist = msg.twist.twist;
    const double speed = std::hypot(twist.linear.x, twist.linear.y);
    const double yaw_rate = std::abs(twist.angular.z);
    const bool continuous = last_stamp_ && stamp - *last_stamp_ <= max_sample_gap_ &&
                            now - last_rx_ <= max_receive_gap_;
    last_stamp_ = stamp;
    last_rx_ = now;
    if (!continuous || !std::isfinite(speed) || !std::isfinite(yaw_rate) ||
        speed > linear_limit_ || yaw_rate > angular_limit_) {
      settled_from_.reset();
      return;
    }
    if (!settled_from_) settled_from_ = stamp;
  }

  static constexpr auto max_sample_gap_ = 200ms;
  static constexpr auto max_receive_gap_ = 500ms;
  double linear_limit_{0.0};
  double angular_limit_{0.0};
  Duration settle_{};
  Clock::time_point deadline_{};
  Clock::time_point last_rx_{};
  std::optional<Duration> last_stamp_;
  std::optional<Duration> settled_from_;
  rclcpp::Node::SharedPtr node_;
  rclcpp::executors::SingleThreadedExecutor executor_;
  rclcpp::Subscription<Odometry>::SharedPtr subscription_;
};
}  // namespace

AGENT_BT_PLUGIN_EXPORT {
  factory.registerNodeType<WaitForOdomStop>("WaitForOdomStop");
}
