---
name: split-openspec-change
description: 从本项目的 OpenSpec 大需求拆出可独立验收的 Spec Kit 小需求，记录覆盖关系和实施顺序。也可按编号为一个小需求生成或关联 spec.md。
---

# 拆分 OpenSpec 大需求

按项目约定定位大需求和记录拆分结果。[协作约定](references/handoff.md)

1. 根据用户给的变更名或上下文选定一个 OpenSpec 大需求。如果尚无对应提案，用用户描述先建立提案。用 `openspec status --change "<变更>" --json` 读取产物，结合需求增量、方案和实施任务厘清范围与验收条件。[openspec-propose](../openspec-propose/SKILL.md)
2. 按可单独交付或验证的行为拆分。为每项写清目标、边界、验收场景、所覆盖的父需求和依赖。每条在范围内的父需求至少对应一项。跨小需求才能验证的条件保留在大需求的整体验收里。按实际依赖排顺序。
3. 写入或增量更新 `breakdown.md`。保留现有编号、规格路径、交付证据及用户已确认的拆法。重复拆分先匹配已有条目。修订验收范围时用需求调整技能处理相关文档。[revise-openspec-requirements](../revise-openspec-requirements/SKILL.md)
4. 单独调用拆分时，交付拆分表和下一项命令，例如 `$split-openspec-change export-library R02`。用户用编号、名称或顺序唯一指明一个小需求时，使用 Spec Kit 在当前会话编写这一个 `spec.md`，随后回填路径。已存在规格时，关联用户指定或能唯一匹配来源的文件，复用原路径。直接调用 Spec Kit 的用户可把变更名和小需求编号写进规格，之后按来源关联。[speckit-specify](../speckit-specify/SKILL.md)

拆分和规格编写结束于交付前记录。整批实施、验收完成后走归并技能。[consolidate-openspec-change](../consolidate-openspec-change/SKILL.md)
