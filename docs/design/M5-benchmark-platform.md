# M5 详细设计：Benchmark 评测维护台与离线执行

| 属性 | 内容 |
| --- | --- |
| **对应需求** | [SRS v2.0 - M5](../requirements/SRS_detailed_requirements.md#模块-m5benchmark-评测维护台与离线执行)（`FR-M5-01` ~ `FR-M5-07`，`AC-M5-01` ~ `AC-M5-04`） |
| **对应拍板决策** | `DEC-04`（首期禁用 LLM-as-a-Judge 参与正式判分，全面采用可核查规则判分 + 人工复核） |
| **上位架构依据** | [architecture.md](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)、[design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md#benchmark-维护台)、[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md) |
| **实现红线** | 正式维护台前端必须基于 `apps/client-ui`、DSH 共享控件与 `api.md` 重新开发，**严禁复制或改写 `docs/prototype/benchmark-console.html`**，严禁沿用原型中的简化路径或跨行平均口径 |
| **上下游边界** | 上游：依赖 M1 `ADMIN` 角色守卫、M2 内部评测接口与发布目录、M3 冻结语料修订；下游：向 M6 提供统一的云端评测执行链与按 `runPurpose + experimentId` 强鉴权的证据读取接口 |

---

## 1. 模块架构与代码目录映射

```mermaid
flowchart LR
    subgraph UI["Benchmark 维护台 (apps/client-ui/src/views/benchmark)"]
        Entry["双入口导航 (SegmentedTabs)：按 Agent / 按评测集（作用域收敛）"]
        Pages["6 大业务视图：概览 · 用例库 · 评测集 · 运行 · 报告与对照 · 反馈/RSI"]
        Charts["ECharts 业务组件：TrendChart · OutcomeBar · DiffBar"]
        Entry --> Pages --> Charts
    end

    subgraph Platform["Benchmark 平台 (platform-web / core / infra)"]
        BCtrl["Case / Suite / Run / Report / Baseline / Comparison / Metrics Controllers"]
        BSvc["BenchmarkDomainServices：用例版本锁 · 冻结集 · 可比性守卫 · 证据作用域鉴权"]
        MySQL[("MySQL 8.4：benchmark_* 表族")]
        S3[("S3 兼容存储：逐例回答、产物与评分证据")]
        BCtrl --> BSvc --> MySQL
        BSvc --> S3
    end

    subgraph Worker["独立离线执行器 (benchmark-worker)"]
        Poller["RunDispatcher & LeaseManager：租约领取 · attempt 重试(上限2) · CANCELLING 兜底"]
        Scorer["RuleScoringEngine (DEC-04)：QA 规则判分 · TASK 产物规则判分 · 5 态分流"]
        Poller --> Scorer
    end

    PaperAgent["M2 论文 Agent 微服务：/internal/v1/evaluation-runs/**：受限 Linux 容器隔离 DSH"]

    UI -->|"经 Host 代理 HTTPS /api/v1/admin/**"| BCtrl
    Poller <-->|"内部接口：领冻结清单 & 回写结果/证据"| BSvc
    Poller -->|"内网 Worker 身份 (带 epoch + requestDigest)"| PaperAgent
```

### 1.1 代码目录规划
* **前端维护台（`apps/client-ui/src/`）**：
  * `views/benchmark/`：`OverviewView.tsx`、`CaseLibraryView.tsx`、`SuiteView.tsx`、`RunsView.tsx`、`ComparisonView.tsx`；
  * `components/charts/`：`TrendLineChart.tsx`、`OutcomeBarChart.tsx`、`ComparisonDiffChart.tsx`（按需引入 ECharts `LineChart` / `BarChart`，读取宿主 `--dsw-*` 颜色与字体）；
  * `stores/benchmarkScopeStore.ts`：维护 `(entryMode, agentKey, suiteVersionId)` 联动收敛逻辑。
* **平台业务层（`services/benchmark-platform/`）**：
  * `platform-web/.../benchmark/`：7 组 Admin Controller 与 ProblemDetail 错误映射；
  * `platform-core/.../benchmark/`：`CaseReviewService`、`SuiteFreezeService`、`RunOrchestrationService`、`HumanReviewService`、`BaselineAndComparisonService`、`EvidenceAccessGuard`。
* **离线评测执行器（`services/benchmark-platform/benchmark-worker/`）**：
  * `BenchmarkWorkerApplication.java`（独立启动包）；
  * `execution/`：`RunLeasePoller`、`AgentEvalDispatcher`、`CancelCoordinator`；
  * `scoring/`：`QaRuleScorer`、`TaskArtifactRuleScorer`、`EvidenceUploader`。

---

## 2. 核心数据结构与存储设计

### 2.1 云端 MySQL 8.4 DDL 草案（`db/schema/005_benchmark.sql`）

```sql
CREATE TABLE benchmark_case (
    case_id             CHAR(36)     NOT NULL PRIMARY KEY COMMENT '稳定逻辑用例 ID（RSI 互斥校验键）',
    kind                VARCHAR(16)  NOT NULL COMMENT 'QA|TASK',
    source_feedback_id  CHAR(36)     NULL COMMENT '若由 M6 点踩反馈转化而来',
    created_by          CHAR(36)     NOT NULL,
    created_at          DATETIME(3)  NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE benchmark_case_version (
    case_version_id     CHAR(36)     NOT NULL PRIMARY KEY,
    case_id             CHAR(36)     NOT NULL,
    version_no          INT          NOT NULL,
    corpus_revision_id  VARCHAR(64)  NOT NULL,
    source_ids_json     JSON         NOT NULL,
    input_json          JSON         NOT NULL,
    expectation_json    JSON         NOT NULL,
    rubric_json         JSON         NOT NULL,
    review_status       VARCHAR(24)  NOT NULL COMMENT 'DRAFT|IN_REVIEW|APPROVED|CHANGES_REQUESTED',
    review_reason       VARCHAR(512) NULL,
    reviewed_by         CHAR(36)     NULL,
    reviewed_at         DATETIME(3)  NULL,
    version_lock        BIGINT       NOT NULL DEFAULT 0,
    created_at          DATETIME(3)  NOT NULL,
    UNIQUE KEY uk_case_ver (case_id, version_no),
    CONSTRAINT fk_cv_case FOREIGN KEY (case_id) REFERENCES benchmark_case(case_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE benchmark_suite (
    suite_id            CHAR(36)     NOT NULL PRIMARY KEY,
    name                VARCHAR(128) NOT NULL,
    description         VARCHAR(512) NULL,
    created_by          CHAR(36)     NOT NULL,
    created_at          DATETIME(3)  NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE benchmark_suite_version (
    suite_version_id    CHAR(36)     NOT NULL PRIMARY KEY,
    suite_id            CHAR(36)     NOT NULL,
    version_no          INT          NOT NULL,
    purpose             VARCHAR(24)  NOT NULL COMMENT 'REGRESSION|RSI_TRAIN|RSI_VAL|RSI_TEST',
    corpus_revision_id  VARCHAR(64)  NOT NULL,
    case_count          INT          NOT NULL,
    created_by          CHAR(36)     NOT NULL,
    created_at          DATETIME(3)  NOT NULL,
    UNIQUE KEY uk_suite_ver (suite_id, version_no),
    CONSTRAINT fk_sv_suite FOREIGN KEY (suite_id) REFERENCES benchmark_suite(suite_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE suite_case (
    suite_version_id    CHAR(36)     NOT NULL,
    order_index         INT          NOT NULL,
    case_version_id     CHAR(36)     NOT NULL,
    case_id             CHAR(36)     NOT NULL COMMENT '冗余逻辑 ID 加速 RSI 互斥校验',
    PRIMARY KEY (suite_version_id, order_index),
    UNIQUE KEY uk_suite_unique_case (suite_version_id, case_id),
    CONSTRAINT fk_sc_sv FOREIGN KEY (suite_version_id) REFERENCES benchmark_suite_version(suite_version_id),
    CONSTRAINT fk_sc_cv FOREIGN KEY (case_version_id) REFERENCES benchmark_case_version(case_version_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE benchmark_run (
    run_id                CHAR(36)     NOT NULL PRIMARY KEY,
    idempotency_key       VARCHAR(128) NOT NULL UNIQUE,
    request_digest        CHAR(64)     NOT NULL,
    run_purpose           VARCHAR(24)  NOT NULL COMMENT 'REGRESSION|RSI_TRAIN|RSI_VAL|RSI_TEST',
    experiment_id         CHAR(36)     NULL COMMENT 'RSI 所属实验 ID，用于证据强鉴权',
    parent_run_id         CHAR(36)     NULL COMMENT '若为复跑，指向原运行 ID',
    agent_key             VARCHAR(64)  NOT NULL,
    target_kind           VARCHAR(24)  NOT NULL COMMENT 'RELEASE|RSI_CANDIDATE',
    target_id             VARCHAR(64)  NOT NULL COMMENT 'releaseId 或 candidateId',
    suite_version_id      CHAR(36)     NOT NULL,
    corpus_revision_id    VARCHAR(64)  NOT NULL,
    condition_group_key   CHAR(64)     NOT NULL COMMENT '语料+评分规则+执行环境配置摘要，用于趋势分组与可比校验',
    frozen_manifest_json  JSON         NOT NULL,
    status                VARCHAR(24)  NOT NULL COMMENT 'QUEUED|RUNNING|REVIEW_REQUIRED|COMPLETED|FAILED|CANCELLING|CANCELLED',
    total_cases           INT          NOT NULL,
    passed_count          INT          NOT NULL DEFAULT 0,
    failed_count          INT          NOT NULL DEFAULT 0,
    infra_error_count     INT          NOT NULL DEFAULT 0,
    pending_review_count  INT          NOT NULL DEFAULT 0,
    not_run_count         INT          NOT NULL DEFAULT 0,
    created_by            CHAR(36)     NOT NULL,
    created_at            DATETIME(3)  NOT NULL,
    completed_at          DATETIME(3)  NULL,
    INDEX idx_run_scope_time (agent_key, suite_version_id, completed_at),
    INDEX idx_run_exp_purpose (experiment_id, run_purpose)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE case_result (
    result_id           CHAR(36)     NOT NULL PRIMARY KEY,
    run_id              CHAR(36)     NOT NULL,
    case_version_id     CHAR(36)     NOT NULL,
    case_id             CHAR(36)     NOT NULL,
    attempt             INT          NOT NULL DEFAULT 1,
    exec_epoch          INT          NOT NULL,
    verdict             VARCHAR(24)  NOT NULL COMMENT 'PASSED|FAILED|INFRA_ERROR|PENDING_REVIEW|NOT_RUN',
    reason              TEXT         NULL,
    latency_ms          BIGINT       NULL,
    evidence_refs_json  JSON         NOT NULL,
    is_human_reviewed   TINYINT(1)   NOT NULL DEFAULT 0,
    reviewed_by         CHAR(36)     NULL,
    reviewed_at         DATETIME(3)  NULL,
    review_reason       VARCHAR(512) NULL,
    UNIQUE KEY uk_result_dedup (run_id, case_version_id, attempt),
    CONSTRAINT fk_cr_run FOREIGN KEY (run_id) REFERENCES benchmark_run(run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE benchmark_baseline (
    agent_key           VARCHAR(64)  NOT NULL,
    suite_version_id    CHAR(36)     NOT NULL,
    run_id              CHAR(36)     NOT NULL,
    selected_by         CHAR(36)     NOT NULL,
    selected_at         DATETIME(3)  NOT NULL,
    version_lock        BIGINT       NOT NULL DEFAULT 0,
    PRIMARY KEY (agent_key, suite_version_id),
    CONSTRAINT fk_base_run FOREIGN KEY (run_id) REFERENCES benchmark_run(run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

---

## 3. 关键核心算法与机制设计

### 3.1 冻结运行清单与复跑依赖核查
* **冻结清单（`frozen_manifest_json`）**记录：`agentKey`、`targetKind`、`targetId`、`bundleSha256`、`containerImageDigest`、`modelProvider`、`modelId`、`modelParams`、`corpusId`、`corpusRevisionId`、`corpusSnapshotSha256`、`suiteVersionId`、`rubricEngineVersion`、`evaluatorVersion`、`budget`、`runPurpose`、`experimentId`。
* **常规运行防泄露校验**：若 `runPurpose == REGRESSION` 且 `targetKind == RSI_CANDIDATE`，直接返回 `422` 拒绝。
* **复跑（`POST /benchmark-runs/{id}/rerun`）**：复制原 `frozen_manifest_json` 生成新运行并关联 `parent_run_id`；受理前逐项检查依赖制品（Bundle 对象、语料快照、容器镜像摘要）是否仍存在且未撤销，缺失任何一项立即返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE` 并列出 `missingDependencies: [...]`。

### 3.2 QA 与 TASK 自动规则判分引擎（`DEC-04`）
首期禁用 LLM-as-a-Judge 参与正式判分，由 `RuleScoringEngine` 确定性分流：
1. **环境异常优先分流**：隔离容器超时、OOM、非预期退出、模型网关 5xx 或快照挂载失败 → 标记 `INFRA_ERROR`（不进入通过率分母）。
2. **`QA` 用例规则链**：
   * 检查结构化引用数组：是否全部落在冻结 `corpusRevisionId` 内，且命中用例 `expectation_json.requiredCitations` 指定的论文 ID 与章节/表号/页码；若存在编造引用或引用错表号/论文 → 直接 `FAILED`；
   * 针对「证据不足题」：校验回答是否显式声明证据缺口且未附凑数引用；否则 → `FAILED`；
   * 针对「有依据题」：校验必填参考要点断言（结构化关键词/正则/必备数值与实验条件对齐）；全部硬断言命中且用例未开启人工抽检 → `PASSED`；硬引用通过但开放要点覆盖边界存疑 → `PENDING_REVIEW`。
3. **`TASK` 用例规则链**：
   * 校验任务终态为 `SUCCEEDED`、产物文件存在且通过格式/大小/必填章节或字段正则校验；
   * 任一硬性结构或终态不达标 → `FAILED`；结构全过但 `rubric_json.requireHumanQualityCheck == true` → `PENDING_REVIEW`，否则 → `PASSED`。
4. **不可变人工复核与自动转态**：`PUT .../results/{resultId}/review` 在事务中执行 `WHERE result_id = ? AND verdict = 'PENDING_REVIEW'`（影响 0 行返 `409 INVALID_REVIEW_STATE`），写入人工判定与审计，重算 `benchmark_run` 计数；当 `pending_review_count` 归零时自动将运行从 `REVIEW_REQUIRED` 推进至 `COMPLETED`。

### 3.3 证据作用域强鉴权（与 M6 数据防泄漏闭环）
`EvidenceAccessGuard.assertReadable(callerPrincipal, run, evidenceId)` 强制执行：
```java
if (callerPrincipal.isAdminUser()) {
    return; // 管理员按常规 RBAC 查阅报告与复核证据
}
if (callerPrincipal.isRsiOptimizer()) {
    boolean sameExperiment = Objects.equals(callerPrincipal.experimentId(), run.experimentId());
    boolean isTrainOnly = run.runPurpose() == RunPurpose.RSI_TRAIN;
    if (!sameExperiment || !isTrainOnly) {
        throw new ForbiddenException("RSI optimizer may only read RSI_TRAIN evidence of its own experiment");
    }
    return;
}
throw new ForbiddenException("Unauthorized evidence access");
```
Selector 角色不授予证据下载接口权限，仅允许读取聚合指标摘要与五项可比性判定结果。

### 3.4 五项可比性守卫与回归对照算法
`GET /api/v1/admin/benchmark-comparisons?baselineRunId=...&candidateRunId=...` 执行严格匹配：
1. 核对五项一致性：① `suiteVersionId` 相同；② `corpusRevisionId` 相同；③ `rubricEngineVersion` 相同；④ `conditionGroupKey`（模型配置、容器运行条件）相同；⑤ 两次运行的**可判定用例集合**（`verdict IN ('PASSED','FAILED')` 的 `caseVersionId` 集合）完全一致。
2. 同评测集版本下按 `caseVersionId` 精确 join 逐例对比：`FAILED -> PASSED` 记 `IMPROVED`；`PASSED -> FAILED` 记 `REGRESSED`；同为 `PASSED` 或 `FAILED` 记 `UNCHANGED`；任一侧非可判定或跨评测集版本不一致记 `INCOMPARABLE`。
3. 汇总结果：`diffCounts` 始终按全量对照计算（不受表格分页/筛选参数影响）；**仅当五项守卫全部通过时输出 `passRateDelta`，否则 `comparable = false`、`passRateDelta = null` 并返回 `incomparabilityReasons: [...]`**。

### 3.5 双入口前端状态收敛与 ECharts 一致性设计
* `benchmarkScopeStore` 维护 `(entryMode, agentKey, suiteVersionId)`：切 Agent 时若当前 `suiteVersionId` 不在兼容集合内自动收敛为第一个兼容评测集；切评测集时同理。
* **三大 ECharts 组件**：
  1. `TrendLineChart`：绑定 `GET /api/v1/admin/benchmark-metrics/trend`，仅渲染 `COMPLETED` 运行按 `completedAt` 升序排列的数据；按 `conditionGroupKey` 拆分不同 series（不跨条件连线），`passRate == null` 留空点；悬停 tooltip 展示完成时间、发布版本、通过率/覆盖率及分母；点击数据点跳转运行详情；
  2. `OutcomeBarChart`：直接消费 `/report` 的 `outcomeCounts` 5 类统计，点击柱条回写逐例表状态筛选；
  3. `ComparisonDiffChart`：直接消费 `/benchmark-comparisons` 的全量 `diffCounts`，点击柱条回写差异表筛选；
  4. 三个组件统一监听宿主 CSS 变量变更（MutationObserver 观察根节点主题类/字体），重绘后不丢选中状态，卸载时调用 `chart.dispose()`。

---

## 4. 兼容性、容错与验证策略

* **Worker 租约容错**：`benchmark-worker` 领取用例设置执行租约（如 15 分钟），Worker 崩溃后租约超时由调度器递增 `attempt` 重新派发（最大重试 2 次，超过置 `INFRA_ERROR`）；`CANCELLING` 状态超过兜底时限（如 3 分钟）强制收敛为 `CANCELLED`。
* **验证矩阵**：
  * 后端（Testcontainers MySQL + SeaweedFS）：覆盖 `409 CASE_VERSION_LOCKED`、`422 AGENT_SUITE_INCOMPATIBLE`、常规运行拒收 RSI 候选、优化器凭证读 `RSI_VAL`/`RSI_TEST` 返 `403`、五项可比性守卫、复跑依赖缺失 `409 REPLAY_DEPENDENCY_UNAVAILABLE`、人工复核二次提交 `409 INVALID_REVIEW_STATE`、非 `COMPLETED` 设基线拒绝；
  * 前端（Vitest + Playwright）：双入口联动收敛、三类 ECharts 与报告数值一致、分母为 0 展示 `—`、点击筛选、主题与字体切换重绘及卸载销毁检查。
