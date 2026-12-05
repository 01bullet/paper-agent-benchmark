---
name: define-openspec-requirement
description: 把本项目的新大需求整理为可拆分的 OpenSpec 提案，定义本批交付范围和整体验收，输出可直接交给 split-openspec-change 的变更名。
---

# 定义 OpenSpec 大需求

从用户的自然语言需求或已有需求材料出发，生成一项 OpenSpec 变更。沿用当前分支和仓库内的 OpenSpec 根目录。[项目协作约定](../split-openspec-change/references/handoff.md)

1. **明确交付范围。** 梳理目标、受益用户或调用方、主要使用场景、本批范围、既有约束和整体验收。阅读现行规格和相关活动变更，识别需要新增或调整的能力以及与既有工作的依赖。相同范围已有活动变更时复用其名称，按实际状态继续；用户要改已有需求的目标或验收时用需求调整技能。[revise-openspec-requirements](../revise-openspec-requirements/SKILL.md)
2. **收敛关键问题。** 按用户明确的交付结果组织一个大需求。写出小需求各自完成后仍需整体验证的场景，例如数据往返、跨能力协作或兼容性。只有未决问题会改变交付范围或验收时才澄清，其他未定决策按计划中的假设或待定项记录。
3. **建立 OpenSpec 变更。** 采用用户给出的变更名或推导有意义的 kebab-case 名称。使用 OpenSpec 提案技能按当前 schema 写入产物。默认 schema 下，提案说明交付目标与边界，需求增量按能力记录可验收行为，设计记录已明确的方案或约束，任务记录交付级实施和联合验证。小需求编号和 Spec Kit 规格由拆分阶段生成。[openspec-propose](../openspec-propose/SKILL.md)
4. **交付拆分入口。** 用 `openspec status --change "<变更名>" --json` 核对实际产物，并用 `openspec validate "<变更名>" --type change` 校验。确认每条交付目标可追溯到需求或验收，跨能力验收有记录。返回实际变更名、提案路径、仍需决定的事项，以及可复制的 `$split-openspec-change <变更名>` 命令。本技能以生成和校验大需求产物为结束点。[split-openspec-change](../split-openspec-change/SKILL.md)
