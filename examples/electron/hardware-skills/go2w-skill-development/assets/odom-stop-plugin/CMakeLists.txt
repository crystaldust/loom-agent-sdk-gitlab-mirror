cmake_minimum_required(VERSION 3.16)
project(go2w_odom_stop_plugin LANGUAGES CXX)

find_package(ament_cmake REQUIRED)
find_package(behaviortree_cpp REQUIRED)
find_package(agent_bt_manager REQUIRED)
find_package(rclcpp REQUIRED)
find_package(nav_msgs REQUIRED)

add_library(go2w_odom_stop MODULE wait_for_odom_stop.cpp)
target_compile_features(go2w_odom_stop PRIVATE cxx_std_17)
ament_target_dependencies(go2w_odom_stop behaviortree_cpp agent_bt_manager rclcpp nav_msgs)
