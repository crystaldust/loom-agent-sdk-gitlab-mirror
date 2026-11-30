#!/bin/bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source_dir=examples/electron
knowledge_dir=domainKnowledge
archive_root=loom-electron-demo
archive_name="$archive_root-$(date +%Y%m%d-%H%M).tgz"
archive_path="$repo_root/$archive_name"

if [[ -e "$archive_path" || -L "$archive_path" ]]; then
  printf '示例归档已存在，请稍后再打包：%s\n' "$archive_path" >&2
  exit 1
fi

staging_dir=$(mktemp -d "$repo_root/.pack-example.XXXXXX")
trap 'rm -r -- "$staging_dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

staged_example="$staging_dir/$archive_root"
mkdir -- "$staged_example"
git -C "$repo_root" ls-files -z -- "$source_dir/" |
  while IFS= read -r -d '' file; do
    destination="$staged_example/${file#"$source_dir/"}"
    mkdir -p -- "${destination%/*}"
    cp -pP -- "$repo_root/$file" "$destination"
  done

for file in package.json package-lock.json host-actions.md scene-instructions.md "$knowledge_dir/README.md" \
  "$knowledge_dir/cethik_skills_cascade.json"; do
  if [[ ! -f "$staged_example/$file" ]]; then
    printf '示例归档缺少必需文件：%s/%s。请确认文件已纳入 Git 跟踪。\n' "$source_dir" "$file" >&2
    exit 1
  fi
done

# Keep the optional layout reference named in the example's domain knowledge.
layout_image="$knowledge_dir/cethik-skills-cascade.png"
if [[ -f "$repo_root/$source_dir/$layout_image" && ! -e "$staged_example/$layout_image" ]]; then
  cp -pP -- "$repo_root/$source_dir/$layout_image" "$staged_example/$layout_image"
fi

COPYFILE_DISABLE=1 tar --no-xattrs -czf "$staging_dir/$archive_name" -C "$staging_dir" "$archive_root"
# Publish the completed archive without replacing a concurrent run's output.
ln -- "$staging_dir/$archive_name" "$archive_path"
printf '已生成示例归档 %s\n' "$archive_path"
