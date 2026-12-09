# M1 详细设计：客户端载体、认证授权与角色入口

| 属性 | 内容 |
| --- | --- |
| **对应需求** | [SRS v2.0 - M1](../requirements/SRS_detailed_requirements.md#模块-m1客户端载体认证授权与角色入口)（`FR-M1-01` ~ `FR-M1-05`，`AC-M1-01` ~ `AC-M1-05`） |
| **对应拍板决策** | `DEC-01`（Windows 社区安装包 5 项硬准入 / 自带 Electron 备选） |
| **上位架构依据** | [architecture.md](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)、[design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md)、[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md) |
| **上下游边界** | 上游：无（系统基础入口）；下游：向 M2–M6 提供已认证的 Host 桥接、用户会话上下文、设备 ID 与 `USER`/`ADMIN` 角色守卫 |

---

## 1. 模块架构与代码目录映射

M1 横跨**客户端宿主插件**、**前端 React 外壳**与**云端认证鉴权层**三部分：

```mermaid
flowchart LR
    subgraph Client["用户设备 (Windows 桌面 / Linux dsh web)"]
        Shell["桌面壳 / 浏览器"]
        UI["apps/client-ui：React 外壳 · 路由守卫 · 主题适配"]
        PluginClient["clients/dsh-plugin/src/client：DSH 插槽注册 (sidebar / main)"]
        PluginHost["clients/dsh-plugin/src/host：回环认证 · CSRF/Cookie 管理 · 凭据库 · 账号切换清理"]
        CredStore[("OS 系统凭据库")]
        Shell --> PluginClient
        PluginClient --> UI
        UI -->|"受认证本机 RPC"| PluginHost
        PluginHost --> CredStore
    end

    subgraph Cloud["云端 Benchmark 平台 (platform-web / core / infra)"]
        SecFilter["Spring Security 过滤链：Session · CSRF · RBAC · 资源归属"]
        AuthCtrl["AuthController / DeviceController"]
        IdSvc["IdentityService"]
        DB[("MySQL 8.4：user_account / user_role / workspace / client_device")]
        Redis[("Redis：分布式会话与 CSRF")]
        SecFilter --> AuthCtrl --> IdSvc --> DB
        SecFilter --> Redis
    end

    PluginHost -->|"HTTPS (Cookie + X-CSRF-TOKEN)"| SecFilter
```

### 1.1 代码目录规划
* **前端业务外壳（`apps/client-ui/`）**：
  * `src/App.tsx`：主业务入口，按 `/api/v1/me` 返回角色动态控制导航与面板状态；
  * `src/router/RoleGuard.tsx`：前端角色与登录态守卫（仅作交互引导，不替代后端鉴权）；
  * `src/layouts/WorkspaceShell.tsx`、`src/layouts/BenchmarkShell.tsx`：复用宿主 `--dsw-*` 变量的外壳；
  * `src/stores/authStore.ts`：当前账号、`role`、`workspaceId`、在线/离线状态；
  * `src/api/hostBridge.ts`：统一本机 Host 桥接客户端（严禁 UI 直连云端 `/api/v1/admin/**` 或 Nacos）；
  * `src/styles/theme-bridge.css`：映射宿主 `--dsw-*` 颜色、边框、圆角、字体变量。
* **DSH Cordis 插件（`clients/dsh-plugin/`）**：
  * `package.json`：声明 `dsh.client.platform: "web"`、`exports["./client"]`、兼容的 DSH 版本范围与摘要清单；
  * `cordis.patch.yml`：插件挂载补丁；
  * `src/client/index.ts`：通过 `ctx.slots.inject('sidebar.panellist')` 与 `ctx.slots.inject('main')` 挂载工作空间与（条件挂载的）Benchmark 入口，负责卸载清理；
  * `src/host/authProxy.ts`：管理云端 HTTPS 会话 Cookie、CSRF 令牌双阶段刷新、设备绑定与回环请求校验；
  * `src/host/credentialStore.ts`：按 `(accountId, installId)` 分槽读写系统凭据库；
  * `src/host/accountSwitcher.ts`：登出与切换账户时的强制清理编排器（终止在途子进程、关 SQLite 句柄、清订阅与内存凭据）。
* **可选独立 Electron 壳（`clients/desktop/`，仅 `DEC-01` 触发备选时启用）**：
  * 参考社区 DSH Desktop Next 架构：Electron Main 以 Node 子进程启动锁定版 DSH Web Host（动态回环端口），注入单次启动随机认证令牌并转发 HTTP/WebSocket，打包前锁定原生依赖并执行打包后资源校验。
* **云端平台认证模块（`services/benchmark-platform/`）**：
  * `platform-web/.../auth/`：`AuthController`、`DeviceController`、`SecurityConfig`、`WorkspaceOwnershipEvaluator`；
  * `platform-core/.../identity/`：`IdentityApplicationService`、`UserAccount`、`ClientDevice`、`Workspace`；
  * `platform-infrastructure/.../persistence/`：Spring JDBC 仓储与事务实现。

---

## 2. 客户端载体与插件装载设计（`DEC-01`）

### 2.1 双端运行与共享模块表
* **构建约束**：`apps/client-ui` 打包为浏览器侧 bundle 时，必须将 `react`、`react-dom` 及 DSH 共享 UI 包声明为 external，运行时通过宿主 `window.__ModuleLoader__` 按锁定版 DSH 共享模块表解析，确保与宿主共用同一 React 实例和主题上下文。
* **Windows 5 项硬准入验证清单（`Task 1.1`）**：
  1. 在干净 Windows x64 环境安装社区 `DSH-NEXT-2.0.24-next`，通过 Cordis profile 挂载最小论文插件，验证 `sidebar.panellist` 与 `main` 插槽渲染正常；
  2. 验证宿主共享控件（`Button`、`Input`、`Modal`、`SegmentedTabs`、`Tag`、`Toast`、`StateDot`、`Menu`）与 `--dsw-*` 明暗主题/字体切换实时联动且不丢失页内状态；
  3. 验证按需加载的 ECharts 图表正常渲染、随主题重绘、窗口缩放自适应及卸载释放；
  4. 验证本机文件选择桥接与受控 DSH SDK profile 子进程启动/取消；
  5. 验证插件卸载重载及重启宿主后的状态恢复。
  * **分支决策**：5 项全通过即锁定该载体与对应 DSH/React 版本；任一项受限于社区壳无法解决时，立即切入 `clients/desktop/` 自带 Electron 壳（仍加载同一套 `clients/dsh-plugin` 与 `apps/client-ui`）。

### 2.2 插件完整性与版本兼容自检
1. Host 启动插件前读取插件 `package.json` 声明的 `dshCompatRange` 与构建期生成的 `sha256` 摘要锁；
2. 核对当前宿主 `dshVersion` 是否落在兼容区间内，且核对已审核插件白名单与文件摘要；
3. 任一校验失败则拒绝激活插件，并在宿主通知区展示结构化诊断码与升级引导，防止半初始化状态执行。

---

## 3. 核心数据结构与存储设计

### 3.1 云端 MySQL 8.4 DDL 草案（`db/schema/001_identity.sql`）

```sql
CREATE TABLE user_account (
    user_id        CHAR(36)     NOT NULL PRIMARY KEY,
    username       VARCHAR(64)  NOT NULL UNIQUE,
    password_hash  VARCHAR(255) NOT NULL COMMENT 'Argon2id/BCrypt 哈希',
    display_name   VARCHAR(128) NOT NULL,
    status         VARCHAR(16)  NOT NULL DEFAULT 'ACTIVE' COMMENT 'ACTIVE|DISABLED',
    created_at     DATETIME(3)  NOT NULL,
    updated_at     DATETIME(3)  NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE user_role (
    user_id        CHAR(36)     NOT NULL,
    role_code      VARCHAR(16)  NOT NULL COMMENT 'USER|ADMIN',
    granted_at     DATETIME(3)  NOT NULL,
    PRIMARY KEY (user_id, role_code),
    CONSTRAINT fk_user_role_account FOREIGN KEY (user_id) REFERENCES user_account(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE workspace (
    workspace_id   CHAR(36)     NOT NULL PRIMARY KEY,
    owner_user_id  CHAR(36)     NOT NULL UNIQUE,
    created_at     DATETIME(3)  NOT NULL,
    CONSTRAINT fk_workspace_owner FOREIGN KEY (owner_user_id) REFERENCES user_account(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE client_device (
    device_id       CHAR(36)     NOT NULL PRIMARY KEY,
    user_id         CHAR(36)     NOT NULL,
    install_id      VARCHAR(128) NOT NULL COMMENT '客户端安装唯一标识',
    platform        VARCHAR(32)  NOT NULL COMMENT 'windows-x64|linux-x64',
    client_version  VARCHAR(64)  NOT NULL,
    status          VARCHAR(16)  NOT NULL DEFAULT 'ACTIVE' COMMENT 'ACTIVE|REVOKED',
    last_seen_at    DATETIME(3)  NOT NULL,
    created_at      DATETIME(3)  NOT NULL,
    UNIQUE KEY uk_device_user_install (user_id, install_id),
    CONSTRAINT fk_device_user FOREIGN KEY (user_id) REFERENCES user_account(user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### 3.2 Redis 会话与安全存储键规范
* `paper:session:{sessionId}`：Spring Session 序列化状态（含 `userId`、`roles`、`workspaceId`、会话绑定 CSRF 令牌），滑动过期默认 24 小时；
* `paper:csrf:prelogin:{tokenId}`：登录前短期 CSRF 令牌，TTL 15 分钟。

### 3.3 客户端系统凭据库分槽设计
* 凭据键命名：`paper-agent::{installId}::{accountId}::cloud-session`；
* 存放内容（JSON 加密存储）：`sessionCookie`、`csrfToken`、`deviceId`、`lastKnownUserRole`、`lastKnownWorkspaceId`；
* **OS 适配**：Windows 经 Windows Credential Manager（DPAPI/CredWrite）；Linux 优先 `libsecret`/Keyring，无桌面密钥环环境降级为 `$XDG_STATE_HOME/paper-agent/creds/` 下权限强制 `0600` 的仅当前 OS 用户可读文件（权限无法设为 `0600` 时 fail-closed 拒绝写入）。

---

## 4. 接口契约详细设计

### 4.1 云端认证与设备接口

| 接口 | 方法 | 鉴权 / CSRF | 请求体 / 参数 | 响应 | 错误码 |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/auth/csrf` | `GET` | 匿名或已登录 | 无 | `200 { "headerName": "X-CSRF-TOKEN", "token": "..." }` | — |
| `/api/v1/auth/login` | `POST` | 登录前 CSRF | `{ "username": "...", "password": "..." }` | `204` + `Set-Cookie: PAPER_SESSION=...; HttpOnly; Secure; SameSite=Lax` | `401 UNAUTHENTICATED`, `403 CSRF_INVALID` |
| `/api/v1/me` | `GET` | Session | 无 | `200 { "userId": "...", "username": "...", "roles": ["USER"], "workspaceId": "..." }` | `401 UNAUTHENTICATED` |
| `/api/v1/devices` | `POST` | Session + CSRF | `{ "installId": "...", "platform": "windows-x64", "clientVersion": "0.1.0" }` | `200 { "deviceId": "...", "status": "ACTIVE", "gatewayConfig": { ... } }` | `401`, `403 CSRF_INVALID`, `422` |
| `/api/v1/auth/logout` | `POST` | Session + CSRF | 无 | `204`（清除 Session Cookie 与 Redis 会话） | `401`, `403 CSRF_INVALID` |

### 4.2 本机 Host 认证桥接契约（UI ↔ Host）
* `host.auth.getState()` → `{ authenticated, offline, user?: { userId, username, roles, workspaceId }, deviceId?, compatibilityError? }`
* `host.auth.login({ username, password })` → 执行双阶段 CSRF 登录 + `/me` + `/devices`，返回更新后认证状态并触发管理员插槽动态挂载；
* `host.auth.logout({ forceTerminateJobs?: boolean })` → 触发安全清理流；若存在运行中任务且 `forceTerminateJobs` 为 `false`，返回 `{ requiresConfirmation: true, activeJobIds: [...] }` 供 UI 弹窗确认。

---

## 5. 核心时序与关键机制设计

### 5.1 登出与同机切换账户清理时序

```mermaid
sequenceDiagram
    participant UI as "React UI"
    participant Sw as "Host AccountSwitcher"
    participant Jobs as "M4 本地任务控制器"
    participant DB as "M4 SQLite 连接管理器"
    participant Cloud as "云端 Platform"

    UI->>Sw: "发起登出或切换账户"
    Sw->>Jobs: "检查当前账户活跃 DSH 子进程"
    alt "存在 RUNNING / CANCELLING 任务"
        Sw-->>UI: "返回 requiresConfirmation + activeJobIds"
        UI->>Sw: "用户确认终止 (forceTerminateJobs=true)"
        Sw->>Jobs: "强制优雅终止子进程并等待退出确认"
    end
    Sw->>Jobs: "取消所有内存态 jobs.subscribe 订阅"
    Sw->>DB: "执行 checkpoint 并关闭当前账户 SQLite 句柄"
    Sw->>Cloud: "POST /api/v1/auth/logout (带 CSRF)"
    Sw->>Sw: "清空当前会话 Cookie/CSRF/BYOK 内存缓存，撤下 ADMIN 面板插槽"
    Sw-->>UI: "返回未登录态（允许切换新账户）"
```

### 5.2 Spring Security 鉴权与跨账户 404 防泄露机制
* **路由级权限**：`/api/v1/auth/csrf`、`/api/v1/auth/login` 允许匿名；`/api/v1/admin/**` 强制 `hasRole("ADMIN")`（失败统一由 `AccessDeniedHandler` 返回 `application/problem+json` + `403 FORBIDDEN`）；其余 `/api/v1/**` 强制 `authenticated()`（失败返回 `401 UNAUTHENTICATED`）。
* **资源级归属校验**：所有带 `{workspaceId}` 或资源 ID 的业务方法均通过 `WorkspaceOwnershipEvaluator` 核对 `resource.ownerUserId == currentPrincipal.userId`。**即便调用方是 `ADMIN`**，访问非本人工作空间私有资源时统一抛出 `ResourceNotFoundException`（映射 `404 NOT_FOUND`），绝不返回 `403` 暴露该 ID 是否存在。
* **回环接口保护**：本机 Host 仅绑定 `127.0.0.1`，中间件强制校验：
  1. `Host` 头仅允许 `127.0.0.1:<port>` 或 `localhost:<port>`；
  2. `Origin` 头（若存在）仅允许宿主页来源（如 `dsh-app://app` 或 `http://127.0.0.1:<port>`）；
  3. 校验宿主启动期注入的单次随机本机认证令牌（防 DNS Rebinding 与跨站本地请求）。

---

## 6. 兼容性、安全与验证策略

* **兼容策略**：`/api/v1/me` 与 `/api/v1/devices` 新增字段仅可为可选字段，客户端未知字段忽略；登录错误响应统一模糊化为“用户名或密码错误”，不区分账号是否存在。
* **隐私与日志**：严禁日志打印密码、Session Cookie、CSRF 令牌及凭据库明文；仅记录 `requestId`、`userId`、`deviceId`、事件结果码。
* **测试矩阵**：
  * 后端（JUnit 5 + MockMvc + Testcontainers MySQL/Redis）：覆盖 CSRF 缺失/重放 `403`、`USER` 越权 `/admin/**` 返回 `403`、`ADMIN` 跨账户私有资源返回 `404`、登出后旧 Cookie 失效；
  * 客户端（Vitest + Playwright）：覆盖主题/字体切换状态保持、卸载清理、`accountSwitcher` 活跃子进程终止与句柄关闭、非法 `Host`/`Origin` 拦截；
  * 实机验收（Windows x64 + Linux）：执行 `Task 1.1` 五项载体硬准入与断云只读降级实测。
