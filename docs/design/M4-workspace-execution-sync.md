# M4 详细设计：本机工作空间、论文任务、混合模型接入与 Outbox 同步

| 属性 | 内容 |
| --- | --- |
| **对应需求** | [SRS v2.0 - M4](../requirements/SRS_detailed_requirements.md#模块-m4本机工作空间论文任务混合模型接入与统一-outbox-同步)（`FR-M4-01` ~ `FR-M4-07`，`AC-M4-01` ~ `AC-M4-05`） |
| **对应拍板决策** | `DEC-02`（方案 C：平台默认无状态透传网关 + 可选本机 `127.0.0.1` 模型 / 白名单 BYOK）、`DEC-03`（文件双检白名单 `.pdf/.md/.txt/.tex/.bib`，20 MB / 500 MB） |
| **上位架构依据** | [architecture.md](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)、[design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md)、[论文 Agent Skills](../../services/agents/paper-agent/README.md) |
| **上下游边界** | 上游：消费 M1 账户上下文与清理信号、M2 执行许可与停用信号、M3 本地已校验语料快照；下游：向 M6 提供统一按账户隔离的本机 Outbox 队列与每条回答的 `modelMode/modelProvider/modelId` 归因数据 |

---

## 1. 模块架构与代码目录映射

M4 是客户端最核心的本机运行引擎（`clients/local-runtime`），同时包含云端选择性同步投影接口与**方案 C 平台无状态模型透传网关**：

```mermaid
flowchart TB
    subgraph Local["用户设备 (clients/local-runtime)"]
        RPC["Host Local RPC 入口：参数校验 · 零物理路径封装 · 材料披露"]
        FileMgr["WorkspaceFileManager：扩展名+魔数双检 · 20MB/500MB · 防穿越/重解析点"]
        JobCtrl["LocalJobController：单写事务幂等 · 有界队列(5) · epoch · 取消/超时/崩溃恢复"]
        DSHRunner["PaperDshRunner：防注入 4 铁律 · 81 项 Skill 按需加载 · 受控工具白名单"]
        ModelRouter["HybridModelRouter (方案 C)：默认网关 / 本机 127.0.0.1 / 白名单 BYOK"]
        SQLite[("账户独立 SQLite (WAL)：单写入方 · 升级前自动备份")]
        Outbox["UnifiedOutboxWorker：两阶段上传 · 幂等重试 · 冲突提示 · 撤销"]
        RPC --> FileMgr
        RPC --> JobCtrl --> DSHRunner --> ModelRouter
        JobCtrl --> SQLite
        Outbox --> SQLite
    end

    subgraph Cloud["云端 Benchmark 平台"]
        SyncCtrl["WorkspaceSyncController：两阶段暂存上传 · 乐观锁版本 · 撤销事件"]
        GW["ModelGatewayController (方案 C)：鉴权 · 停用秒级熔断 · 按人配额 · 零落盘正文"]
        MySQL[("MySQL 8.4：workspace_sync_item/event · model_quota_usage")]
        S3[("S3 兼容存储：暂存区(24h清理) · 已共享副本")]
        SyncCtrl --> MySQL
        SyncCtrl --> S3
        GW --> MySQL
    end

    ModelRouter -->|"默认：HTTPS 无状态透传"| GW
    ModelRouter -->|"高级：仅限回环"| LocalLLM["本机 Ollama/vLLM (127.0.0.1)"]
    ModelRouter -->|"高级：官方白名单 + 本地加密 Key"| ExtLLM["官方模型 API"]
    Outbox -->|"HTTPS (Session + CSRF)"| SyncCtrl
```

### 1.1 代码目录规划
* **本机运行器（`clients/local-runtime/src/`）**：
  * `storage/sqliteManager.ts`：按 `(accountId, deviceId)` 打开独立 SQLite，单写入队列、WAL 模式、schema 迁移前 `backup()`；
  * `workspace/fileManager.ts`：导入校验（扩展名 + 文件魔数）、配额统计（20 MB / 500 MB）、路径逃逸/符号链接/Windows 重解析点拦截；
  * `dsh/paperDshRunner.ts`：通过 DSH TypeScript SDK（stdio JSON-RPC）拉起受控论文 profile 子进程，落实防注入 4 铁律与 81 项 Skill 按需加载；
  * `jobs/jobController.ts`：状态机、幂等受理、有界队列（初值 5）、`epoch` 控制、事件序号订阅与崩溃恢复；
  * `model/hybridModelRouter.ts`：实现方案 C 三种模型端点路由、非标模型提示与防 SSRF 隔离；
  * `sync/outboxWorker.ts`：统一 Outbox 持久队列，承载工作空间副本同步、撤销及 M6 回答评价同步。
* **云端平台侧（`services/benchmark-platform/`）**：
  * `platform-web/.../workspace/`：`WorkspaceSyncController`、`ModelGatewayController`；
  * `platform-core/.../workspace/`：`WorkspaceSyncService`、`ModelGatewayService`、`ModelQuotaService`；
  * `platform-infrastructure/.../storage/`：S3 两阶段暂存上传、摘要校验与 24h 孤儿暂存清理任务。

---

## 2. 核心数据结构与存储设计

### 2.1 本机 SQLite Schema（按 `accountId` 物理分库：`data/{accountId}/workspace.db`）

```sql
CREATE TABLE local_workspace_meta (
    workspace_id         TEXT PRIMARY KEY,
    account_id           TEXT NOT NULL,
    device_id            TEXT NOT NULL,
    schema_version       INTEGER NOT NULL,
    imported_total_bytes INTEGER NOT NULL DEFAULT 0,
    model_mode           TEXT NOT NULL DEFAULT 'PLATFORM_GATEWAY', -- PLATFORM_GATEWAY|LOCAL_ENDPOINT|BYOK
    model_provider       TEXT NULL,
    model_id             TEXT NULL,
    updated_at           TEXT NOT NULL
);

CREATE TABLE local_conversation (
    conversation_id    TEXT PRIMARY KEY,
    agent_key          TEXT NOT NULL,
    release_id         TEXT NOT NULL,
    corpus_id          TEXT NOT NULL,
    corpus_revision_id TEXT NOT NULL,
    dsh_session_id     TEXT NOT NULL,
    dsh_workdir_key    TEXT NOT NULL, -- 内部目录键，绝不对外暴露绝对路径
    created_at         TEXT NOT NULL
);

CREATE TABLE local_message_meta (
    message_id         TEXT PRIMARY KEY,
    conversation_id    TEXT NOT NULL,
    role               TEXT NOT NULL, -- USER|ASSISTANT
    release_id         TEXT NOT NULL,
    corpus_revision_id TEXT NOT NULL,
    model_mode         TEXT NOT NULL,
    model_provider     TEXT NOT NULL,
    model_id           TEXT NOT NULL,
    citations_json     TEXT NOT NULL DEFAULT '[]',
    created_at         TEXT NOT NULL
);

CREATE TABLE local_file (
    file_id      TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    ext          TEXT NOT NULL, -- .pdf|.md|.txt|.tex|.bib
    mime_type    TEXT NOT NULL,
    size_bytes   INTEGER NOT NULL,
    sha256       TEXT NOT NULL,
    rel_path     TEXT NOT NULL, -- 仅内部使用
    created_at   TEXT NOT NULL
);

CREATE TABLE local_job (
    job_id              TEXT PRIMARY KEY,
    workspace_id        TEXT NOT NULL,
    conversation_id     TEXT NULL,
    operation           TEXT NOT NULL, -- MESSAGE_SUBMIT|TASK_SUBMIT
    task_type           TEXT NOT NULL, -- QA|READING_CARD|LITERATURE_COMPARISON|PAPER_DRAFT
    idempotency_key     TEXT NOT NULL,
    request_digest      TEXT NOT NULL,
    epoch               INTEGER NOT NULL DEFAULT 0,
    status              TEXT NOT NULL, -- QUEUED|RUNNING|CANCELLING|SUCCEEDED|FAILED|TIMED_OUT|CANCELLED|INTERRUPTED
    error_code          TEXT NULL,
    output_artifact_ids TEXT NOT NULL DEFAULT '[]',
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL,
    UNIQUE(workspace_id, operation, idempotency_key)
);

CREATE TABLE local_job_event (
    job_id     TEXT NOT NULL,
    event_seq  INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    payload    TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (job_id, event_seq)
);

CREATE TABLE local_outbox (
    client_op_id     TEXT PRIMARY KEY,
    account_id       TEXT NOT NULL,
    op_type          TEXT NOT NULL, -- SYNC_ITEM|REVOKE_ITEM|FEEDBACK
    resource_id      TEXT NOT NULL,
    expected_version INTEGER NULL,
    payload_json     TEXT NOT NULL,
    payload_digest   TEXT NOT NULL,
    status           TEXT NOT NULL, -- PENDING|SYNCING|SYNCED|CONFLICT|REJECTED|REVOKED
    retry_count      INTEGER NOT NULL DEFAULT 0,
    last_error_code  TEXT NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);
```

### 2.2 云端 MySQL 8.4 DDL 草案（`db/schema/004_sync_and_gateway.sql`）

```sql
CREATE TABLE workspace_sync_item (
    item_id          CHAR(36)     NOT NULL PRIMARY KEY,
    workspace_id     CHAR(36)     NOT NULL,
    item_type        VARCHAR(32)  NOT NULL COMMENT 'CONVERSATION_SUMMARY|ARTIFACT_COPY',
    resource_version BIGINT       NOT NULL DEFAULT 1,
    object_key       VARCHAR(255) NULL,
    size_bytes       BIGINT       NULL,
    sha256           CHAR(64)     NULL,
    consent_scope    JSON         NOT NULL,
    status           VARCHAR(16)  NOT NULL COMMENT 'ACTIVE|REVOKED',
    updated_by_dev   CHAR(36)     NOT NULL,
    updated_at       DATETIME(3)  NOT NULL,
    INDEX idx_sync_ws_status (workspace_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE workspace_sync_event (
    event_seq        BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
    workspace_id     CHAR(36)     NOT NULL,
    device_id        CHAR(36)     NOT NULL,
    client_op_id     CHAR(36)     NOT NULL,
    payload_digest   CHAR(64)     NOT NULL,
    item_id          CHAR(36)     NOT NULL,
    event_type       VARCHAR(24)  NOT NULL COMMENT 'UPSERT|REVOKE',
    resource_version BIGINT       NOT NULL,
    created_at       DATETIME(3)  NOT NULL,
    UNIQUE KEY uk_sync_dedup (workspace_id, device_id, client_op_id),
    INDEX idx_sync_ws_seq (workspace_id, event_seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE model_quota_usage (
    user_id          CHAR(36)     NOT NULL,
    period_key       VARCHAR(16)  NOT NULL COMMENT '如 2026-12-09 (按日) 或 2026-12 (按月)',
    model_id         VARCHAR(128) NOT NULL,
    request_count    INT          NOT NULL DEFAULT 0,
    input_tokens     BIGINT       NOT NULL DEFAULT 0,
    output_tokens    BIGINT       NOT NULL DEFAULT 0,
    updated_at       DATETIME(3)  NOT NULL,
    PRIMARY KEY (user_id, period_key, model_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='仅存用量元数据，严禁存储 Prompt 或响应正文';
```

---

## 3. 核心机制详细设计

### 3.1 文件导入双重校验与分层安全边界（`DEC-03`）
1. **扩展名 + 魔数双检**：导入时先校后缀在 `{.pdf, .md, .txt, .tex, .bib}`，再读文件头魔数（`.pdf` 必须 `%PDF-`；文本类校验合法 UTF-8 且不含 ELF/PE/Mach-O/ZIP 可执行魔数），防伪装后缀（违规返 `415 UNSUPPORTED_FILE_TYPE`）。
2. **双层容量控制**：单文件 `> 20 MB` 或 `imported_total_bytes + file.size > 500 MB` 立即拒绝（返 `413 FILE_TOO_LARGE`）。
3. **路径安全与 Windows 沙箱降级兜底**：
   * 跨 OS 用户边界：建账户专属目录并设 OS 权限，权限设置失败时 **fail-closed** 拒绝启动；
   * 同 OS 用户多应用账户边界（兜底 Windows ACL 沙箱 `partial` 限制）：使用 `fs.lstat` 递归拦截任何符号链接与 Windows 重解析点（Junction/Symlink），`path.resolve` 后强制断言前缀严格位于授权工作目录内；向 DSH 暴露的工具仅接受内部 `fileId`，**完全不提供任意路径读写、通用 Shell 或任意联网工具**。

### 3.2 DSH 防指令劫持 4 铁律与 81 项 Skill 按需加载（对齐 `57ab8422e2`）
本机 `PaperDshRunner` 启动隔离 DSH 子进程时强制注入以下启动参数与环境：
1. 显式加载已验签发布包内的 `cordis.patch.yml`：文件系统 Skill provider 固定 `includeDefaultRoots: false`、`watch: false`，`customSkillDirs` 仅指向已验签发布包内的 `plugins/paper-instructions/skills` 目录（启动时仅注册 81 项 Skill 的名称和描述，正文按需加载；即便用户工作目录出现同名 Skill，仍强制使用 Bundle 版本）；
2. 设置独立隔离的 `DSH_HOME` 与 `DSH_AGENTS_HOME`，以只读方式提供服务级 `AGENTS.md` 至 `$DSH_HOME/AGENTS.md`，并将 `instructionFileCandidates` 与 `localInstructionFileCandidates` 均置为空数组 `[]`；
3. 用户输入与附件内容仅走 SDK 普通 prompt 入口，严禁拼接入 `systemPrompt`；
4. 禁用 `session-log-deepseek`、内置消息反馈上传与运行时插件安装；扩展研究 Skill 涉及的远程实验、LaTeX 编译、Overleaf 同步等工具默认关闭，仅在单独授权配置并完成安全联调后按白名单开启。

### 3.3 四类任务产物校验与临时目录原子提交
* 每个运行中任务分配独立临时目录 `tmp-out/{jobId}/`；
* 完成时 `ArtifactValidator` 执行 4 项检查：① 文件路径严格在 `tmp-out/{jobId}/` 内且无链接；② 扩展名符合任务类型（阅读卡 `.md`、文献对照 `.md`/`.csv`、章节草稿 `.md`/`.tex`）；③ 必填结构锚点存在（如元信息中的 `corpusId@revisionId`、`releaseId` 与引用区/缺口区）；④ 非空且计算 `sha256`；
* 校验全部通过后，原子移动至正式产物目录并在同一 SQLite 事务写入 `SUCCEEDED`；若失败、取消、超时或校验不通过，**立即递归删除 `tmp-out/{jobId}/`**，确保零脏产物。

### 3.4 方案 C：平台无状态模型透传网关与混合路由设计（`DEC-02`）

| 模式 | 路由目标 | 鉴权与密钥位置 | 隐私与日志规则 | 归因与限流 |
| --- | --- | --- | --- | --- |
| `PLATFORM_GATEWAY`（默认） | `POST /api/v1/model-gateway/chat/completions` | 复用云端登录会话 Cookie / 短期网关令牌 | **严格内存流式透传，严禁在日志/DB/S3 写任何 Prompt 或响应正文**；只记 Token 计数至 `model_quota_usage` | 与考场同模型；校验 Agent 未停用（秒级熔断 `403 AGENT_DISABLED`）；超个人配额返 `429 MODEL_QUOTA_EXCEEDED` |
| `LOCAL_ENDPOINT`（高级） | 仅允许 `http://127.0.0.1:*` 或 `http://localhost:*` | 无需外部 Key | 算力与数据 100% 不出本机 | 界面温和提示非基准模型；回答与反馈记录 `LOCAL_ENDPOINT + modelId` |
| `BYOK`（高级） | 仅允许客户端/平台白名单内的官方模型服务商 URL（非白名单返 `422`） | 按应用账户加密存于本地系统凭据库，**永不上传云端** | 仅本机模型通道可读 Key；工具层物理隔离无法发起外部 HTTP（防 SSRF） | 界面提示非基准模型（若型号非标准）；回答与反馈记录 `BYOK + provider + modelId` |

### 3.5 任务状态机、崩溃恢复与统一 Outbox 冲突处理
* **单写幂等受理**：`BEGIN IMMEDIATE` 事务中先查 `(workspaceId, operation, idempotencyKey)`：命中且 `requestDigest` 一致返回原记录；`requestDigest` 不同返回 `409 IDEMPOTENCY_CONFLICT`；否则校验队列深度（`< 5`）写入 `QUEUED` 与 `event_seq = 1`。
* **宿主崩溃恢复**：启动时扫描 `local_job WHERE status IN ('QUEUED', 'RUNNING', 'CANCELLING')`，全部原子更新为 `INTERRUPTED` 并追加中断事件，绝不自动重放；历史会话通过原 `DSH_HOME` + `dsh_session_id` 无损恢复。
* **Outbox 两阶段同步与冲突解决**：
  1. 文件对象先调 `POST .../sync/uploads` 获取短期上传授权，上传后云端校验 `sha256` 与大小；
  2. 再调 `POST .../sync/operations` 携带 `deviceId`、`clientOpId`、`expectedVersion`：云端查 `uk_sync_dedup`，同键同摘要直接返回原确认，同键异摘要返 `409 IDEMPOTENCY_CONFLICT`，`expectedVersion != currentVersion` 返 `409 SYNC_CONFLICT`；
  3. 遇到 `SYNC_CONFLICT` 时 Outbox 条目置 `CONFLICT`，前端弹出当前云端版本信息供用户显式二选一：「以本地最新内容覆盖（刷新 `expectedVersion` 后以新 `clientOpId` 重提）」或「放弃本地同步并保留云端」。

---

## 4. 兼容性、安全与验证策略

* **SQLite 升级与迁移**：每次 schema 版本号变更前，强制调用 `db.backup(backupPath)` 生成 WAL 一致快照；迁移脚本在事务内执行，失败自动提示并恢复备份文件，验证旧任务、待同步 Outbox 与同设备会话全部可读。
* **验证矩阵**：
  * 后端（Testcontainers MySQL + SeaweedFS）：验证两阶段同步、孤儿暂存 24h 清理、异内容 `409`、并发冲突 `SYNC_CONFLICT`、撤销后下载授权立即失效、模型网关零正文日志审计、停用秒级熔断与 `429 MODEL_QUOTA_EXCEEDED`；
  * 客户端（Vitest + Playwright + Windows/Linux 实机）：验证文件魔数双检、恶意 `AGENTS.md` 与同名 Skill 屏蔽、Windows 重解析点拦截、队列满/取消/超时/强杀崩溃恢复、两账户切换零串发 Outbox、三种模型模式切换与 SQLite 升级恢复。
