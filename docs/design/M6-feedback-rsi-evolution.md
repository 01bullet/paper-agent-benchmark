# M6 详细设计：用户反馈闭环与 ARSI RSI 自动进化

| 属性 | 内容 |
| --- | --- |
| **对应需求** | [SRS v2.0 - M6](../requirements/SRS_detailed_requirements.md#模块-m6用户反馈闭环与-arsi-rsi-自动进化)（`FR-M6-01` ~ `FR-M6-07`，`AC-M6-01` ~ `AC-M6-04`） |
| **对应拍板决策** | `DEC-02`（反馈记录 `modelMode/modelProvider/modelId` 归因）、`DEC-05`（验证集默认 0 退化晋级门槛、硬预留 `2 × RSI_TEST` 预算、8 态 RSI 实验状态机） |
| **上位架构依据** | [design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md#arsi-rsi-实现与项目映射)、[workers/rsi/README.md](../../workers/rsi/README.md)、[workers/rsi/recipe.yaml](../../workers/rsi/recipe.yaml)、[workers/rsi/target.yaml](../../workers/rsi/target.yaml) |
| **上下游边界** | 上游：复用 M4 统一 Outbox 同步反馈、依赖 M5 冻结三集与云端评测执行链及证据强鉴权；下游：管理员采用候选后触发 M2 Ed25519 签名发布与回退 |

---

## 1. 模块架构与代码目录映射

```mermaid
flowchart LR
    subgraph Client["客户端 (M4 Outbox 接入)"]
        FbUI["回答点赞/点踩组件：预览共享范围 -> 确认 -> 写本地 Outbox"]
    end

    subgraph Platform["云端 Benchmark 平台 (platform-web / core)"]
        FbCtrl["FeedbackController / AdminFeedbackController"]
        RsiCtrl["RsiExperimentController：三集互斥校验 · 预算硬预留 · 单活跃实验排队"]
        MySQL[("MySQL 8.4：answer_feedback / rsi_experiment / rsi_round / agent_candidate")]
        FbCtrl --> MySQL
        RsiCtrl --> MySQL
    end

    subgraph RsiWorker["独立 RSI 进化进程 (workers/rsi)"]
        Runner["ARSI WikiSkill Runtime：(含独立等价执行器降级方案)"]
        Target["Target 安全护栏：仅允许 paper-behavior.md & skills/*/SKILL.md"]
        Proposer["Proposer + Memory + 可选 Reflection：仅持有 RSI_TRAIN 只读凭证"]
        EvalAdapter["evaluator.paper-benchmark：桥接 M5 云端评测 -> ARSI Measurement"]
        Selector["Selector (DEC-05)：可比 + 覆盖不降 + 0 退化 + 严格提分"]
        Runner --> Proposer --> Target --> EvalAdapter --> Selector
    end

    M5["M5 云端评测链 & 证据强鉴权"]
    M2["M2 Ed25519 签名发布与回退"]

    FbUI -->|"Outbox PUT /feedback/{messageId}"| FbCtrl
    RsiCtrl -->|"派发实验配置与实验专属 RSI_TRAIN 凭证"| Runner
    EvalAdapter <-->|"提交 RSI_TRAIN / RSI_VAL / RSI_TEST 运行"| M5
    RsiCtrl -->|"管理员点击采用候选"| M2
```

### 1.1 代码目录规划
* **平台侧（`services/benchmark-platform/`）**：
  * `platform-web/.../improvement/`：`FeedbackController`、`AdminFeedbackController`、`AdminRsiExperimentController`；
  * `platform-core/.../improvement/`：`FeedbackService`、`RsiExperimentOrchestrator`、`DisjointSuiteValidator`、`RsiBudgetGuard`、`CandidateAdoptionService`。
* **RSI 独立执行器（`workers/rsi/`）**：
  * `arsi.version`：锁定 ARSI 上游提交 `25905ecc6af69b17549a7cf0f6956fc380d621fd`；
  * `target.yaml`：Target 安全白名单与保护黑名单（需同步放开 `plugins/paper-instructions/prompts/paper-behavior.md`）；
  * `proposer.paper.md`：项目自定义提议指令（支持纯 Prompt 改动、纯 Skill 改动或两者组合）；
  * `extension/index.mjs`：`evaluator.paper-benchmark` 正式桥接实现（将候选版本提交至 M5 云端评测并映射为 ARSI `Measurement`）；
  * `runner/experimentRunner.mjs`：对接云端平台领取实验、管理实验目录（`experiments/{experimentId}/memory/`、`reflection/`、`candidates/`）、上报轮次与独立测试结果。

---

## 2. 核心数据结构与存储设计

### 2.1 云端 MySQL 8.4 DDL 草案（`db/schema/006_improvement_rsi.sql`）

```sql
CREATE TABLE answer_feedback (
    feedback_id          CHAR(36)     NOT NULL PRIMARY KEY,
    workspace_id         CHAR(36)     NOT NULL,
    message_id           CHAR(36)     NOT NULL,
    device_id            CHAR(36)     NOT NULL,
    last_client_op_id    CHAR(36)     NOT NULL,
    agent_key            VARCHAR(64)  NOT NULL,
    agent_release_id     VARCHAR(64)  NOT NULL,
    corpus_revision_id   VARCHAR(64)  NOT NULL,
    model_mode           VARCHAR(24)  NOT NULL COMMENT 'PLATFORM_GATEWAY|LOCAL_ENDPOINT|BYOK',
    model_provider       VARCHAR(64)  NOT NULL,
    model_id             VARCHAR(128) NOT NULL,
    rating               VARCHAR(16)  NOT NULL COMMENT 'UP|DOWN',
    reason_text          TEXT         NULL COMMENT '仅用户确认共享时写入',
    shared_excerpt_key   VARCHAR(255) NULL COMMENT 'S3 授权共享片段对象键，取消共享时置 NULL 并撤销访问',
    consent_scope_json   JSON         NOT NULL,
    review_status        VARCHAR(24)  NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING|CONVERTED|IGNORED',
    converted_case_id    CHAR(36)     NULL,
    updated_at           DATETIME(3)  NOT NULL,
    UNIQUE KEY uk_fb_ws_msg (workspace_id, message_id),
    INDEX idx_fb_review_status (review_status, updated_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE rsi_experiment (
    experiment_id          CHAR(36)     NOT NULL PRIMARY KEY,
    agent_key              VARCHAR(64)  NOT NULL,
    baseline_release_id    VARCHAR(64)  NOT NULL,
    train_suite_version_id CHAR(36)     NOT NULL,
    val_suite_version_id   CHAR(36)     NOT NULL,
    test_suite_version_id  CHAR(36)     NOT NULL,
    target_scope           VARCHAR(32)  NOT NULL COMMENT 'PROMPT_ONLY|SKILL_ONLY|PROMPT_AND_SKILL',
    regression_policy_json JSON         NOT NULL COMMENT '默认 {"maxPassedRegressions":0,"requireCoverageNonDrop":true}',
    budget_json            JSON         NOT NULL COMMENT 'maxRounds, maxEvalRuns, elapsedWallMs, targetScore?',
    reserved_test_budget   JSON         NOT NULL COMMENT '硬预留 2x RSI_TEST 评测次数与时间',
    enable_reflection      TINYINT(1)   NOT NULL DEFAULT 0,
    status                 VARCHAR(32)  NOT NULL COMMENT 'QUEUED|RUNNING|INDEPENDENT_TESTING|COMPLETED|COMPLETED_INCOMPLETE_TEST|BUDGET_EXHAUSTED|CANCELLING|CANCELLED|FAILED',
    current_round          INT          NOT NULL DEFAULT 0,
    best_candidate_id      CHAR(36)     NULL,
    baseline_test_run_id   CHAR(36)     NULL,
    final_test_run_id      CHAR(36)     NULL,
    created_by             CHAR(36)     NOT NULL,
    created_at             DATETIME(3)  NOT NULL,
    updated_at             DATETIME(3)  NOT NULL,
    INDEX idx_rsi_status_time (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE agent_candidate (
    candidate_id           CHAR(36)     NOT NULL PRIMARY KEY,
    experiment_id          CHAR(36)     NOT NULL,
    parent_candidate_id    CHAR(36)     NULL,
    round_no               INT          NOT NULL,
    bundle_object_key      VARCHAR(255) NOT NULL,
    bundle_sha256          CHAR(64)     NOT NULL,
    diff_object_key        VARCHAR(255) NOT NULL,
    changed_files_json     JSON         NOT NULL,
    changed_bytes          INT          NOT NULL,
    validation_passed      TINYINT(1)   NOT NULL,
    adopted_release_id     VARCHAR(64)  NULL COMMENT '管理员人工采用后关联 M2 agent_release',
    created_at             DATETIME(3)  NOT NULL,
    INDEX idx_cand_exp_round (experiment_id, round_no),
    CONSTRAINT fk_cand_exp FOREIGN KEY (experiment_id) REFERENCES rsi_experiment(experiment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE rsi_round (
    experiment_id          CHAR(36)     NOT NULL,
    round_no               INT          NOT NULL,
    parent_candidate_id    CHAR(36)     NOT NULL,
    proposed_candidate_id  CHAR(36)     NULL,
    train_run_id           CHAR(36)     NOT NULL,
    val_run_id             CHAR(36)     NULL,
    selected_next_id       CHAR(36)     NOT NULL,
    promoted               TINYINT(1)   NOT NULL DEFAULT 0,
    selector_reason        VARCHAR(512) NOT NULL,
    memory_version         VARCHAR(32)  NULL,
    reflection_version     VARCHAR(32)  NULL,
    env_diff_json          JSON         NOT NULL COMMENT '记录云端 Linux 容器与目标客户端 OS/模型/profile 差异',
    created_at             DATETIME(3)  NOT NULL,
    PRIMARY KEY (experiment_id, round_no),
    CONSTRAINT fk_round_exp FOREIGN KEY (experiment_id) REFERENCES rsi_experiment(experiment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

---

## 3. 核心算法与安全护栏详细设计

### 3.1 反馈隐私撤回与模型归因设计
1. **显式预览授权**：客户端评价弹窗分两级——「仅提交点赞/点踩与版本/模型元信息」（默认）与「勾选共享回答片段/原因」；勾选后必经预览区核对明文片段。
2. **改评撤回共享**：用户经 Outbox 更新同一 `(workspaceId, messageId)` 且取消勾选共享片段时，云端立即将 `shared_excerpt_key` 置 `NULL`、`reason_text` 置 `NULL` 并删除/失效对应 S3 对象，管理员立即可见“用户已撤回片段共享”。
3. **模型归因标签**：管理台在每条反馈行高亮标出 `model_mode`（`PLATFORM_GATEWAY` 标“标准模型”，`LOCAL_ENDPOINT`/`BYOK` 标“非标模型 + 具体 modelId”），帮助管理员甄别是 Agent 策略缺陷还是用户自选弱模型所致。

### 3.2 实验创建 3 道硬准入校验与并发排队
`POST /api/v1/admin/rsi-experiments` 受理前同步执行三项校验（任一失败返 `422`）：
1. **用途与兼容校验**：三集 `purpose` 必须分别为 `RSI_TRAIN`、`RSI_VAL`、`RSI_TEST`，且全部兼容 `baselineReleaseId` 的能力与语料授权；
2. **逻辑用例 ID 严格互斥校验**：从 `suite_case` 提取三集 `case_id` 集合 $C_{\text{train}}, C_{\text{val}}, C_{\text{test}}$，校验 $(C_{\text{train}} \cap C_{\text{val}}) \cup (C_{\text{train}} \cap C_{\text{test}}) \cup (C_{\text{val}} \cap C_{\text{test}}) = \emptyset$；非空时拒绝创建并返回 `duplicateCaseIds: [...]`；
3. **预算硬预留校验（`DEC-05`）**：计算 `reservedTestEvals = 2 * testSuite.caseCount` 与对应墙钟预留时间，校验 `budget.maxEvalRuns >= valSuite.caseCount + (trainSuite.caseCount + valSuite.caseCount) + reservedTestEvals`（至少覆盖基线验证 + 1 轮迭代 + 2 次独立测试）；
4. **并发上限**：数据库按 `status IN ('RUNNING', 'INDEPENDENT_TESTING')` 控制同时仅 1 场活跃实验，其余新实验进入 `QUEUED` 顺序排队。

### 3.3 Target 白名单与行为 Prompt 接入（对齐 `CAL-03`）
更新 `services/agents/paper-agent/bundle/plugins/paper-instructions/index.js` 同时加载只读 `AGENTS.md`（基础底线，保护不可改）与可选 `prompts/paper-behavior.md`（行为策略，RSI 可改）；更新 `workers/rsi/target.yaml`（按实验 `target_scope` 动态装配生效条目）：

```yaml
schemaVersion: rsi.target/v1
id: target.paper-agent-v1
entries:
  - path: plugins/paper-instructions/prompts/paper-behavior.md
    kind: file
    description: 论文 Agent 的行为策略 Prompt（如证据缺口声明与引用核对策略）
    changes: [modify]
    content: { encoding: utf-8, minBytes: 1, maxBytes: 32768 }
  - path: plugins/paper-instructions/skills
    kind: directory
    description: 论文研究工作流的 Markdown Skill
    include: ['*/SKILL.md']
    changes: [create, modify, delete]
    content: { encoding: utf-8, minBytes: 1, maxBytes: 65536 }
protected:
  - bundle.yaml
  - agent.yaml
  - dependencies.lock
  - '**/AGENTS.md'
  - '**/package.json'
  - '**/index.js'
  - '**/cordis.patch.yml'
constraints:
  maxChangedFiles: 4
  maxChangedBytes: 65536
```
任何修改 `protected` 路径、非白名单路径或超过 `4 文件 / 65536 字节` 的候选输出均在 Application 层直接拒绝。

### 3.4 WikiSkill 多轮循环与 $G_t=1$ Selector 判定算法（`DEC-05`）

```ts
function selectNextParent(parentVal: EvalReport, candVal: EvalReport, comparison: ComparisonReport, policy: RegressionPolicy) {
  // 1. 必须通过 M5 五项可比性守卫
  if (!comparison.comparable) {
    return { promoted: false, reason: `不可比: ${comparison.incomparabilityReasons.join(', ')}` };
  }
  // 2. 验证集有效覆盖率不得下降
  if (policy.requireCoverageNonDrop && candVal.coverageRate < parentVal.coverageRate) {
    return { promoted: false, reason: `覆盖率下降: ${parentVal.coverageRate} -> ${candVal.coverageRate}` };
  }
  // 3. 原 PASSED 用例（及守卫用例）退化数不超过阈值（首期默认 0 退化）
  if (comparison.diffCounts.regressed > policy.maxPassedRegressions) {
    return { promoted: false, reason: `触发防回归约束: 出现 ${comparison.diffCounts.regressed} 例退化 (上限 ${policy.maxPassedRegressions})` };
  }
  // 4. 通过率必须严格提高
  if (candVal.passRate !== null && parentVal.passRate !== null && candVal.passRate > parentVal.passRate) {
    return { promoted: true, reason: `满足 Gt=1 且验证集通过率严格提升: ${parentVal.passRate} -> ${candVal.passRate}` };
  }
  return { promoted: false, reason: `验证集通过率未严格提升 (${parentVal.passRate} -> ${candVal.passRate})` };
}
```

### 3.5 Memory / Reflection 隔离与 ARSI 降级路径
* **凭证物理隔离**：平台为每场实验签发短期受限令牌 `RsiTrainOnlyToken(experimentId)` 注入给 Proposer、Memory 与 Reflection 模块；该令牌访问 M5 任何 `RSI_VAL`/`RSI_TEST` 证据或跨实验证据均由 `EvidenceAccessGuard` 返回 `403`。
* **Memory 快照**：存放在 `experiments/{experimentId}/memory/v{t}.md`（与只读论文知识库完全分离），每轮训练后更新并记录下一轮实际引用的 `memory_version`。
* **Reflection 边界**：仅在 `enable_reflection == 1` 时开启，只允许修订实验目录内优化器自身的提议提示词资源，校验通过后记录 `reflection_version`。
* **契约验证与降级预案**：首期优先验证 `workers/rsi/extension/index.mjs`（ARSI 自定义 `evaluator.paper-benchmark`）将候选提交 M5 并映射回 ARSI `Measurement`；若上游 ARSI 运行时在候选隔离或证据边界存在不可兼容限制，直接启用 `runner/standaloneWikiSkillRunner.mjs`（共享同一份 `target.yaml`、`proposer.paper.md`、MySQL 表与 M5 评测接口），实现完全等价的 WikiSkill 迭代闭环。

---

## 4. 兼容性、安全与验证策略

* **候选绝不自动上线**：实验结束后仅生成对比报告（含云端 Linux 与客户端 OS/模型差异说明）；只有管理员在界面显式点击“采用”才会调用 M2 `CandidateAdoptionService` 走打包 → Ed25519 签名 → 登记 `agent_release` → 切换 `active-release`；同时支持一键回退。
* **独立测试中断标识**：若 `INDEPENDENT_TESTING` 阶段任一次运行失败或被取消，实验状态置 `COMPLETED_INCOMPLETE_TEST`，界面与报告顶部红标警示「独立测试验证未完成」。
* **验证矩阵**：
  * 后端（Testcontainers MySQL + S3）：测试反馈赞改踩幂等、改评撤回共享后片段不可读、三集合重复用例 `422`、预算不足 `422`、单活跃实验排队；
  * RSI 集成测试（`workers/rsi/validate.mjs` + 联调环境）：测试纯 Prompt 候选与纯 Skill 候选均能在隔离 DSH 实效加载、改 `index.js` 或超字节限额被 Target 拦截、0 退化守卫拒绝带退化的提分候选、审计优化器输入快照与 M5 日志确认 `RSI_VAL`/`RSI_TEST` 零泄露、采用转 Ed25519 签名发布与客户端回退。
