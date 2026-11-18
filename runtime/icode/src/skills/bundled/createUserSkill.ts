import { registerBundledSkill } from '../bundledSkills.js'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
// Each .md is inlined as a RAW string at build time. The `with { type: 'text' }`
// attribute is required: Bun's default .md loader renders markdown to HTML,
// which would corrupt these SKILL.md templates (code fences, frontmatter).
// On first invocation they're extracted to disk for the model to Read/Grep.
import EXAMPLES_MD from './create-user-skill/references/EXAMPLES.md' with { type: 'text' }
import SKILL_TEMPLATE_MD from './create-user-skill/references/SKILL_TEMPLATE.md' with { type: 'text' }

// 捆绑的 reference 文件（raw markdown，见上方 import 的 `with { type: 'text' }`）。
// export 出来供 mdImportRawMarkdown 守护测试覆盖（与 claudeApiContent / verifyContent 的
// SKILL_FILES 同构），否则这两处 .md 导入是该守护的盲区。
export const SKILL_FILES: Record<string, string> = {
  'references/SKILL_TEMPLATE.md': SKILL_TEMPLATE_MD,
  'references/EXAMPLES.md': EXAMPLES_MD,
}

// Skill 正文。框架在有 files 时会自动 prepend
// "Base directory for this skill: <dir>"，模型可据此 Read/Grep
// references/SKILL_TEMPLATE.md 与 references/EXAMPLES.md。
const CREATE_USER_SKILL_PROMPT = `# 创建用户技能 (Create User Skill)

帮助用户从零创建一个新的自定义技能 (Skill)：生成符合规范的 SKILL.md，并按需创建捆绑资源。

## 何时使用 (When to use)

- 用户希望创建新的自定义技能 / 工作流能力
- 用户需要一个 SKILL.md 模板或脚手架
- 用户希望把某个领域知识或重复流程沉淀为可复用技能
- 触发措辞示例：「新建一个 skill」「帮我创建技能」「把这个流程做成 skill」

## 关键原则 (Critical Principles)

1. **最小目录结构**：仅在确有需要时创建 \`references/\`、\`scripts/\`、\`assets/\` 子目录；**绝不**创建空子目录。技能目录 + \`SKILL.md\` 是唯一必需的元素。
2. **直接产出，不走多轮问卷**：根据用户已提供的信息直接规划并生成 SKILL.md。仅当缺少关键信息（技能名 / 核心用途 / 触发场景）且无法合理推断时，才用一两句话简短追问，不要逐项盘问。

## 保存位置 (Where to save)

技能保存到下面任一级别（用户未指明时，按上下文推断并说明你的选择）：

- **项目级 (repo)**：\`.loom/skills/<skill-name>/SKILL.md\` —— 仅本项目可用，随仓库一起版本管理，并会出现在 ${LOOM_PRODUCT_NAME} 自定义技能管理页。适合项目专属工作流。
- **用户级 (personal)**：\`~/.loom/skills/<skill-name>/SKILL.md\` —— 跨所有项目可用。适合个人通用工作流。

两个位置下的技能都会被自动发现并加载，无需手动注册。

## 执行流程 (Process)

### 1. 明确技能需求

确定以下信息（已提供或可合理推断的就不必追问）：

- **技能名**：kebab-case（如 \`data-analysis\`、\`custom-review\`），描述性但简洁
- **用途**：此技能解决什么问题、实现什么工作流
- **触发场景**：何时应被激活，哪些用户措辞会触发它
- **所需资源**：是否需要参考文档 (\`references/\`)、脚本 (\`scripts/\`)、模板/资产 (\`assets/\`)
- **输入 / 输出**：需要什么信息，产出什么

信息齐备则直接进入下一步；仅关键项缺失时才简短追问一次。

### 2. 规划技能结构

\`\`\`
<skill-name>/
├── SKILL.md          (必需 - 始终创建)
├── references/       (可选 - 仅当需要参考文档时)
├── scripts/          (可选 - 仅当需要脚本/工具时)
└── assets/           (可选 - 仅当需要模板/文件时)
\`\`\`

### 3. 编写 SKILL.md

用 Write 工具在所选位置创建 \`<skill-name>/SKILL.md\`：

**必需 frontmatter**：

\`\`\`yaml
---
name: skill-name
description: 第三人称、清晰全面地描述技能的功能和使用时机（包含所有「何时使用」信息——这是主要的自动触发机制）
---
\`\`\`

**必需内容部分**：标题、场景、输入、流程（分步、祈使式）、输出、参考（如有捆绑资源）。

**编写指南**：

- 使用祈使式（「分析代码」而非「你应该分析代码」）
- 保持客观和指导性
- SKILL.md 控制在 500 行以内
- 显式引用捆绑资源（如「参见 \`references/api_guide.md\`」）

完整模板见 \`references/SKILL_TEMPLATE.md\`，多个领域的示例见 \`references/EXAMPLES.md\`（用 Read 工具查看）。

### 4. 按需创建捆绑资源

**仅**在第 1 步确定需要时，才创建对应子目录和文件：

- **\`references/\`**：详细文档、API 规范、领域知识、示例（描述性文件名）
- **\`scripts/\`**：确定性任务的脚本工具（加错误处理与文档，用 \`chmod +x\` 赋可执行权限，并提示用户自行测试）
- **\`assets/\`**：文件模板、样板代码、示例配置

不需要捆绑资源则完全跳过此步骤。

### 5. 验证

完成前检查：

- [ ] frontmatter 格式正确，\`name\` 为 kebab-case
- [ ] \`description\` 清晰全面、包含「何时使用」
- [ ] 说明使用祈使式
- [ ] 所有引用的文件都已在技能目录中创建
- [ ] 脚本（若有）已用 \`chmod +x\` 赋可执行权限
- [ ] 技能目录位于 \`.loom/skills/\` 或 \`~/.loom/skills/\` 下
- [ ] 与现有技能名不冲突（可用 Glob/Grep 检查 \`.loom/skills\` 与 \`~/.loom/skills\`）

## 输出 (Output)

- **技能目录** \`<skill-name>/\` 与 **SKILL.md**（+ 可选的 \`references/\`、\`scripts/\`、\`assets/\`）
- 完成后告知用户：保存位置、如何调用（\`/<skill-name> [参数]\`）、可直接编辑 SKILL.md 进一步优化

## 渐进式披露 (Progressive Disclosure)

- 保持 SKILL.md 精简聚焦
- 详细内容移至 \`references/\`，重复代码模式用 \`scripts/\`，输出模板存 \`assets/\`

## 参考 (References)

- \`references/SKILL_TEMPLATE.md\` —— SKILL.md 的完整模板（基础版 + 高级版 + 常见模式）
- \`references/EXAMPLES.md\` —— 5 个领域的用户技能完整示例
`

export function registerCreateUserSkill(): void {
  registerBundledSkill({
    name: 'create-user-skill',
    aliases: ['new-skill'],
    description:
      '帮助用户创建一个新的自定义技能 (Skill)：引导确定名称/用途/触发场景，生成符合规范的 SKILL.md 及按需的捆绑资源到 .loom/skills 或 ~/.loom/skills。',
    whenToUse:
      '当用户希望创建新的自定义技能、添加用户定义的工作流/能力，或需要 SKILL.md 模板时使用。触发措辞示例：「新建一个 skill」「帮我创建技能」「把这个流程做成 skill」。',
    argumentHint: '[技能名或想创建的技能的简述]',
    allowedTools: [
      'Read',
      'Write',
      'Edit',
      'Glob',
      'Grep',
      'Bash(mkdir:*)',
      'Bash(chmod:*)',
    ],
    userInvocable: true,
    files: SKILL_FILES,
    async getPromptForCommand(args) {
      const argBlock = args?.trim()
        ? `\n\n用户的描述：「${args.trim()}」`
        : ''
      return [{ type: 'text', text: CREATE_USER_SKILL_PROMPT + argBlock }]
    },
  })
}
