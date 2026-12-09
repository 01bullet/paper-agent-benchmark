# M2 详细设计：Agent 服务挂载、版本分发与生命周期管理

| 属性 | 内容 |
| --- | --- |
| **对应需求** | [SRS v2.0 - M2](../requirements/SRS_detailed_requirements.md#模块-m2agent-服务挂载版本分发与生命周期管理)（`FR-M2-01` ~ `FR-M2-05`，`AC-M2-01` ~ `AC-M2-03`） |
| **对应拍板决策** | `DEC-06`（Ed25519 签名 + 双公钥轮换 + 5 分钟在线心跳 + 24h 离线 Lease + ≤5m 时钟防回拨） |
| **上位架构依据** | [architecture.md](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)、[design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md)、[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md) |
| **上下游边界** | 上游：依赖 M1 的 `ADMIN` 权限与设备绑定；下游：向 M3（绑定）、M4（本机执行许可与停用信号）、M5（`/internal/v1/evaluation-runs/**` 评测接口）、M6（RSI 候选转签名发布）提供服务契约 |

---

## 1. 模块架构与微服务解耦边界

M2 负责打通**Benchmark 平台**与独立部署的**论文 Agent 微服务**之间的注册发现、契约校验、签名发布分发及生命周期治理：

```mermaid
flowchart LR
    subgraph Platform["Spring Boot Benchmark 平台 (:8080)"]
        RegCtrl["AgentDirectoryController / AdminAgentController"]
        RegSvc["AgentRegistryService：目录 · 发布 · 许可签发 · 启停 · 审计"]
        AgentClient["AgentInternalRestClient：LoadBalancer + Resilience4j 熔断超时"]
        GW["M4 模型透传网关：监听停用事件秒级熔断"]
        MySQL[("MySQL 8.4：agent_registration / release / audit")]
        Redis[("Redis：停用状态广播与快速缓存")]
        RegCtrl --> RegSvc --> MySQL
        RegSvc --> Redis
        Redis -. 停用事件 .-> GW
        RegSvc --> AgentClient
    end

    Nacos["Nacos 3.1.x (:8848/:9848)：仅限云端内网"]

    subgraph PaperAgent["独立 Java 论文 Agent 微服务 (:8081)"]
        IntSec["InternalServiceAuthFilter：区分 Platform 与 Worker 身份"]
        IntCtrl["CapabilitiesController / ReleaseController / EvalRunController"]
        BundleMgr["AgentBundleManager：加载清单与制品摘要"]
        IntSec --> IntCtrl --> BundleMgr
    end

    AgentClient -. "服务发现 (允许 Nacos 延迟启动)" .-> Nacos
    PaperAgent -. "服务注册 (namespace + group)" .-> Nacos
    AgentClient -->|"内网 HTTP + Platform 服务凭证"| IntSec
```

### 1.1 代码目录规划
* **平台侧（`services/benchmark-platform/`）**：
  * `platform-web/.../agent/`：`AgentDirectoryController`（用户侧）、`AdminAgentController`（管理员侧）；
  * `platform-core/.../registry/`：`AgentRegistryService`、`ReleaseManifestService`、`ReleaseLeaseSigner`、`AgentAvailabilityService`；
  * `platform-infrastructure/.../discovery/`：`NacosAgentLocator`、`AgentInternalHttpClient`（Spring `RestClient` + LoadBalancer + Resilience4j）。
* **论文 Agent 微服务侧（`services/agents/paper-agent/`）**：
  * `paper-agent-app/.../web/`：`InternalCapabilitiesController`、`InternalReleaseController`、`InternalEvaluationController`、`InternalServiceAuthFilter`；
  * `paper-agent-core/.../capability/`、`release/`、`execution/`、`port/`：领域模型与运行器端口；
  * `paper-agent-infrastructure/.../bundle/`、`runner/`：AgentBundle 加载、校验与云端隔离 DSH 调度。
* **客户端侧（`clients/local-runtime/src/release/`）**：
  * `manifestVerifier.ts`：Ed25519 双公钥验签与内容摘要校验；
  * `leaseGuard.ts`：5 分钟在线心跳、24 小时离线 Lease 校验及单调时钟防回拨检测。

---

## 2. 核心数据结构与存储设计

### 2.1 云端 MySQL 8.4 DDL 草案（`db/schema/002_agent_registry.sql`）

```sql
CREATE TABLE agent_registration (
    agent_key          VARCHAR(64)  NOT NULL PRIMARY KEY,
    display_name       VARCHAR(128) NOT NULL,
    service_id         VARCHAR(128) NOT NULL COMMENT 'Nacos 服务名，如 paper-agent',
    nacos_namespace    VARCHAR(64)  NOT NULL,
    nacos_group        VARCHAR(64)  NOT NULL DEFAULT 'DEFAULT_GROUP',
    contract_version   VARCHAR(32)  NOT NULL COMMENT 'SemVer 主次版本，如 1.0',
    enabled            TINYINT(1)   NOT NULL DEFAULT 0,
    active_release_id  VARCHAR(64)  NULL,
    version_lock       BIGINT       NOT NULL DEFAULT 0 COMMENT '乐观锁版本号',
    updated_at         DATETIME(3)  NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE agent_release (
    release_id          VARCHAR(64)  NOT NULL PRIMARY KEY,
    agent_key           VARCHAR(64)  NOT NULL,
    source_type         VARCHAR(24)  NOT NULL COMMENT 'ENGINEERING|RSI_CANDIDATE',
    source_candidate_id CHAR(36)     NULL COMMENT '若来自 RSI 采用，关联 agent_candidate',
    contract_version    VARCHAR(32)  NOT NULL,
    dsh_compat_range    VARCHAR(64)  NOT NULL COMMENT '如 >=0.2.2-rc.5 <0.3.0',
    bundle_object_key   VARCHAR(255) NOT NULL,
    bundle_sha256       CHAR(64)     NOT NULL,
    signing_key_id      VARCHAR(64)  NOT NULL COMMENT 'Ed25519 密钥 ID，支持双公钥轮换',
    manifest_signature  VARCHAR(255) NOT NULL COMMENT 'Base64 Ed25519 签名',
    capabilities_json   JSON         NOT NULL,
    status              VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' COMMENT 'ACTIVE|DEPRECATED|REVOKED',
    created_by          CHAR(36)     NOT NULL,
    created_at          DATETIME(3)  NOT NULL,
    INDEX idx_release_agent_created (agent_key, created_at DESC),
    CONSTRAINT fk_release_agent FOREIGN KEY (agent_key) REFERENCES agent_registration(agent_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE release_audit (
    audit_id        CHAR(36)     NOT NULL PRIMARY KEY,
    agent_key       VARCHAR(64)  NOT NULL,
    action          VARCHAR(32)  NOT NULL COMMENT 'REGISTER_RELEASE|SWITCH_ACTIVE|ROLLBACK|ENABLE|DISABLE',
    from_release_id VARCHAR(64)  NULL,
    to_release_id   VARCHAR(64)  NULL,
    reason          VARCHAR(512) NOT NULL,
    operator_id     CHAR(36)     NOT NULL,
    created_at      DATETIME(3)  NOT NULL,
    INDEX idx_audit_agent_time (agent_key, created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### 2.2 Redis 快速状态缓存与停用广播
* `paper:agent:availability:{agentKey}`：缓存 `{ enabled, activeReleaseId, updatedAt }`（TTL 60s，管理写操作立即失效并刷新），同时通过 Redis Pub/Sub 通道 `paper:agent:events` 推送停用事件，驱动 M4 模型透传网关在 **秒级内** 阻断该 Agent 的模型转发。

---

## 3. 接口契约详细设计

### 3.1 客户端与管理员对外接口（`/api/v1/**`）

| 接口 | 方法 | 权限 | 核心请求 / 响应要点 | 关键错误码 |
| --- | --- | --- | --- | --- |
| `/api/v1/agents` | `GET` | 登录用户 | 返回 `items: [{ agentKey, displayName, contractVersion, capabilities, enabled, runtimeStatus }]` | `401` |
| `/api/v1/agents/{agentKey}/release-manifest` | `GET` | 登录用户 | Query: `deviceId`, `platform`, `runnerVersion`, `protocolVersion`, `sessionReleaseId?`；返回签名清单 + 24h Lease + 下载引用 | `403 AGENT_DISABLED`, `503 AGENT_UNAVAILABLE` |
| `/api/v1/admin/agents` | `GET` | `ADMIN` | 支持按状态与 `suiteVersionId` 过滤，含停用 Agent | `403` |
| `/api/v1/admin/agents/{agentKey}/releases` | `POST` | `ADMIN` + CSRF | `{ releaseId, bundleObjectKey, bundleSha256, contractVersion, dshCompatRange, signingKeyId, manifestSignature, sourceType, sourceCandidateId? }` → `201` | `409`, `422` |
| `/api/v1/admin/agents/{agentKey}/releases` | `GET` | `ADMIN` | 返回所有已登记版本及可运行状态 | `403` |
| `/api/v1/admin/agents/{agentKey}/availability` | `PUT` | `ADMIN` + CSRF | `{ enabled, reason, expectedVersionLock }` → 启用前校验 Nacos 健康实例与契约兼容；停用触发停发许可 + 网关熔断 | `409 CONCURRENT_MODIFICATION`, `503 AGENT_UNAVAILABLE` |
| `/api/v1/admin/agents/{agentKey}/active-release` | `PUT` | `ADMIN` + CSRF | `{ releaseId, reason, expectedVersionLock }` → 切换或回退默认版本并写审计 | `409`, `422` |

### 3.2 云端内部微服务接口（`/internal/v1/**`，仅内网可达）

| 接口 | 允许身份 | 请求 / 响应 | 鉴权与防错要求 |
| --- | --- | --- | --- |
| `GET /internal/v1/capabilities` | `PLATFORM` | 返回 `{ agentKey, contractVersion, dshVersion, capabilities, bundleLayoutVersion }` | 非 `PLATFORM` 身份返 `403` |
| `GET /internal/v1/releases/{releaseId}` | `PLATFORM` | 返回签名清单与制品元数据 | 非 `PLATFORM` 身份返 `403` |
| `PUT /internal/v1/evaluation-runs/{executionId}` | `BENCHMARK_WORKER` | 幂等提交冻结用例、发布或实验候选 ID、语料修订、`epoch`、`requestDigest`、`deadlineAt` | 非 `WORKER` 身份返 `403`；过期 `epoch` 拒绝覆盖 |
| `GET /internal/v1/evaluation-runs/{executionId}` | `BENCHMARK_WORKER` | 返回执行状态、判定输入与证据引用 | 同上 |
| `POST /internal/v1/evaluation-runs/{executionId}/cancel` | `BENCHMARK_WORKER` | 携带 `epoch` 取消执行 | 同上 |

---

## 4. 关键机制详细设计

### 4.1 Ed25519 双公钥签名与验证（`DEC-06`）
1. **待签名规范载荷（Canonical Payload）**：按字典序序列化 JSON：`{ agentKey, releaseId, bundleSha256, contractVersion, dshCompatRange, signingKeyId, issuedAt }`，使用 UTF-8 字节流经 **Ed25519** 私钥签名；
2. **密钥托管与轮换**：私钥仅存于受控 CI 发布流水线或 KMS；客户端构建时内置 `TRUSTED_PUBLIC_KEYS = { primaryKeyId: pubKeyA, secondaryKeyId: pubKeyB }`；轮换密钥时先发含新公钥的客户端过渡，再切换发布端签名密钥，旧公钥在历史会话保留期内继续有效；
3. **客户端验签流**：按 `signingKeyId` 查找本地信任公钥 → `crypto.verify(null, canonicalBytes, publicKey, signatureBytes)` → 下载 Bundle 后重算 `sha256 === bundleSha256` → 核对本地 `dshVersion` 满足 `dshCompatRange`；任一步失败立即阻断加载并上报 `503 AGENT_UNAVAILABLE`。

### 4.2 在线心跳与 24h 离线反时钟回拨算法（`DEC-06`）
* **在线校验**：客户端每 **5 分钟**后台心跳调用轻量状态/清单刷新接口，并在**每次提交新本机任务前**优先尝试轻量校验（超时短阈值如 1.5s，断云自动转离线分支）。
* **离线反时钟回拨状态锚点**：每次收到云端签名 Lease（含 `serverTime`、`issuedAt`、`expiresAt = issuedAt + 24h`）时，Host 持久化两项锚点：
  * `lastKnownCloudEpochMs = max(lastKnownCloudEpochMs, serverTime)`
  * `monotonicAnchorNs = process.hrtime.bigint()`（同进程内单调推进，跨重启结合磁盘最近写入时间戳取最大下界）
* **断云准入判定伪代码**：
  ```ts
  const nowWallMs = Date.now();
  const elapsedMonoMs = Number((process.hrtime.bigint() - anchor.monoNs) / 1_000_000n);
  const effectiveNowMs = Math.max(nowWallMs, anchor.lastKnownCloudEpochMs + elapsedMonoMs);
  const CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1000; // 5 分钟容忍窗口

  if (nowWallMs + CLOCK_ROLLBACK_TOLERANCE_MS < anchor.lastKnownCloudEpochMs) {
    return reject('RELEASE_LEASE_EXPIRED', '检测到本机系统时钟回拨，请联网刷新执行许可');
  }
  if (effectiveNowMs >= lease.expiresAtMs || lease.agentDisabled) {
    return reject(lease.agentDisabled ? 'AGENT_DISABLED' : 'RELEASE_LEASE_EXPIRED');
  }
  ```

### 4.3 Nacos 延迟启动与故障隔离配置
* 平台配置 `spring.cloud.nacos.discovery.fail-fast=false` 与 `register-enabled=false`（平台作为消费者发现 Agent，不阻塞自身启动）；
* `AgentInternalHttpClient` 使用 Resilience4j：`connectTimeout=2s`、`readTimeout=5s`、滑动窗口熔断器（失败率 ≥ 50% 半开探测），确保 Agent 宕机或 Nacos 抖动时平台核心接口毫秒级降级而非线程耗尽。

### 4.4 RSI 候选转正发布衔接（与 M6 对接）
当管理员在 M6 确认采用某 `agent_candidate` 时，后台执行标准发布编排：
1. 冻结目标候选快照，运行统一 Bundle 构建脚本装配 `plugins/paper-instructions/` 并执行 `agent-bundle-core` 校验；
2. 计算产物 `bundleSha256` 上传对象存储；
3. 调用受控签名服务使用当前主 Ed25519 私钥生成清单签名；
4. 事务写入 `agent_release`（`source_type='RSI_CANDIDATE'`）并按管理员操作切换 `active_release_id`、写入 `release_audit`。

---

## 5. 兼容性、安全与验证策略

* **服务间鉴权**：采用内网短期签名服务令牌（JWT/HMAC 或 mTLS），Header 携带 `X-Service-Auth`，严格按 `sub=platform` / `sub=benchmark-worker` 路由隔离。
* **向前兼容**：新增 Agent 能力项采用字符串数组可选扩展；破坏性契约变更升级 `contractVersion` 主版本号，平台拒绝启用主版本不匹配的实例。
* **测试矩阵**：
  * 契约与容错测试（JUnit 5 + WireMock / Testcontainers Nacos）：无 Nacos/无 Agent 先启平台 → 延迟启 Nacos 与 Agent 自动发现；跨身份调 `/internal/v1/**` 返 `403`；乐观锁并发切版返 `409`；
  * 客户端单测（Vitest）：Ed25519 正常验签、双公钥轮换验签、篡改 1 字节拒载、断云 24h 内通过、回拨 10 分钟拒载；
  * 端到端联调：停用触发网关秒级熔断 + 客户端取消排队任务 + 云端独立复跑不受影响。
