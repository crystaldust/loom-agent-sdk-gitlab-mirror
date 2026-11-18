#!/usr/bin/env python3
"""Compile the N-API OS adapter; signing and distribution are separate steps."""
import argparse
from pathlib import Path
import platform
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--include", required=True, type=Path, help="Directory containing node_api.h")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--testing", action="store_true", help="macOS: require explicit temporary keychain path")
    parser.add_argument("--node-lib", type=Path, help="Windows N-API import library")
    args = parser.parse_args()
    if not (args.include / "node_api.h").is_file():
        parser.error("node_api.h is missing")
    source = Path(__file__).with_name("auth-store-native.c")
    definitions = ["NAPI_VERSION=8", "NODE_GYP_MODULE_NAME=loom_auth_store"]
    if args.testing:
        definitions.append("LOOM_AUTH_NATIVE_TESTING")
    if platform.system() == "Darwin":
        command = ["clang", "-shared", "-fPIC", "-undefined", "dynamic_lookup", "-O2", "-Wall", "-Wextra", "-Werror",
                   "-Wno-deprecated-declarations", *["-D" + item for item in definitions], "-I" + str(args.include),
                   str(source), "-framework", "Security", "-framework", "CoreFoundation", "-o", str(args.output)]
    elif platform.system() == "Windows":
        if not args.node_lib or not args.node_lib.is_file():
            parser.error("Windows requires an existing --node-lib import library and a Developer Command Prompt")
        command = ["cl", "/LD", "/O2", "/W4", "/WX", *["/D" + item for item in definitions],
                   "/I" + str(args.include), str(source), str(source.with_name("win_delay_load_hook.cc")),
                   "/link", "/OUT:" + str(args.output), "/DELAYLOAD:node.exe", "delayimp.lib",
                   str(args.node_lib), "Crypt32.lib", "Advapi32.lib"]
    else:
        parser.error("Only macOS and Windows are supported")
    subprocess.run(command, check=True, timeout=90)


if __name__ == "__main__":
    main()
