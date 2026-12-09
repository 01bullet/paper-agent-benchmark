# M3 详细设计：多论文知识库管理与可核查检索

| 属性 | 内容 |
| --- | --- |
| **对应需求** | [SRS v2.0 - M3](../requirements/SRS_detailed_requirements.md#模块-m3多论文知识库管理与可核查检索)（`FR-M3-01` ~ `FR-M3-05`，`AC-M3-01` ~ `AC-M3-03`） |
| **上位架构依据** | [architecture.md](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)、[design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md#语料修订与检索)、[wiki/README.md](../../wiki/README.md) |
| **上下游边界** | 上游：依赖 M1 认证与 `ADMIN` 角色；仅「Agent-知识库绑定」子功能依赖 M2（语料登记、导入与快照核心可与 M2 并行开发）；下游：向 M4（本机只读检索快照）、M5（用例溯源与评测集冻结修订）提供版本化语料与来源定位 |

---

## 1. 模块架构与代码目录映射

M3 采取**「云端统一导入生成不可变只读快照 + 客户端下载校验后本机只读检索」**架构，确保历史会话、评测用例和云端考场引用的语料坐标完全一致：

```mermaid
flowchart LR
    subgraph Cloud["云端 Benchmark 平台"]
        Ctrl["CorpusAdminController / PaperCatalogController"]
        Svc["CorpusManagementService：登记 · 导入编排 · 原子切换 · Agent 绑定"]
        Adapter["CorpusImportAdapter SPI：首期实现: OkfGitImportAdapter"]
        MySQL[("MySQL 8.4：corpus_source / revision / paper_source / binding")]
        S3[("S3 兼容存储：冻结快照包 (tar.gz) + sha256")]
        Ctrl --> Svc
        Svc --> Adapter
        Svc --> MySQL
        Adapter --> S3
    end

    GitRepo["受控只读语料源：TransferAttack Wiki (OKF 0.2)"] -->|"按许可白名单 + 固定 Git SHA"| Adapter

    subgraph Client["用户设备 (local-runtime)"]
        SnapMgr["LocalSnapshotManager：下载 · sha256 校验 · 只读解压 · 缓存清理"]
        Retriever["LocalPaperRetriever：ID/标题/主题/章名索引 -> digest.md -> 章节/图表取证"]
        SnapMgr --> Retriever
    end

    S3 -->|"短期预签名下载授权"| SnapMgr
    Ctrl -->|"GET /api/v1/papers (云端目录浏览)"| Client
```

### 1.1 代码目录规划
* **平台侧（`services/benchmark-platform/`）**：
  * `platform-web/.../corpus/`：`AdminCorpusController`、`PaperCatalogController`、`CorpusSnapshotController`；
  * `platform-core/.../corpus/`：`CorpusManagementService`、`CorpusBindingService`、`CorpusImportAdapter`（SPI 接口）、`PaperCitationCoordinate`；
  * `platform-infrastructure/.../corpus/`：`OkfGitImportAdapter`（解析 `wiki/index.md`、`schema/catalog.yaml`、`digest.md` 及章节/图表定位）、`DeterministicArchiveBuilder`（生成确定性只读快照压缩包与 `sha256`）。
* **客户端侧（`clients/local-runtime/src/corpus/`）**：
  * `snapshotManager.ts`：授权下载、大小与 `sha256` 校验、原子解压至只读目录、引用计数与缓存清理；
  * `localRetriever.ts`：面向本机 DSH 工具层暴露只读检索函数（查论文目录、读 `digest.md`、按章节/图表坐标读原文片段）。
* **开发本机语料脚本（已就绪）**：[wiki/sources.json](../../wiki/sources.json) 与 [wiki/bootstrap.mjs](../../wiki/bootstrap.mjs)。

---

## 2. 核心数据结构与存储设计

### 2.1 云端 MySQL 8.4 DDL 草案（`db/schema/003_corpus.sql`）

```sql
CREATE TABLE corpus_source (
    corpus_id          VARCHAR(64)  NOT NULL PRIMARY KEY COMMENT '如 transferattack-wiki',
    display_name       VARCHAR(128) NOT NULL,
    adapter_type       VARCHAR(32)  NOT NULL COMMENT 'okf-git',
    source_ref         VARCHAR(512) NOT NULL COMMENT '受白名单许可的仓库引用',
    content_root       VARCHAR(128) NOT NULL DEFAULT 'wiki',
    active_revision_id VARCHAR(64)  NULL,
    version_lock       BIGINT       NOT NULL DEFAULT 0 COMMENT '乐观锁防并发切换',
    created_at         DATETIME(3)  NOT NULL,
    updated_at         DATETIME(3)  NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE corpus_revision (
    revision_id         VARCHAR(64)  NOT NULL PRIMARY KEY,
    corpus_id           VARCHAR(64)  NOT NULL,
    git_sha             CHAR(40)     NOT NULL,
    import_status       VARCHAR(24)  NOT NULL COMMENT 'QUEUED|IMPORTING|VALIDATED|FAILED',
    snapshot_object_key VARCHAR(255) NULL COMMENT 'S3 冻结快照对象键',
    snapshot_size_bytes BIGINT       NULL,
    snapshot_sha256     CHAR(64)     NULL,
    paper_count         INT          NOT NULL DEFAULT 0,
    error_message       TEXT         NULL,
    created_by          CHAR(36)     NOT NULL,
    created_at          DATETIME(3)  NOT NULL,
    validated_at        DATETIME(3)  NULL,
    UNIQUE KEY uk_corpus_git_sha (corpus_id, git_sha),
    CONSTRAINT fk_rev_corpus FOREIGN KEY (corpus_id) REFERENCES corpus_source(corpus_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE paper_source (
    source_id          VARCHAR(128) NOT NULL COMMENT '论文或文档稳定标识',
    corpus_id          VARCHAR(64)  NOT NULL,
    revision_id        VARCHAR(64)  NOT NULL,
    title              VARCHAR(512) NOT NULL,
    topics_json        JSON         NOT NULL,
    rel_path           VARCHAR(512) NOT NULL COMMENT '相对 OKF 根路径',
    digest_path        VARCHAR(512) NULL,
    sections_json      JSON         NOT NULL COMMENT '章节、可用页码与图表坐标索引',
    content_sha256     CHAR(64)     NOT NULL,
    allow_storage      TINYINT(1)   NOT NULL DEFAULT 1,
    allow_display      TINYINT(1)   NOT NULL DEFAULT 1,
    allow_model_send   TINYINT(1)   NOT NULL DEFAULT 1,
    PRIMARY KEY (revision_id, source_id),
    INDEX idx_paper_corpus_rev (corpus_id, revision_id),
    CONSTRAINT fk_paper_rev FOREIGN KEY (revision_id) REFERENCES corpus_revision(revision_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE agent_corpus_binding (
    agent_key          VARCHAR(64)  NOT NULL,
    corpus_id          VARCHAR(64)  NOT NULL,
    is_default         TINYINT(1)   NOT NULL DEFAULT 0,
    enabled            TINYINT(1)   NOT NULL DEFAULT 1,
    updated_by         CHAR(36)     NOT NULL,
    updated_at         DATETIME(3)  NOT NULL,
    PRIMARY KEY (agent_key, corpus_id),
    CONSTRAINT fk_bind_agent FOREIGN KEY (agent_key) REFERENCES agent_registration(agent_key),
    CONSTRAINT fk_bind_corpus FOREIGN KEY (corpus_id) REFERENCES corpus_source(corpus_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### 2.2 S3 对象路径规范
* 冻结语料快照：`corpora/{corpusId}/revisions/{revisionId}/snapshot-{snapshotSha256}.tar.gz`；
* 客户端下载采用短期预签名 URL（TTL 10 分钟），下载前云端校验当前用户的 Agent 授权与语料绑定关系。

---

## 3. 接口契约详细设计

| 接口 | 方法 | 权限 | 请求 / 响应要点 | 关键错误码 |
| --- | --- | --- | --- | --- |
| `/api/v1/admin/corpora` | `GET` / `POST` | `ADMIN` (+CSRF) | 登记新知识库，校验 `source_ref` 在部署配置白名单内 | `403`, `422` |
| `/api/v1/admin/corpora/{id}/revisions` | `POST` | `ADMIN` + CSRF | `{ gitSha }` → `202` 返回 `{ revisionId, importStatus: "QUEUED" }` | `409`, `422` |
| `/api/v1/admin/corpora/{id}/active-revision` | `PUT` | `ADMIN` + CSRF | `{ revisionId, expectedVersionLock }` → 校验 `importStatus == VALIDATED` 后事务切换 | `409 REVISION_NOT_VALIDATED`, `409 CONCURRENT_MODIFICATION` |
| `/api/v1/admin/agents/{agentKey}/corpora` | `GET` / `PUT` | `ADMIN` (+CSRF) | 配置 `{ corpusIds: [...], defaultCorpusId? }`，校验默认库在绑定集合内 | `422` |
| `/api/v1/agents/{agentKey}/corpora` | `GET` | 登录用户 | 返回已启用绑定库列表、默认库及各自当前生效修订 | `401` |
| `/api/v1/corpora/{id}/revisions/{revisionId}/snapshot` | `GET` | 登录用户 | 校验用户与 `agentKey` 对该库的授权，返回 `{ downloadUrl, expiresAt, sizeBytes, sha256 }` | `403`, `404` |
| `/api/v1/papers` | `GET` | 登录用户 | Query: `agentKey`, `corpusId`, `revisionId`, `q?`, `cursor?`, `limit?` → 返回 `{ items: [...], nextCursor }` | `422 CORPUS_SOURCE_MISMATCH` |

---

## 4. 核心流程与检索/引用设计

### 4.1 OKF/Git 安全导入与原子切换流程

```mermaid
flowchart TD
    A["管理员提交 POST /revisions (gitSha)"] --> B["写入 corpus_revision (QUEUED)"]
    B --> C["异步导入器领取 -> IMPORTING，建隔离暂存目录"]
    C --> D["浅克隆/检出固定 gitSha（仅限配置白名单源，禁用 git hooks）"]
    D --> E["校验 OKF 入口文件 (wiki/index.md, schema/catalog.yaml)"]
    E --> F["遍历解析论文、digest.md、章节与图表；拒绝符号链接与 .. 路径逃逸"]
    F --> G["提取 licenseScope，打包确定性只读 tar.gz 并计算 sha256"]
    G --> H["上传 S3 -> 单事务批量写入 paper_source 并置 VALIDATED"]
    F -- "任一步失败" --> ERR["置 FAILED 并清理暂存区；现行生效修订零受影响"]
    H --> I["管理员调用 PUT /active-revision -> 校验 VALIDATED + 乐观锁 -> 原子切换"]
```

### 4.2 本机快照校验与检索策略
1. **下载与校验**：本机 `LocalSnapshotManager` 下载快照至临时文件 → 校验字节数与 `sha256` 完全一致 → 解压至只读目录 `snapshots/{corpusId}/{revisionId}/` → 原子重命名生效；启动任务前再次校验目录标记文件与关键索引摘要，发现缺失或损坏立即阻断并返回明确重下引导。
2. **两级轻量取证检索（首期基线）**：
   * 第一级：读取快照内预生成的 `catalog-index.json`（由云端导入器生成并随快照打包），按论文 ID、标题、主题标签与章节名快速定位 Top-K 候选论文；
   * 第二级：调用本机受控只读工具读取候选论文的 `digest.md` 速览，再按需精准定位到具体章节 Markdown、页码或图表文件取证，控制上下文 Token 开销。
3. **结构化引用对象（Grounded Citation Schema）**：
   ```json
   {
     "corpusId": "transferattack-wiki",
     "revisionId": "rev_706a2d47",
     "gitSha": "706a2d470bbd97b020012b603d1b82994de0d2ca",
     "sourceId": "paper-2023-xxx",
     "relPath": "papers/xxx/section-4.md",
     "locator": { "section": "4.2", "table": "Table 2", "page": 6 },
     "supportType": "DIRECT_EVIDENCE"
   }
   ```
   * `supportType` 明确区分 `DIRECT_EVIDENCE`（原文结论）、`INFERENCE`（合理推断）与 `EVIDENCE_GAP`（证据缺口），供前端高亮渲染与 M5 规则判分校验。

### 4.3 绑定停用与跨库守卫
* **会话创建**：若 Agent 绑定库数 = 0，直接拒绝创建；否则冻结 `(corpusId, activeRevisionId)` 至 `local_conversation`；
* **提交校验**：本机 Host 与云端接口均核对传入的 `sourceIds` 是否归属于当前冻结 `(corpusId, revisionId)` 且绑定处于 `enabled=1`；越界一律返回 `422 CORPUS_SOURCE_MISMATCH`。

---

## 5. 兼容性、安全与验证策略

* **导入安全**：`OkfGitImportAdapter` 检出时禁用 `core.hooksPath` 和符号链接跟随，校验所有文件相对路径严格落在 `content_root` 内；按 `allow_model_send` 标记阻断禁止外送模型的受限论文进入模型输入。
* **格式兼容**：`CorpusImportAdapter` 抽象隔离外部语料格式，新增非 OKF 语料仅需注册新 `adapterType` 实现，不影响既有 `paper_source` 与快照契约。
* **验证矩阵**：
  * 后端集成测试（Testcontainers MySQL + SeaweedFS）：真实检出 TransferAttack Wiki 两个提交验证完整导入、损坏提交失败回滚、激活未校验修订返 `409`、跨库来源返 `422`；
  * 客户端单测（Vitest）：篡改本地快照 1 字节阻断执行、未引用快照清理与已引用快照清理二次确认。
