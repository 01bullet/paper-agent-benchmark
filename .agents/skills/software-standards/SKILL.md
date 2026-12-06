---
name: software-standards
description: 在 paper-agent 中采用或核对项目软件规范，涵盖 Git 分支、提交、PR 和冲突处理，L1–L4 用户确认边界，DSH 镜像与源码修改，代码评审、构建依赖、接口与数据兼容、安全隐私，以及 OpenSpec 和 Spec Kit 的开发工作流。
---

# software规范标准

从当前仓库根目录工作。按用户已经授权的范围执行，先处理可独立完成的工作，再就需要用户决定的事项提出具体问题。

## L1–L4 用户确认

| 级别 | 典型操作 | 确认方式 |
| --- | --- | --- |
| L1 只读与讨论 | 查阅仓库、查看 Git 状态和差异、在对话中解释或拟定方案 | 直接推进。 |
| L2 可撤销的本地工作 | 修改请求范围内的代码和文档、生成规格或计划、运行本地验证 | 用户的任务请求已覆盖这些操作时直接执行。只澄清会实质改变交付的歧义。 |
| L3 Git 状态变更与共享操作 | 暂存和提交、创建或切换分支、普通合并、推送、创建 PR | 按已有的明确授权执行。范围不明时，说明拟执行的动作、涉及的文件或分支，以及远端目标（如适用），再请用户确认。 |
| L4 高影响或难以撤销 | 强制推送、改写已发布历史、删除分支、不可恢复地删除数据、影响用户或数据的生产变更 | 确认授权覆盖具体动作和目标。授权不明确时，先说明影响、可用的恢复方式，再请求确认。 |

- 分开判断每个动作。用户明确要求提交时，授权已覆盖该提交所需的暂存。推送和合并按其各自的授权判断。
- 确认需求或方案解决的是范围问题。用户同时授权实施时，从现有产物接着推进。权限审批按工具和环境的实际要求处理。

## Git 规范

本仓库默认使用 `main`、`dev` 和个人 `feature`。其中 `dev` 承担 Git Flow 中 `develop` 的职责。`main` 和 `dev` 通过 PR/MR 合并。小需求沿用当前分支，通过 Spec Kit 规格目录区分。

涉及暂存、提交、分支操作、PR/MR、合并或冲突时，先按 L1–L4 确定授权范围，再应用完整 Git 规范。团队需要临时分支时，按工作类型选择 `feature/`、`hotfix/` 或 `release/`。[Git 规范](references/git.md)

涉及 DSH 时，区分 `dsh-mirror` 官方历史同步、`vendor/dsh/` 官方快照更新和项目补丁。拟修改 DSH 上游源码时，先说明拟改文件、官方扩展点不足之处、影响和验证方式，取得用户明确确认后再编辑。[DSH 维护方式](../../../vendor/README.md)

## 推荐开发工作流

- 有多项场景或分批验收的大需求，先用 `$define-openspec-requirement` 建 OpenSpec 变更，再用 `$split-openspec-change <变更名>` 生成拆分表。按编号逐项生成或关联 Spec Kit 规格。范围明确的小改动可按用户要求直接处理。[大需求](../define-openspec-requirement/SKILL.md) · [拆分](../split-openspec-change/SKILL.md)
- 拆分和规格已确认后，以 `breakdown.md` 里的规格目录为准，分别调用 `$speckit-plan`、`$speckit-tasks`、`$speckit-implement`。在三个阶段的脚本调用中传相同的 `SPECIFY_FEATURE_DIRECTORY` 和 `SPECIFY_FEATURE_NO_PERSIST=1`。[开发工作流示例](references/workflow.md)
- 发生需求调整时，用 `$revise-openspec-requirements` 检查受影响的规格、依赖和验收。整批交付验收后，用 `$consolidate-openspec-change <变更名>` 更新 OpenSpec 的需求、设计和开发总文档。[需求调整](../revise-openspec-requirements/SKILL.md) · [完工归并](../consolidate-openspec-change/SKILL.md)

## 工程规范

实现后、归并或请求合并前，按改动规模评审实际代码差异。涉及构建和依赖、接口和数据、安全和隐私时，核对对应条目。[工程规范](references/engineering.md)

## 验证与交付

- 让改动与需求范围一致，复用已存在的接口和验证。优先从实际使用入口检查受影响的行为。改动涉及兼容性、契约或数据时，核对既有调用方和已有数据。
- 区分产物写完、实现完成和验收通过。逐项记录适用的验证命令或场景、结果和待验证项。涉及多个小需求时补做大需求的整体验收，再按能力和章节归并已交付的行为。
- 使用 OpenSpec 变更名和小需求编号关联规格、任务、验证记录和总文档。交付时说明改了什么、如何验证、还有哪些决定或风险需要用户处理。[协作约定](../split-openspec-change/references/handoff.md)
