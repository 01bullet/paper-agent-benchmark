<!--
Sync Impact Report
Version: uninitialized → 0.1.0 (initial draft)
Added: verifiable requirements, scoped changes, verification, development workflow, and governance
Removed: none
Deferred: record the ratification date when the project owner adopts the draft
-->

# paper-agent 项目章程

## Core Principles

### I. 需求可验收

功能规格写明使用场景、预期结果和可观察的验收条件。实现方案引用对应需求，让评审者能判断方案是否满足目标。

### II. 改动围绕需求

实现优先复用已有接口、数据结构和流程。需要改变现有行为时，在规格中写明受影响的入口和使用方式。

### III. 验证覆盖受影响的行为

通过实际使用入口验证验收场景，优先运行覆盖受影响行为的现有检查。现有检查遗漏具体回归风险时，补充相应的验证。交付时记录验证方式、结果和待验证项。

## 开发流程

用规格记录需求和验收条件，用计划记录实现决策，用任务跟踪实施和验证。需求变化时，同步更新对应文档。

## Governance

项目维护者评审并采纳章程及修订。修订时记录变更内容和日期。按语义化版本标记修订，破坏性变更使用主版本，新增原则使用次版本，措辞澄清使用修订版本。评审规格、方案和实现时，以已采纳的章程核对相关原则。

**Version**: 0.1.0 | **Ratified**: 待采纳 | **Last Amended**: 2026-12-05
