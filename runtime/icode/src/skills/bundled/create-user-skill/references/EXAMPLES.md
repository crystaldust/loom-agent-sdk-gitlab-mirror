# 用户技能示例 (User Skill Examples)

本文档提供可以在 `skills/` 中创建的用户技能的具体示例。

## 示例1: 数据分析技能 (Data Analysis Skill)

**用例**: 组织需要针对其特定指标的自定义数据分析工作流。

**技能结构**:
```
skills/analyze-metrics/
├── SKILL.md
├── references/
│   └── metrics_schema.md
└── scripts/
    └── calculate_kpis.py
```

**SKILL.md**:
```markdown
---
name: analyze-metrics
description: 分析业务指标并生成KPI报告。在分析销售数据、计算KPI或为团队生成指标报告时使用。
---

# 分析指标 (Analyze Metrics)

## 适用场景 (Scenario)

当用户需要分析业务指标或生成KPI报告时使用。

## 输入 (Inputs)

**必需**:
- 时间段 (例如,"上周", "2024年第一季度")
- 指标类型 (销售、参与度、收入)

**可选**:
- 趋势分析的比较期
- 特定过滤器 (地区、产品、团队)

## 参考 (References)

- `references/metrics_schema.md` — 详细的指标定义和公式
- `scripts/calculate_kpis.py` — KPI计算工具

## 执行流程 (Process)

### 步骤1: 收集数据

根据指标类型识别数据源。
参考 `references/metrics_schema.md` 获取指标定义。

### 步骤2: 计算KPI

运行计算脚本:
```bash
python scripts/calculate_kpis.py --period "last week" --metric sales
```

### 步骤3: 生成报告

创建包含以下内容的markdown报告:
- KPI摘要表
- 趋势分析
- 关键洞察
- 建议

## 输出 (Output)

保存到 `reports/metrics_YYYY-MM-DD.md` 的Markdown报告,包含:
- 执行摘要
- KPI值和趋势
- 可视化表示 (表格/图表)
- 可操作的洞察
```

## 示例2: 代码审查检查清单技能 (Code Review Checklist Skill)

**用例**: 团队有特定的代码审查标准和检查清单。

**技能结构**:
```
skills/team-code-review/
├── SKILL.md
└── references/
    ├── review_standards.md
    └── security_checklist.md
```

**SKILL.md**:
```markdown
---
name: team-code-review
description: 按照团队特定标准和安全指南审查代码更改。在审查拉取请求、评估代码质量或执行安全审计时使用。
---

# 团队代码审查 (Team Code Review)

## 适用场景 (Scenario)

在为团队项目审查代码更改时使用。

## 输入 (Inputs)

**必需**:
- 代码更改 (diff、PR编号或文件路径)
- 审查类型 (功能、错误修复、重构、安全)

## 参考 (References)

- `references/review_standards.md` — 团队编码标准
- `references/security_checklist.md` — 安全审查检查清单

## 执行流程 (Process)

### 步骤1: 理解更改

审查代码diff并理解更改的目的。

### 步骤2: 检查标准合规性

验证代码遵循 `references/review_standards.md` 中的团队标准:
- 命名约定
- 错误处理模式
- 测试要求
- 文档标准

### 步骤3: 安全审查

对于安全敏感的更改,应用 `references/security_checklist.md` 中的检查清单:
- 输入验证
- 身份验证/授权
- 数据保护
- 依赖安全

### 步骤4: 生成审查

创建结构化审查,包含:
- 更改摘要
- 标准合规性说明
- 安全发现 (如适用)
- 建议改进
- 批准建议

## 输出 (Output)

代码审查评论,包含:
- 清晰结构 (摘要、发现、建议)
- 具体行引用
- 问题的严重级别
- 可操作的反馈
```

## 示例3: API文档生成器 (API Documentation Generator)

**用例**: 以组织的标准格式生成API文档。

**技能结构**:
```
skills/generate-api-docs/
├── SKILL.md
├── scripts/
│   └── extract_endpoints.py
└── assets/
    └── api_doc_template.md
```

**SKILL.md**:
```markdown
---
name: generate-api-docs
description: 从代码生成API文档。在记录REST API、创建端点引用或更新API文档时使用。
---

# 生成API文档 (Generate API Docs)

## 适用场景 (Scenario)

当用户需要创建或更新API文档时使用。

## 输入 (Inputs)

**必需**:
- API代码位置 (文件路径或目录)
- API框架 (Express、FastAPI、Flask等)

**可选**:
- 要更新的现有文档
- 要记录的特定端点

## 参考 (References)

- `scripts/extract_endpoints.py` — 端点提取工具
- `assets/api_doc_template.md` — 文档模板

## 执行流程 (Process)

### 步骤1: 提取端点

运行提取脚本:
```bash
python scripts/extract_endpoints.py --path /path/to/api --framework express
```

这会生成包含端点元数据的JSON文件。

### 步骤2: 生成文档

对于每个端点,使用 `assets/api_doc_template.md` 创建文档部分:
- 端点路径和方法
- 描述
- 参数
- 请求体模式
- 响应模式
- 请求/响应示例
- 错误码

### 步骤3: 组织输出

按以下方式组织文档:
- 资源组
- 组内按字母顺序
- 包含目录

## 输出 (Output)

位于 `api/API_REFERENCE.md` 的Markdown文件,包含:
- 完整的端点文档
- 按资源类型组织
- 每个端点的代码示例
- 身份验证要求
```

## 示例4: 发布说明生成器 (Release Notes Generator)

**用例**: 从git提交和PR生成发布说明。

**技能结构**:
```
skills/generate-release-notes/
├── SKILL.md
└── scripts/
    └── parse_commits.py
```

**SKILL.md**:
```markdown
---
name: generate-release-notes
description: 从git历史和拉取请求生成发布说明。在准备发布、创建变更日志或记录版本更改时使用。
---

# 生成发布说明 (Generate Release Notes)

## 适用场景 (Scenario)

在为新版本创建发布说明时使用。

## 输入 (Inputs)

**必需**:
- 版本号 (例如,"v1.2.0")
- 之前的版本标签 (例如,"v1.1.0")

**可选**:
- 发布日期 (默认为今天)
- 目标受众 (开发者、最终用户、内部)

## 执行流程 (Process)

### 步骤1: 收集更改

提取版本之间的提交:
```bash
git log v1.1.0..v1.2.0 --oneline
```

### 步骤2: 分类更改

按类型分组更改:
- 功能 (新功能)
- 改进 (现有功能增强)
- 错误修复 (问题解决)
- 重大更改 (API更改)
- 文档 (文档更新)

如果可用,使用约定式提交格式 (feat:, fix:, docs:等)

### 步骤3: 格式化发布说明

创建结构化发布说明:

```markdown
# 发布 v1.2.0 (YYYY-MM-DD)

## 功能
- 功能A: 描述
- 功能B: 描述

## 改进
- 改进A: 描述

## 错误修复
- 修复A: 描述 (#123)
- 修复B: 描述 (#124)

## 重大更改
- 更改A: 描述和迁移指南

## 贡献者
- @user1, @user2
```

### 步骤4: 添加迁移指南

对于重大更改,包含迁移说明。

## 输出 (Output)

保存到 `releases/v1.2.0.md` 的发布说明,包含:
- 清晰分类
- 链接的问题/PR
- 重大更改的迁移指南
- 贡献者致谢
```

## 示例5: 数据库迁移技能 (Database Migration Skill)

**用例**: 按照团队约定生成和管理数据库迁移。

**技能结构**:
```
skills/create-db-migration/
├── SKILL.md
├── references/
│   └── migration_standards.md
└── assets/
    └── migration_template.sql
```

**SKILL.md**:
```markdown
---
name: create-db-migration
description: 按照团队标准创建数据库迁移脚本。在创建模式更改、修改表或管理数据库迁移时使用。
---

# 创建数据库迁移 (Create Database Migration)

## 适用场景 (Scenario)

在创建数据库模式更改或迁移时使用。

## 输入 (Inputs)

**必需**:
- 迁移目的 (例如,"添加用户电子邮件列")
- 数据库类型 (PostgreSQL、MySQL等)

**可选**:
- 受影响的表
- 回滚要求

## 参考 (References)

- `references/migration_standards.md` — 团队迁移约定
- `assets/migration_template.sql` — SQL模板

## 执行流程 (Process)

### 步骤1: 生成迁移ID

使用时间戳创建迁移ID:
```
YYYYMMDDHHMMSS_migration_name.sql
```

示例: `20240115143022_add_user_email.sql`

### 步骤2: 创建迁移文件

使用 `assets/migration_template.sql` 中的模板:

```sql
-- Migration: Add user email column
-- Created: YYYY-MM-DD
-- Author: [Your Name]

-- Up Migration
BEGIN;

ALTER TABLE users ADD COLUMN email VARCHAR(255);
CREATE INDEX idx_users_email ON users(email);

COMMIT;

-- Down Migration (Rollback)
BEGIN;

DROP INDEX idx_users_email;
ALTER TABLE users DROP COLUMN email;

COMMIT;
```

### 步骤3: 添加安全检查

遵循 `references/migration_standards.md` 中的标准:
- 在事务中包装
- 添加回滚脚本
- 包含索引创建
- 处理NULL值
- 先在预发布环境测试

### 步骤4: 记录更改

添加迁移文档:
- 目的和上下文
- 受影响的表
- 性能影响
- 回滚程序

## 输出 (Output)

位于 `/migrations/YYYYMMDDHHMMSS_migration_name.sql` 的迁移文件,包含:
- 上行和下行迁移
- 安全检查和事务
- 清晰文档
- 回滚说明
```

## 展示的最佳实践 (Best Practices Demonstrated)

### 1. 清晰的触发场景 (Clear Trigger Scenarios)

每个示例在描述中都有具体的"何时使用"信息,明确说明技能何时应该激活。

### 2. 渐进式披露 (Progressive Disclosure)

示例展示如何:
- 保持SKILL.md聚焦和简洁
- 将详细信息移至 `references/`
- 对可重用工具使用 `scripts/`
- 在 `assets/` 中存储模板

### 3. 可操作的说明 (Actionable Instructions)

所有示例使用:
- 祈使式 ("提取提交"、"生成报告")
- 分步流程
- 具体代码示例
- 清晰的输出规范

### 4. 资源组织 (Resource Organization)

示例展示正确使用:
- `references/` 用于文档和标准
- `scripts/` 用于自动化和工具
- `assets/` 用于模板和样板

### 5. 领域特定适应 (Domain-Specific Adaptation)

每个示例都针对特定领域:
- 数据分析
- 代码审查
- API文档
- 发布管理
- 数据库迁移

## 创建自己的用户技能 (Creating Your Own User Skill)

基于这些示例,遵循以下模式:

1. **识别需求**: 哪些工作流是重复的或复杂的?
2. **定义触发器**: 技能何时应该激活?
3. **规划资源**: 需要哪些参考文档、脚本或资产?
4. **创建结构**: 在 `skills/` 中设置目录
5. **编写SKILL.md**: 带有适当前置信息的清晰说明
6. **添加资源**: 包含有用的文档和工具
7. **测试**: 验证技能按预期工作
8. **迭代**: 根据实际使用情况改进

记住: 从简单开始,根据需要添加复杂性。一个做好一件事的技能比试图做所有事的复杂技能更好。
