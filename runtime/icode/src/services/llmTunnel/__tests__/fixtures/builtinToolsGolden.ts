/**
 * 29 个内置工具归一化后的 golden 产物。**生成物，不要手改。**
 *
 * 重生成：`LOOM_UPDATE_GOLDEN=1 <bun> test src/services/llmTunnel/__tests__/toolSchemaGolden.test.ts`
 * （cwd 为 resources/icode，bun 用 resources/bin/<platform>/bun）
 *
 * 为什么用提交进仓的常量而不是 toMatchSnapshot()：全内核零处使用 bun 快照，引入它等于新开一套
 * 需要维护的 __snapshots__ 产物；而 golden 的全部价值在于**规则改动时的 diff 能在 MR 里被 review**，
 * 快照文件在 review 时通常被划过去。
 *
 * 这份钉的是「归一化后」的产物。「归一化前」的形态漂移由 toolSchemaRealTools.test.ts 的
 * 命中分布断言与反证闸负责。
 */
export const BUILTIN_TOOLS_GOLDEN: Record<string, unknown> = {
  "Agent": {
    "type": "object",
    "properties": {
      "description": {
        "type": "string",
        "description": "A short (3-5 word) description of the task"
      },
      "prompt": {
        "type": "string",
        "description": "The task for the agent to perform"
      },
      "subagent_type": {
        "description": "The type of specialized agent to use for this task",
        "type": "string"
      },
      "model": {
        "description": "Optional model override for this agent. Takes precedence over the agent definition's model frontmatter. If omitted, uses the agent definition's model, or inherits from the parent.",
        "type": "string",
        "enum": [
          "sonnet",
          "opus",
          "haiku"
        ]
      },
      "run_in_background": {
        "description": "Set to true to run this agent in the background. You will be notified when it completes.",
        "type": "boolean"
      },
      "name": {
        "description": "Name for the spawned agent. Makes it addressable via SendMessage({to: name}) while running.",
        "type": "string"
      },
      "team_name": {
        "description": "Team name for spawning. Uses current team context if omitted.",
        "type": "string"
      },
      "mode": {
        "description": "Permission mode for spawned teammate (e.g., \"plan\" to require plan approval).",
        "type": "string",
        "enum": [
          "acceptEdits",
          "bypassPermissions",
          "default",
          "dontAsk",
          "plan"
        ]
      },
      "isolation": {
        "description": "Isolation mode. \"worktree\" creates a temporary git worktree so the agent works on an isolated copy of the repo.",
        "type": "string",
        "enum": [
          "worktree"
        ]
      }
    },
    "required": [
      "description",
      "prompt"
    ],
    "additionalProperties": false
  },
  "TaskOutput": {
    "type": "object",
    "properties": {
      "task_id": {
        "type": "string",
        "description": "The task ID to get output from"
      },
      "block": {
        "description": "Whether to wait for completion",
        "default": true,
        "type": "boolean"
      },
      "timeout": {
        "default": 30000,
        "description": "Max wait time in ms",
        "type": "number",
        "minimum": 0,
        "maximum": 600000
      }
    },
    "required": [
      "task_id",
      "block",
      "timeout"
    ],
    "additionalProperties": false
  },
  "Bash": {
    "type": "object",
    "properties": {
      "command": {
        "type": "string",
        "description": "The command to execute"
      },
      "timeout": {
        "description": "Optional timeout in milliseconds (max 600000)",
        "type": "number"
      },
      "description": {
        "description": "Clear, concise description of what this command does in active voice. Never use words like \"complex\" or \"risk\" in the description - just describe what it does.\n\nFor simple commands (git, npm, standard CLI tools), keep it brief (5-10 words):\n- ls → \"List files in current directory\"\n- git status → \"Show working tree status\"\n- npm install → \"Install package dependencies\"\n\nFor commands that are harder to parse at a glance (piped commands, obscure flags, etc.), add enough context to clarify what it does:\n- find . -name \"*.tmp\" -exec rm {} \\; → \"Find and delete all .tmp files recursively\"\n- git reset --hard origin/main → \"Discard all local changes and match remote main\"\n- curl -s url | jq '.data[]' → \"Fetch JSON from URL and extract data array elements\"",
        "type": "string"
      },
      "run_in_background": {
        "description": "Set to true to run this command in the background. Use Read to read the output later.",
        "type": "boolean"
      },
      "dangerouslyDisableSandbox": {
        "description": "Set this to true to dangerously override sandbox mode and run commands without sandboxing.",
        "type": "boolean"
      }
    },
    "required": [
      "command"
    ],
    "additionalProperties": false
  },
  "Glob": {
    "type": "object",
    "properties": {
      "pattern": {
        "type": "string",
        "description": "The glob pattern to match files against"
      },
      "path": {
        "description": "The directory to search in. If not specified, the current working directory will be used. IMPORTANT: Omit this field to use the default directory. DO NOT enter \"undefined\" or \"null\" - simply omit it for the default behavior. Must be a valid directory path if provided.",
        "type": "string"
      }
    },
    "required": [
      "pattern"
    ],
    "additionalProperties": false
  },
  "Grep": {
    "type": "object",
    "properties": {
      "pattern": {
        "type": "string",
        "description": "The regular expression pattern to search for in file contents"
      },
      "path": {
        "description": "File or directory to search in (rg PATH). Defaults to current working directory.",
        "type": "string"
      },
      "glob": {
        "description": "Glob pattern to filter files (e.g. \"*.js\", \"*.{ts,tsx}\") - maps to rg --glob",
        "type": "string"
      },
      "output_mode": {
        "description": "Output mode: \"content\" shows matching lines (supports -A/-B/-C context, -n line numbers, head_limit), \"files_with_matches\" shows file paths (supports head_limit), \"count\" shows match counts (supports head_limit). Defaults to \"files_with_matches\".",
        "type": "string",
        "enum": [
          "content",
          "files_with_matches",
          "count"
        ]
      },
      "-B": {
        "description": "Number of lines to show before each match (rg -B). Requires output_mode: \"content\", ignored otherwise.",
        "type": "number"
      },
      "-A": {
        "description": "Number of lines to show after each match (rg -A). Requires output_mode: \"content\", ignored otherwise.",
        "type": "number"
      },
      "-C": {
        "description": "Alias for context.",
        "type": "number"
      },
      "context": {
        "description": "Number of lines to show before and after each match (rg -C). Requires output_mode: \"content\", ignored otherwise.",
        "type": "number"
      },
      "-n": {
        "description": "Show line numbers in output (rg -n). Requires output_mode: \"content\", ignored otherwise. Defaults to true.",
        "type": "boolean"
      },
      "-i": {
        "description": "Case insensitive search (rg -i)",
        "type": "boolean"
      },
      "type": {
        "description": "File type to search (rg --type). Common types: js, py, rust, go, java, etc. More efficient than include for standard file types.",
        "type": "string"
      },
      "head_limit": {
        "description": "Limit output to first N lines/entries, equivalent to \"| head -N\". Works across all output modes: content (limits output lines), files_with_matches (limits file paths), count (limits count entries). Defaults to 250 when unspecified. Pass 0 for unlimited (use sparingly — large result sets waste context).",
        "type": "number"
      },
      "offset": {
        "description": "Skip first N lines/entries before applying head_limit, equivalent to \"| tail -n +N | head -N\". Works across all output modes. Defaults to 0.",
        "type": "number"
      },
      "multiline": {
        "description": "Enable multiline mode where . matches newlines and patterns can span lines (rg -U --multiline-dotall). Default: false.",
        "type": "boolean"
      }
    },
    "required": [
      "pattern"
    ],
    "additionalProperties": false
  },
  "ExitPlanMode": {
    "type": "object",
    "properties": {
      "allowedPrompts": {
        "description": "Prompt-based permissions needed to implement the plan. These describe categories of actions rather than specific commands.",
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "tool": {
              "type": "string",
              "enum": [
                "Bash"
              ],
              "description": "The tool this prompt applies to"
            },
            "prompt": {
              "type": "string",
              "description": "Semantic description of the action, e.g. \"run tests\", \"install dependencies\""
            }
          },
          "required": [
            "tool",
            "prompt"
          ],
          "additionalProperties": false
        }
      }
    }
  },
  "Read": {
    "type": "object",
    "properties": {
      "file_path": {
        "type": "string",
        "description": "The absolute path to the file to read"
      },
      "offset": {
        "description": "The line number to start reading from. Only provide if the file is too large to read at once",
        "type": "integer",
        "minimum": 0,
        "maximum": 9007199254740991
      },
      "limit": {
        "description": "The number of lines to read. Only provide if the file is too large to read at once.",
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991
      },
      "pages": {
        "description": "Page range for PDF files (e.g., \"1-5\", \"3\", \"10-20\"). Only applicable to PDF files. Maximum 20 pages per request.",
        "type": "string"
      }
    },
    "required": [
      "file_path"
    ],
    "additionalProperties": false
  },
  "Edit": {
    "type": "object",
    "properties": {
      "file_path": {
        "type": "string",
        "description": "The absolute path to the file to modify"
      },
      "old_string": {
        "type": "string",
        "description": "The text to replace"
      },
      "new_string": {
        "type": "string",
        "description": "The text to replace it with (must be different from old_string)"
      },
      "replace_all": {
        "description": "Replace all occurrences of old_string (default false)",
        "default": false,
        "type": "boolean"
      }
    },
    "required": [
      "file_path",
      "old_string",
      "new_string"
    ],
    "additionalProperties": false
  },
  "Write": {
    "type": "object",
    "properties": {
      "file_path": {
        "type": "string",
        "description": "The absolute path to the file to write (must be absolute, not relative)"
      },
      "content": {
        "type": "string",
        "description": "The content to write to the file"
      }
    },
    "required": [
      "file_path",
      "content"
    ],
    "additionalProperties": false
  },
  "NotebookEdit": {
    "type": "object",
    "properties": {
      "notebook_path": {
        "type": "string",
        "description": "The absolute path to the Jupyter notebook file to edit (must be absolute, not relative)"
      },
      "cell_id": {
        "description": "The ID of the cell to edit. When inserting a new cell, the new cell will be inserted after the cell with this ID, or at the beginning if not specified.",
        "type": "string"
      },
      "new_source": {
        "type": "string",
        "description": "The new source for the cell"
      },
      "cell_type": {
        "description": "The type of the cell (code or markdown). If not specified, it defaults to the current cell type. If using edit_mode=insert, this is required.",
        "type": "string",
        "enum": [
          "code",
          "markdown"
        ]
      },
      "edit_mode": {
        "description": "The type of edit to make (replace, insert, delete). Defaults to replace.",
        "type": "string",
        "enum": [
          "replace",
          "insert",
          "delete"
        ]
      }
    },
    "required": [
      "notebook_path",
      "new_source"
    ],
    "additionalProperties": false
  },
  "WebFetch": {
    "type": "object",
    "properties": {
      "url": {
        "type": "string",
        "format": "uri",
        "description": "The URL to fetch content from"
      },
      "prompt": {
        "type": "string",
        "description": "The prompt to run on the fetched content"
      }
    },
    "required": [
      "url",
      "prompt"
    ],
    "additionalProperties": false
  },
  "external_capability_search": {
    "type": "object",
    "properties": {
      "provider": {
        "type": "string",
        "minLength": 1,
        "maxLength": 200
      },
      "capability": {
        "type": "string",
        "minLength": 1,
        "maxLength": 200
      },
      "access": {
        "type": "string",
        "enum": [
          "read",
          "write",
          "unknown"
        ]
      },
      "authorization": {
        "type": "string",
        "enum": [
          "required",
          "not_required",
          "unknown"
        ]
      }
    },
    "required": [
      "provider",
      "capability",
      "access",
      "authorization"
    ],
    "additionalProperties": false
  },
  "ade_subsession": {
    "type": "object",
    "properties": {
      "prompt": {
        "type": "string",
        "minLength": 1,
        "description": "要发给子会话的问题/指令"
      },
      "title": {
        "description": "子会话标题",
        "type": "string"
      },
      "process_mode": {
        "description": "处理模式，缺省 default",
        "type": "string"
      }
    },
    "required": [
      "prompt"
    ],
    "additionalProperties": false
  },
  "ask_knowledge_base": {
    "type": "object",
    "properties": {
      "query": {
        "type": "string",
        "minLength": 1,
        "description": "知识库检索问题（用户问题原文或其检索式改写）"
      }
    },
    "required": [
      "query"
    ],
    "additionalProperties": false
  },
  "TodoWrite": {
    "type": "object",
    "properties": {
      "todos": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "content": {
              "type": "string",
              "minLength": 1
            },
            "status": {
              "type": "string",
              "enum": [
                "pending",
                "in_progress",
                "completed"
              ]
            },
            "activeForm": {
              "type": "string",
              "minLength": 1
            }
          },
          "required": [
            "content",
            "status",
            "activeForm"
          ],
          "additionalProperties": false
        },
        "description": "The updated todo list"
      }
    },
    "required": [
      "todos"
    ],
    "additionalProperties": false
  },
  "WebSearch": {
    "type": "object",
    "properties": {
      "query": {
        "type": "string",
        "minLength": 2,
        "description": "The search query to use"
      },
      "allowed_domains": {
        "description": "Only include search results from these domains",
        "type": "array",
        "items": {
          "type": "string"
        }
      },
      "blocked_domains": {
        "description": "Never include search results from these domains",
        "type": "array",
        "items": {
          "type": "string"
        }
      }
    },
    "required": [
      "query"
    ],
    "additionalProperties": false
  },
  "TaskStop": {
    "type": "object",
    "properties": {
      "task_id": {
        "description": "The ID of the background task to stop",
        "type": "string"
      },
      "shell_id": {
        "description": "Deprecated: use task_id instead",
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "AskUserQuestion": {
    "type": "object",
    "properties": {
      "questions": {
        "minItems": 1,
        "maxItems": 4,
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "question": {
              "type": "string",
              "description": "The complete question to ask the user. Should be clear, specific, and end with a question mark. Example: \"Which library should we use for date formatting?\" If multiSelect is true, phrase it accordingly, e.g. \"Which features do you want to enable?\""
            },
            "header": {
              "type": "string",
              "description": "Very short label displayed as a chip/tag (max 12 chars). Examples: \"Auth method\", \"Library\", \"Approach\"."
            },
            "options": {
              "minItems": 2,
              "maxItems": 4,
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "label": {
                    "type": "string",
                    "description": "The display text for this option that the user will see and select. Should be concise (1-5 words) and clearly describe the choice."
                  },
                  "description": {
                    "type": "string",
                    "description": "Explanation of what this option means or what will happen if chosen. Useful for providing context about trade-offs or implications."
                  },
                  "preview": {
                    "description": "Optional preview content rendered when this option is focused. Use for mockups, code snippets, or visual comparisons that help users compare options. See the tool description for the expected content format.",
                    "type": "string"
                  }
                },
                "required": [
                  "label",
                  "description"
                ],
                "additionalProperties": false
              },
              "description": "The available choices for this question. Must have 2-4 options. Each option should be a distinct, mutually exclusive choice (unless multiSelect is enabled). There should be no 'Other' option, that will be provided automatically."
            },
            "multiSelect": {
              "default": false,
              "description": "Set to true to allow the user to select multiple options instead of just one. Use when choices are not mutually exclusive.",
              "type": "boolean"
            }
          },
          "required": [
            "question",
            "header",
            "options",
            "multiSelect"
          ],
          "additionalProperties": false
        },
        "description": "Questions to ask the user (1-4 questions)"
      },
      "answers": {
        "description": "User answers collected by the permission component",
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {
          "type": "string"
        },
        "properties": {}
      },
      "annotations": {
        "description": "Optional per-question annotations from the user (e.g., notes on preview selections). Keyed by question text.",
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {
          "type": "object",
          "properties": {
            "preview": {
              "description": "The preview content of the selected option, if the question used previews.",
              "type": "string"
            },
            "notes": {
              "description": "Free-text notes the user added to their selection.",
              "type": "string"
            }
          },
          "additionalProperties": false
        },
        "properties": {}
      },
      "metadata": {
        "description": "Optional metadata for tracking and analytics purposes. Not displayed to user.",
        "type": "object",
        "properties": {
          "source": {
            "description": "Optional identifier for the source of this question (e.g., \"remember\" for /remember command). Used for analytics tracking.",
            "type": "string"
          }
        },
        "additionalProperties": false
      }
    },
    "required": [
      "questions"
    ],
    "additionalProperties": false
  },
  "Skill": {
    "type": "object",
    "properties": {
      "skill": {
        "type": "string",
        "description": "The skill name. E.g., \"commit\", \"review-pr\", or \"pdf\""
      },
      "args": {
        "description": "Optional arguments for the skill",
        "type": "string"
      }
    },
    "required": [
      "skill"
    ],
    "additionalProperties": false
  },
  "EnterPlanMode": {
    "type": "object",
    "properties": {},
    "additionalProperties": false
  },
  "EnterWorktree": {
    "type": "object",
    "properties": {
      "name": {
        "description": "Optional name for a new worktree. Each \"/\"-separated segment may contain only letters, digits, dots, underscores, and dashes; max 64 chars total. A random name is generated if not provided. Mutually exclusive with `path`.",
        "type": "string"
      },
      "path": {
        "description": "Absolute path to an existing worktree of the current repository to switch into instead of creating a new one. Must appear in `git worktree list` for the current repo. Mutually exclusive with `name`.",
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "ExitWorktree": {
    "type": "object",
    "properties": {
      "action": {
        "type": "string",
        "enum": [
          "keep",
          "remove"
        ],
        "description": "\"keep\" leaves the worktree and branch on disk; \"remove\" deletes both."
      },
      "discard_changes": {
        "description": "Required true when action is \"remove\" and the worktree has uncommitted files or unmerged commits. The tool will refuse and list them otherwise.",
        "type": "boolean"
      }
    },
    "required": [
      "action"
    ],
    "additionalProperties": false
  },
  "SendMessage": {
    "type": "object",
    "properties": {
      "to": {
        "type": "string",
        "description": "Recipient: teammate name, or \"*\" for broadcast to all teammates"
      },
      "summary": {
        "description": "A 5-10 word summary shown as a preview in the UI (required when message is a string)",
        "type": "string"
      },
      "message": {
        "anyOf": [
          {
            "type": "string",
            "description": "Plain text message content"
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "shutdown_request"
              },
              "reason": {
                "type": "string"
              }
            },
            "required": [
              "type"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "shutdown_response"
              },
              "request_id": {
                "type": "string"
              },
              "approve": {
                "type": "boolean"
              },
              "reason": {
                "type": "string"
              }
            },
            "required": [
              "type",
              "request_id",
              "approve"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "plan_approval_response"
              },
              "request_id": {
                "type": "string"
              },
              "approve": {
                "type": "boolean"
              },
              "feedback": {
                "type": "string"
              }
            },
            "required": [
              "type",
              "request_id",
              "approve"
            ],
            "additionalProperties": false
          }
        ]
      }
    },
    "required": [
      "to",
      "message"
    ],
    "additionalProperties": false
  },
  "TeamCreate": {
    "type": "object",
    "properties": {
      "team_name": {
        "type": "string",
        "description": "Name for the new team to create."
      },
      "description": {
        "description": "Team description/purpose.",
        "type": "string"
      },
      "agent_type": {
        "description": "Type/role of the team lead (e.g., \"researcher\", \"test-runner\"). Used for team file and inter-agent coordination.",
        "type": "string"
      }
    },
    "required": [
      "team_name"
    ],
    "additionalProperties": false
  },
  "TeamDelete": {
    "type": "object",
    "properties": {},
    "additionalProperties": false
  },
  "SendUserMessage": {
    "type": "object",
    "properties": {
      "message": {
        "type": "string",
        "description": "The message for the user. Supports markdown formatting."
      },
      "attachments": {
        "description": "Optional file paths (absolute or relative to cwd) to attach. Use for photos, screenshots, diffs, logs, or any file the user should see alongside your message.",
        "type": "array",
        "items": {
          "type": "string"
        }
      },
      "status": {
        "type": "string",
        "enum": [
          "normal",
          "proactive"
        ],
        "description": "Use 'proactive' when you're surfacing something the user hasn't asked for and needs to see now — task completion while they're away, a blocker you hit, an unsolicited status update. Use 'normal' when replying to something the user just said."
      }
    },
    "required": [
      "message",
      "status"
    ],
    "additionalProperties": false
  },
  "ListMcpResourcesTool": {
    "type": "object",
    "properties": {
      "server": {
        "description": "Optional server name to filter resources by",
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "ReadMcpResourceTool": {
    "type": "object",
    "properties": {
      "server": {
        "type": "string",
        "description": "The MCP server name"
      },
      "uri": {
        "type": "string",
        "description": "The resource URI to read"
      }
    },
    "required": [
      "server",
      "uri"
    ],
    "additionalProperties": false
  },
  "ToolSearch": {
    "type": "object",
    "properties": {
      "query": {
        "type": "string",
        "description": "Query to find deferred tools. Use \"select:<tool_name>\" for direct selection, or keywords to search."
      },
      "max_results": {
        "default": 5,
        "description": "Maximum number of results to return (default: 5)",
        "type": "number"
      }
    },
    "required": [
      "query",
      "max_results"
    ],
    "additionalProperties": false
  }
}
