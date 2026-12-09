# M7 详细设计：非功能架构、安全防线、可观测性与部署运维

| 属性 | 内容 |
| --- | --- |
| **对应需求** | [SRS v2.0 - M7](../requirements/SRS_detailed_requirements.md#7-非功能性需求安全合规与整体验收m7)（7.1 ~ 7.4，压测 SLA、全局契约、安全治理与 6 大整体验收） |
| **上位工程规范** | [engineering.md](../../.agents/skills/software-standards/references/engineering.md)、[api-and-data-compatibility.md](../../.agents/skills/software-standards/references/api-and-data-compatibility.md)、[build-and-dependencies.md](../../.agents/skills/software-standards/references/build-and-dependencies.md)、[security-and-privacy.md](../../.agents/skills/software-standards/references/security-and-privacy.md)、[vendor/README.md](../../vendor/README.md) |
| **适用范围** | 横切约束 M1–M6 的云端部署拓扑、安全威胁防线、全局接口与并发约定、可观测性指标、压测方案、数据迁移备份及开源合规 |

---

## 1. 部署拓扑与网络隔离设计

云端采用双网络平面隔离：**对外 HTTPS 入口平面**（仅暴露 Benchmark 平台 API 与模型透传网关）与**云端内部服务平面**（承载 Nacos、论文 Agent 内部接口、评测容器与存储，客户端完全不可达）。

```mermaid
flowchart TB
    Client["用户设备 (Windows 桌面 / Linux dsh web)：本机回环 127.0.0.1"] -->|"仅出站 HTTPS (443)"| Ingress["反向代理 / TLS 终止网关"]

    subgraph InternalNet["云端内部服务网络 (deploy/compose，严禁客户端直连)"]
        Platform["benchmark-platform (:8080)：对外业务 API + 模型透传网关"]
        PaperAgent["paper-agent (:8081)：/internal/v1/**"]
        BenchWorker["benchmark-worker：离线评测调度与判分"]
        RsiWorker["workers/rsi：ARSI WikiSkill 进化进程"]
        EvalSandbox["受限 Linux 评测容器：隔离 DSH (无公网/只读语料)"]
        Nacos["Nacos 3.1.x (:8848/:9848)"]
        MySQL[("MySQL 8.4 (:3306)")]
        Redis[("Redis (:6379)")]
        S3[("SeaweedFS / S3 (:8333)")]

        Ingress --> Platform
        Platform --> MySQL
        Platform --> Redis
        Platform --> S3
        Platform -. 发现 .-> Nacos
        PaperAgent -. 注册 .-> Nacos
        Platform -->|"Platform 服务身份"| PaperAgent
        BenchWorker <--> Platform
        BenchWorker -->|"Worker 服务身份"| PaperAgent
        PaperAgent --> EvalSandbox
        RsiWorker <-->|"仅 RSI_TRAIN 证据凭证"| Platform
    end
```

### 1.1 本地开发与 Compose 端口基线
| 组件 | 端口 | 暴露范围 | 启动顺序约定 |
| --- | --- | --- | --- |
| Linux DSH Web | `127.0.0.1:3080` | 本机回环 | 独立用户设备启动 |
| `benchmark-platform` | `8080` | 本地联调回环 / 生产经 HTTPS 网关 | 第 2 步启动（允许 Nacos 与 Agent 尚未就绪） |
| `paper-agent` | `8081` | 仅云端内部网络 | 第 3 步独立启动并注册 Nacos |
| `Nacos` | `8848` / `9848`（控制台 `127.0.0.1:8849`） | 仅云端内部网络 | 第 1 步随基础设施启动（支持延迟就绪） |
| `MySQL 8.4` / `Redis` / `SeaweedFS` | `3306` / `6379` / `8333` | 仅云端内部网络 | 第 1 步启动 |

---

## 2. 全局接口规范与并发控制设计

### 2.1 统一 API 协议基线（遵守 `api-and-data-compatibility.md`）
* **标识与时间**：所有实体 ID 为字符串 UUID；所有时间戳采用 UTC ISO 8601（精确到毫秒，如 `2026-12-09T03:00:00.000Z`）。
* **游标分页**：所有列表接口统一返回 `{ "items": [...], "nextCursor": "..." | null }`，禁止依赖易漂移的 `OFFSET` 深分页。
* **错误体规范**：云端统一返回 `Content-Type: application/problem+json`：
  ```json
  {
    "type": "urn:paper-agent:error:CASE_VERSION_LOCKED",
    "title": "Case version is locked",
    "status": 409,
    "code": "CASE_VERSION_LOCKED",
    "detail": "Approved case version cannot be edited directly.",
    "requestId": "req_0194..."
  }
  ```
* **向前兼容规则**：同主版本内只允许新增可选字段，禁止重命名字段、改变字段类型或收紧已有可选参数；破坏性变化必须升主版本路径（`/api/v2` 或 `/internal/v2`）。

### 2.2 并发写保护与幂等框架
* **乐观锁（Optimistic Locking）**：管理端所有关键状态切换（`agent_registration.version_lock`、`corpus_source.version_lock`、`benchmark_case_version.version_lock`、`benchmark_baseline.version_lock`）均在 SQL `UPDATE ... WHERE id = ? AND version_lock = ?` 中原子递增，影响 0 行统一抛出 `409 CONCURRENT_MODIFICATION`。
* **通用幂等中间件**：覆盖 M4 本机任务、M4/M6 Outbox 同步、M5 云端评测提交与复跑——持久化 `(scope, idempotencyKey, requestDigest, responseSnapshot)`，同键同摘要原样返回，同键异摘要统一返回 `409 IDEMPOTENCY_CONFLICT`。

---

## 3. 安全威胁模型与纵深防御矩阵

对照 [security-and-privacy.md](../../.agents/skills/software-standards/references/security-and-privacy.md) 梳理核心威胁与强制防线：

| 威胁类别 | 典型攻击面 | 强制防御措施 | 对应模块 |
| --- | --- | --- | --- |
| **权限提升与越权窥探** | 普通用户调管理接口；管理员查他人私有文件；优化器读验证/测试集 | Spring Security 路由角色守卫（`403`）；资源归属统一返 `404` 防存在性泄露；`EvidenceAccessGuard` 按 `runPurpose + experimentId` 锁死优化器仅读 `RSI_TRAIN`（`403`） | M1, M5, M6 |
| **工作目录 Prompt 注入与恶意附件** | 论文 PDF/文件夹夹带恶意 `AGENTS.md`、同名 Skill 或伪装 `.exe` | 扩展名 + 文件魔数双检；DSH `includeDefaultRoots: false`、`instructionFileCandidates: []`、只读 `$DSH_HOME/AGENTS.md`、同名 Skill 强制走 Bundle、禁用 Shell 与任意联网 | M4, M5 |
| **Windows ACL `partial` 沙箱逃逸** | 同 Windows OS 账户下切换应用账户、符号链接/重解析点越权读文件 | 跨 OS 用户用 OS ACL（fail-closed）；同 OS 用户靠禁 Shell + Host 归属校验 + 内部 `fileId` 白名单工具 + 拦截 `..`/符号链接/重解析点 + 登出强清子进程与 SQLite 句柄 | M1, M4 |
| **数据主权与隐私泄露** | 模型网关留存正文、日志打凭据/私有文本、廉价中转站偷数据、BYOK SSRF | 方案 C 默认网关严格内存零落盘正文；全局日志脱敏拦截器；BYOK 仅限官方白名单且 Key 仅存于本机凭据库、工具层禁直连外部 URL；上传共享/反馈前强制预览确认 | M4, M6, M7 |
| **供应链篡改与离线绕过停用** | 篡改 AgentBundle、断网回拨系统时钟绕过 24h Lease | Ed25519 签名 + 双公钥轮换 + `sha256` 校验；停用联动网关秒级熔断；离线单调时钟锚点拦截 > 5 分钟回拨 | M2, M4 |
| **云端内网横向越权** | 客户端触达 Nacos、非 Worker 身份调内部评测接口 | Nacos 与 `/internal/v1/**` 严格隔离内网；内部接口区分 `PLATFORM` 与 `BENCHMARK_WORKER` 最小权限服务凭证 | M2, M5 |

---

## 4. 可观测性、日志脱敏与审计设计

### 4.1 全链路关联与日志脱敏铁律
* **全链路关联字段**：每次调用统一在 MDC/结构化 JSON 日志中注入 `requestId`、`userId`、`deviceId`、`jobId`/`runId`、`agentKey`、`releaseId`。
* **敏感字段零输出过滤器**：服务端与客户端统一配置日志脱敏规则，硬性屏蔽 `password`、`Authorization`、`Cookie`、`X-CSRF-TOKEN`、`apiKey`、`promptText`、`responseText`、`fileContent` 字段；代码评审与集成测试均须断言日志输出不含测试凭据与合成私有正文。

### 4.2 Micrometer / Actuator 核心业务指标清单
| 指标名 | 类型 | 关键标签 | 监控目标 |
| --- | --- | --- | --- |
| `paper.client.startup.latency` | Timer（本机上报元数据） | `platform`, `carrier` | 观测 Windows/Linux 客户端冷启动耗时 |
| `paper.local.job.outcomes` | Counter | `taskType`, `status`, `errorCode` | 观测队列满、超时、中断与失败分布 |
| `paper.model.gateway.overhead` | Timer | `modelId`, `status` | 保障网关附加转发 P95 ≤ 100 ms |
| `paper.model.gateway.quota.rejected` | Counter | `periodKey` | 观测配额耗尽（`429 MODEL_QUOTA_EXCEEDED`）频次 |
| `paper.sync.operations` | Counter | `opType`, `result` (`SYNCED`/`CONFLICT`/`RETRY`) | 监控同步重试与冲突率 |
| `paper.benchmark.run.coverage` | Gauge / Summary | `agentKey`, `suiteVersionId`, `runPurpose` | 监控评测有效覆盖率与 `INFRA_ERROR` 比例 |
| `paper.rsi.budget.utilization` | Gauge | `experimentId`, `phase` | 监控迭代预算与独立测试预留预算消耗 |

### 4.3 强制审计事件清单
以下操作必须在同一业务事务内写入对应审计表（记录 `operatorId`、`action`、`targetId`、`before/after`、`reason`、`createdAt`）：
* Agent 发布登记、生效版本切换、回退、客户端入口启用/停用（`release_audit`）；
* 知识库新修订激活、Agent 知识库绑定变更；
* Benchmark 用例审核通过/退回、逐例人工复核判定、评测集基线变更；
* RSI 实验创建、手动取消及候选人工采用。

---

## 5. 压测验收、构建部署与数据迁移设计

### 5.1 首期容量与资源隔离压测方案
* **测试规模**：预置 **100 个用户账号**（含 5 个 `ADMIN`、95 个 `USER`），使用 **20 个并发虚拟客户端持续施压 15 分钟**；
* **请求混合配比**：60% 目录与历史投影读取（`GET /agents`、`GET /papers`、`GET /sync/events`）、20% 授权同步与反馈提交、20% 管理员维护台查询（`GET /benchmark-runs`、`GET /benchmark-metrics/trend`）；
* **通过门槛**：目录与历史读取 **P95 ≤ 1.0 s**、服务端 **5xx = 0%**、模型网关附加耗时 **P95 ≤ 100 ms**；压测报告须如实记录硬件规格、吞吐 TPS 与上传字节吞吐；
* **干扰隔离测试**：在压测进行至第 5–10 分钟期间，同时触发 1 场离线 RSI 实验 + 模拟论文 Agent 内部接口响应超时，验证平台登录、同步历史与用例管理 P95 仍满足 ≤ 1.0 s。

### 5.2 构建、依赖与数据迁移治理（遵守 `build-and-dependencies.md`）
* **锁定工具链与干净环境构建**：
  * Java 端（JDK 21 + Maven Wrapper 3.9 + Spring Boot 4.0.0 + Spring Cloud 2025.1.0 + Spring Cloud Alibaba 2025.1.0.0）：
    ```bash
    (cd services/benchmark-platform && ./mvnw -pl platform-app -am verify)
    (cd services/benchmark-platform && ./mvnw -pl benchmark-worker -am verify)
    (cd services/agents/paper-agent && ./mvnw -pl paper-agent-app -am verify)
    ```
  * 前端与客户端（Node 24 + pnpm 11.x，严格按锁文件安装）：`pnpm install --frozen-lockfile`。
* **云端 MySQL 编号迁移**：所有建表与变更集中于 `db/schema/001_*.sql` ~ `006_*.sql`，每次变更须在「空库」和「含代表性历史数据的旧库」双路径验证迁移、记录行数与外键完整性。
* **客户端 SQLite 迁移与恢复**：升级前自动调用 SQLite Backup API 备份；恢复后执行一致性自检（校验本地 SQLite、`DSH_HOME` 会话可读性、云端对象摘要与已同步条目一致）。
* **`vendor/dsh/` 与第三方许可治理**：
  * 自有代码遵循 `PolyForm Strict 1.0.0`；
  * `vendor/dsh/` 锁定 [vendor/dsh.lock.json](../../vendor/dsh.lock.json) 指定提交（`0.2.2-rc.5`），`dsh-mirror` 始终只快进上游官方历史；确需修补 DSH 源码须说明扩展点不足、取得确认后在独立补丁分支显式引用；
  * ARIS 适配 Skill 随包保留 `LICENSE-ARIS` 及对应 `NOTICE.md`。

---

## 6. 端到端 6 大整体验收映射表

| 验收场景 | 覆盖模块 | 核心验证点 |
| --- | --- | --- |
| **E2E-1 双端本机闭环** | M1, M2, M3, M4 | Windows 安装版 + Linux `dsh web` 完成登录、四大论文任务（默认网关与本机模型切换）、取消、崩溃重启与 SQLite 升级恢复 |
| **E2E-2 双账户隔离与幂等** | M1, M4 | 两账户 + 两设备验证同名文件隔离、切换账户清理、越权 `404`、断线重传、并发冲突与撤销共享 |
| **E2E-3 角色与外观一致** | M1, M5 | `USER`/`ADMIN` 权限边界、切换宿主浅/深色主题和字体后全部界面与 ECharts 同步重绘 |
| **E2E-4 微服务解耦与停用** | M2, M4, M5 | Agent 缺席启平台 → Nacos 动态挂载 → 升级 → 停用（网关秒级熔断 + 客户端消排队 + 云端复跑可用）→ 回退，平台零重启 |
| **E2E-5 多语料与双入口回归** | M3, M5 | 两份语料 + 多评测集 + 两版论文 Agent 完成双入口、基线对照与语料升级后原配置复跑 |
| **E2E-6 端到端 RSI 进化** | M2, M5, M6 | 授权点踩（含模型归因）→ 脱敏建题 → ≥2 轮迭代（0 退化守卫 + 防泄漏 `403` 反向审计）→ 独立测试 → 人工采用转 Ed25519 签名发布 → 客户端新旧会话核验 → 一键回退 |
