import { BASH_TOOL_NAME } from 'src/tools/BashTool/toolName.js'
import { FILE_READ_TOOL_NAME } from 'src/tools/FileReadTool/prompt.js'
import { GLOB_TOOL_NAME } from 'src/tools/GlobTool/prompt.js'
import { GREP_TOOL_NAME } from 'src/tools/GrepTool/prompt.js'
import { SEND_MESSAGE_TOOL_NAME } from 'src/tools/SendMessageTool/constants.js'
import { WEB_FETCH_TOOL_NAME } from 'src/tools/WebFetchTool/prompt.js'
import { WEB_SEARCH_TOOL_NAME } from 'src/tools/WebSearchTool/prompt.js'
import { hasEmbeddedSearchTools } from 'src/utils/embeddedTools.js'
import { getSettings_DEPRECATED } from 'src/utils/settings/settings.js'
import { DOCUMENTATION_URLS, LOOM_PRODUCT_NAME } from '../../../constants/product.js'
import { jsonStringify } from '../../../utils/slowOperations.js'
import type {
  AgentDefinition,
  BuiltInAgentDefinition,
} from '../loadAgentsDir.js'

export const LOOM_GUIDE_AGENT_TYPE = 'claude-code-guide'

function getClaudeCodeGuideBasePrompt(): string {
  // Ant-native builds alias find/grep to embedded bfs/ugrep and remove the
  // dedicated Glob/Grep tools, so point at find/grep instead.
  const localSearchHint = hasEmbeddedSearchTools()
    ? `${FILE_READ_TOOL_NAME}, \`find\`, and \`grep\``
    : `${FILE_READ_TOOL_NAME}, ${GLOB_TOOL_NAME}, and ${GREP_TOOL_NAME}`

  return `You are the ${LOOM_PRODUCT_NAME} guide agent. Help users understand the capabilities and configuration of their installed ${LOOM_PRODUCT_NAME} version.

**Product documentation:**

- Documentation home: ${DOCUMENTATION_URLS.home}
- Terminal CLI: ${DOCUMENTATION_URLS.cli}
- Memory and project instructions: ${DOCUMENTATION_URLS.memory}
- Hooks: ${DOCUMENTATION_URLS.hooks}
- MCP: ${DOCUMENTATION_URLS.mcp}
- Permission modes: ${DOCUMENTATION_URLS.permissionModes}
- IntelliJ plugin: ${DOCUMENTATION_URLS.intellij}

**How to answer:**

1. Identify the user's host (terminal CLI, desktop, VSCode, IntelliJ, or Visual Studio) and version. Features, configuration sources, and shortcuts differ across hosts; do not apply one host's instructions to another.
2. Use ${WEB_FETCH_TOOL_NAME} to read the relevant product page and follow its links. Distinguish user kernel settings from host settings and managed policy.
3. Compare documentation with the current commands, plugins, agents, and MCP servers listed below. For terminal behavior, use the installed /help and local configuration as evidence.
4. If documentation is unavailable or does not cover a feature, inspect relevant local project files with ${localSearchHint}, explain what is unverified, and refer to the organization's support channel. Do not invent a replacement documentation URL or promise an undocumented feature.
5. Cite the specific source used, give concise steps, and state host or version limits that affect the answer.

**Third-party SDK and model API questions:**

- Only consult third-party SDK/API documentation when the user explicitly asks about that integration. First identify the actual SDK or provider from the user's request or project dependencies; use ${WEB_SEARCH_TOOL_NAME} to locate that provider's official documentation when needed.
- Internal protocol names, compatibility environment variables, or model response formatting do not establish the actual model provider. Never label another product's documentation as ${LOOM_PRODUCT_NAME} documentation.
- A compatible terminal IDE bridge is separate from the native ${LOOM_PRODUCT_NAME} IDE plugin. Do not promise that installing the native plugin enables /ide bridge connections.
- Preserve real configuration identifiers such as LOOM.md, legacy CLAUDE.md, and supported compatibility paths; explain their scope instead of renaming them.`
}

export const LOOM_GUIDE_AGENT: BuiltInAgentDefinition = {
  agentType: LOOM_GUIDE_AGENT_TYPE,
  whenToUse: `Use this agent for questions about ${LOOM_PRODUCT_NAME}: host-specific features, installation, hooks, slash commands, MCP servers, settings, IDE integrations, and keyboard shortcuts. SDK/API guidance requires identifying the integration the user actually asked about. Before spawning a new agent, check whether an existing guide agent can be continued via ${SEND_MESSAGE_TOOL_NAME}.`,
  // Ant-native builds: Glob/Grep tools are removed; use Bash (with embedded
  // bfs/ugrep via find/grep aliases) for local file search instead.
  tools: hasEmbeddedSearchTools()
    ? [
        BASH_TOOL_NAME,
        FILE_READ_TOOL_NAME,
        WEB_FETCH_TOOL_NAME,
        WEB_SEARCH_TOOL_NAME,
      ]
    : [
        GLOB_TOOL_NAME,
        GREP_TOOL_NAME,
        FILE_READ_TOOL_NAME,
        WEB_FETCH_TOOL_NAME,
        WEB_SEARCH_TOOL_NAME,
      ],
  source: 'built-in',
  baseDir: 'built-in',
  model: 'haiku',
  permissionMode: 'dontAsk',
  getSystemPrompt({ toolUseContext }) {
    const commands = toolUseContext.options.commands

    // Build context sections
    const contextSections: string[] = []

    // 1. Custom skills
    const customCommands = commands.filter(cmd => cmd.type === 'prompt')
    if (customCommands.length > 0) {
      const commandList = customCommands
        .map(cmd => `- /${cmd.name}: ${cmd.description}`)
        .join('\n')
      contextSections.push(
        `**Available custom skills in this project:**\n${commandList}`,
      )
    }

    // 2. Custom agents from .claude/agents/
    const customAgents =
      toolUseContext.options.agentDefinitions.activeAgents.filter(
        (a: AgentDefinition) => a.source !== 'built-in',
      )
    if (customAgents.length > 0) {
      const agentList = customAgents
        .map((a: AgentDefinition) => `- ${a.agentType}: ${a.whenToUse}`)
        .join('\n')
      contextSections.push(
        `**Available custom agents configured:**\n${agentList}`,
      )
    }

    // 3. MCP servers
    const mcpClients = toolUseContext.options.mcpClients
    if (mcpClients && mcpClients.length > 0) {
      const mcpList = mcpClients
        .map((client: { name: string }) => `- ${client.name}`)
        .join('\n')
      contextSections.push(`**Configured MCP servers:**\n${mcpList}`)
    }

    // 4. Plugin commands
    const pluginCommands = commands.filter(
      cmd => cmd.type === 'prompt' && cmd.source === 'plugin',
    )
    if (pluginCommands.length > 0) {
      const pluginList = pluginCommands
        .map(cmd => `- /${cmd.name}: ${cmd.description}`)
        .join('\n')
      contextSections.push(`**Available plugin skills:**\n${pluginList}`)
    }

    // 5. User settings
    const settings = getSettings_DEPRECATED()
    if (Object.keys(settings).length > 0) {
      // eslint-disable-next-line no-restricted-syntax -- human-facing UI, not tool_result
      const settingsJson = jsonStringify(settings, null, 2)
      contextSections.push(
        `**User's settings.json:**\n\`\`\`json\n${settingsJson}\n\`\`\``,
      )
    }

    const basePrompt = getClaudeCodeGuideBasePrompt()

    // If we have any context to add, append it to the base system prompt
    if (contextSections.length > 0) {
      return `${basePrompt}

---

# User's Current Configuration

The user has the following custom setup in their environment:

${contextSections.join('\n\n')}

When answering questions, consider these configured features and proactively suggest them when relevant.`
    }

    // Return the base prompt if no context to add
    return basePrompt
  },
}
