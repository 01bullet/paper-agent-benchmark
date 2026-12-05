# 开发工作流

本仓库用 OpenSpec 管理大需求和交付后的总文档，用 Spec Kit 管理每个小需求的规格、计划、任务和实施。一个大需求对应一个 OpenSpec 变更，拆出的小需求各有独立规格目录，可以在同一个 Git 分支上推进。


从仓库根目录打开 Codex。下文以 `$` 开头的是发给 Codex 的技能调用，标注为 Bash 的命令在终端执行。示例从头到尾使用同一个变更名 `export-library`。

需要查看 Git 提交、分支、L1–L4 确认和验收约定时，在 Codex 中调用 `$software-standards`。[software规范标准](../../software-standards/SKILL.md)

### 1. 定义大需求

向 `$define-openspec-requirement` 说明要解决的问题、涉及的用户场景、本批交付范围和验收结果。如果多个能力必须一起正常工作，把对应的整体验收条件也写进去。[大需求技能](../../define-openspec-requirement/SKILL.md)

```text
$define-openspec-requirement 用 export-library 作为变更名。
用户可以将选中的论文导出为 Markdown，并将导出的文件重新导入论文库。
这一批交付涵盖导出和重新导入。整体验收时，往返后的论文标题、DOI 和引用关系应与导出前一致。
```

默认的 OpenSpec 变更会在 `openspec/changes/export-library/` 下生成以下文件。技能校验产物后会返回实际变更名和可复制的拆分命令。

| 文件 | 内容 |
| --- | --- |
| `proposal.md` | 目标、本批交付范围和受影响的能力 |
| `specs/<能力>/spec.md` | 相较现行规格发生的需求变化及验收场景 |
| `design.md` | 已明确的设计决策和约束 |
| `tasks.md` | 大需求级的实施和整体验收任务 |

### 2. 拆分并选定小需求

把上一步返回的变更名传给拆分技能。它会读取对应的 OpenSpec 产物，生成 `openspec/changes/export-library/breakdown.md`。拆分表为每项需求记录编号、验收范围、父需求、依赖、规格路径和验证进度。多个小需求都参与的场景，例如导出后重新导入，保留在整体验收里。[拆分技能](../../split-openspec-change/SKILL.md)

```text
$split-openspec-change export-library
```

确认拆分后，按依赖选择一项并生成它的 Spec Kit 规格。技能会在 `breakdown.md` 回填实际的 `spec.md` 路径。

```text
$split-openspec-change export-library R01
```

例如，`R01` 可以对应导出，`R02` 可以对应重新导入。`R01` 是大需求内的编号，`specs/001-export-markdown/` 是对应的示例目录。后续以拆分表中的实际路径为准。如果单独用 `$speckit-specify` 编写规格，在 `spec.md` 中注明 `export-library / R01`，再将规格路径交给拆分技能关联。[Spec Kit 规格技能](../../speckit-specify/SKILL.md)

### 3. 用 Spec Kit 逐项开发

规格确认后，在 Codex 中依次调用 `$speckit-plan`、`$speckit-tasks` 和 `$speckit-implement`。三个阶段使用同一个 `SPECIFY_FEATURE_DIRECTORY`。切换到下一项时，从 `breakdown.md` 取该项的目录，再传给各阶段。`SPECIFY_FEATURE_NO_PERSIST=1` 阻止脚本把本次目录选择写入 `.specify/feature.json`。[计划](../../speckit-plan/SKILL.md) · [任务](../../speckit-tasks/SKILL.md) · [实施](../../speckit-implement/SKILL.md)

以下三条发给 Codex，按顺序执行。将示例目录替换为当前小需求的实际目录。

```text
$speckit-plan 为 export-library / R01 制定计划。运行 Spec Kit 脚本时设置 SPECIFY_FEATURE_DIRECTORY=specs/001-export-markdown 和 SPECIFY_FEATURE_NO_PERSIST=1。
$speckit-tasks 为 export-library / R01 生成任务。运行 Spec Kit 脚本时设置 SPECIFY_FEATURE_DIRECTORY=specs/001-export-markdown 和 SPECIFY_FEATURE_NO_PERSIST=1。
$speckit-implement 实施 export-library / R01。运行 Spec Kit 脚本时设置 SPECIFY_FEATURE_DIRECTORY=specs/001-export-markdown 和 SPECIFY_FEATURE_NO_PERSIST=1。
```

计划和任务产物分别写入该小需求目录的 `plan.md` 和 `tasks.md`。实施完成后，按 `spec.md` 的验收条件检查结果，将验证方式和结果记回 `breakdown.md`。拆分表里的「待规格」「待实现」「待验收」「已验证」「已取消」用于定位下一步。续作时，先核对计划和任务是否仍对应最新规格，再从待补齐或待更新的阶段继续。

如果要在终端核对脚本将读取的规格，可以查看返回的 `FEATURE_DIR` 和 `FEATURE_SPEC`。

```bash
env SPECIFY_FEATURE_DIRECTORY=specs/001-export-markdown SPECIFY_FEATURE_NO_PERSIST=1 \
  .specify/scripts/bash/check-prerequisites.sh --paths-only --json
```

### 4. 验收并归并总文档

归并以本次交付范围为单位。先验收范围内的小需求，再验证 `breakdown.md` 中的整体验收场景。以本例为例，分别验证导出和导入后，还要实际做一次往返核对。归并技能会根据代码、测试结果和验收记录核对覆盖范围。仍有缺项时，先按小需求编号列出剩余工作。[归并技能](../../consolidate-openspec-change/SKILL.md)

```text
$consolidate-openspec-change export-library
```

验收完成后，技能按受影响的能力和章节更新总文档，并记录其对应的规格与验证来源。归档可以在调用时一并指定，例如 `$consolidate-openspec-change export-library，归并后归档`。

| 总文档 | 内容 |
| --- | --- |
| `openspec/specs/<能力>/spec.md` | 已交付的现行需求和验收场景 |
| `openspec/design/<能力>/<章节>.md` | 已交付的设计决策、结构和数据流 |
| `openspec/development/<能力>/<章节>.md` | 开发与集成约定，其中 `api.md` 记录接口契约 |

### 中途调整需求

交付范围、接口约定或验收条件发生变化时，说明新旧差异，以及对已有行为的兼容要求。调整技能会沿父需求、子规格、共享接口和依赖分析影响，更新受影响的 OpenSpec 计划、拆分表和 Spec Kit 规格。验收条件变化的条目回到对应阶段，保留原验证记录。新的行为在完成交付验收后写入现行总文档。[需求调整技能](../../revise-openspec-requirements/SKILL.md)

```text
$revise-openspec-requirements 调整 export-library。重新导入时，如果 DOI 与库中已有论文相同，复用已有记录并保留引用关系。检查导入规格以及整体验收中受影响的条件。
```

### Git 分支与协作约定

`main`、`dev` 和个人 `feature` 分支由你管理。项目技能沿用当前工作区和分支。小需求由「OpenSpec 变更名 + 小需求编号」标识，关联到各自的规格目录。需要查询编号、状态、归并记录或目录结构时，参照项目的协作约定。[协作约定](../../split-openspec-change/references/handoff.md)
