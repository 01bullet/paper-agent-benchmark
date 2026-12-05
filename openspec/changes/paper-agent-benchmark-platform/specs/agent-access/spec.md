# 网页 Agent 接入与论文问答

## Purpose

让用户从同一网页进入论文 Agent，会话内提问并核对回答证据，同时让平台可以用统一契约接入和识别独立部署的 Agent 服务。

## ADDED Requirements

### Requirement: 按角色开放工作空间与 Benchmark

平台 SHALL 为普通用户和管理员开放各自的 Agent 工作空间。Benchmark 维护台及其 API SHALL 仅向管理员开放，涵盖语料、评测、反馈审核、RSI 和版本采用。

#### Scenario: 普通用户登录后使用 Agent

- **WHEN** 普通用户登录并访问网页
- **THEN** 首页显示自己的 Agent 工作空间，导航提供问答、文件、任务和回答评价入口
- **AND** 直接访问 Benchmark 管理接口返回权限错误

#### Scenario: 管理员登录后进入 Benchmark

- **WHEN** 管理员登录并打开 Benchmark 入口
- **THEN** 可查询和管理评测，且可继续使用自己的 Agent 工作空间
- **AND** 访问其他用户的私有工作空间资源仍需要资源级授权

### Requirement: 统一的 Agent 入口与接入契约

平台 SHALL 通过 Spring Cloud Alibaba 与 Nacos 注册发现挂载独立部署的 Agent 微服务，并通过版本化接口调用它。平台 SHALL 展示用户可访问的 Agent、能力和可用状态，并记录实际处理请求的 Agent 版本。

#### Scenario: 从目录使用论文 Agent

- **WHEN** 已登录用户打开 Agent 目录并选择可用的论文 Agent
- **THEN** 网页展示该 Agent 的问答及执行能力，并可建立属于该用户的会话

#### Scenario: 服务不可用或不兼容

- **WHEN** 用户选择的 Agent 不可达或其服务契约版本不受支持
- **THEN** 平台展示明确的不可用状态，并保留已有会话记录

### Requirement: Agent 独立发布与故障隔离

平台 SHALL 能独立于论文 Agent 启动。论文 Agent SHALL 可通过注册和配置挂载、升级或停用，无需重新构建、部署或重启平台。平台 SHALL 以版本化契约和 Agent 标识提供接入扩展位置。

#### Scenario: 管理员挂载并停用论文 Agent

- **WHEN** 管理员启用已注册且通过契约检查的论文 Agent，随后将其停用
- **THEN** 论文 Agent 启用后可独立使用，停用后不再接受新在线任务，已有历史可查
- **AND** 平台保持同一进程

#### Scenario: 平台先启动并挂载 Agent

- **WHEN** 平台在没有 Agent 实例时启动，随后注册并启用兼容的 Agent
- **THEN** 登录、已有记录与用例管理从启动后即可访问，平台在同一进程中发现并路由到已挂载的 Agent

#### Scenario: 兼容版本独立升级和回退

- **WHEN** 维护者发布兼容的 Agent 版本或回退到上一版本
- **THEN** 平台使用原部署访问当前可用版本，新请求记录实际运行的 Agent 版本

#### Scenario: 局部 Agent 故障

- **WHEN** 论文 Agent 被停用、异常退出或响应超时
- **THEN** 受影响调用返回明确状态，登录、历史会话、用例管理和已有评测报告继续可用

#### Scenario: Nacos 延迟启动或暂时不可用

- **WHEN** 平台启动时 Nacos 尚未就绪，随后 Nacos 恢复并发现兼容的 Agent
- **THEN** 登录、历史查询、用例管理和既有报告期间继续可用，平台可在原进程发现恢复后的 Agent

### Requirement: 可核查的论文回答

论文 Agent SHALL 返回回答及支持其主张的来源。引用 SHALL 可定位至知识库修订内的论文和具体内容。证据不足时 SHALL 明确指出缺失的依据。

#### Scenario: 知识库中有支持证据

- **WHEN** 用户提出能由已导入论文回答的问题
- **THEN** 网页展示回答、可打开的来源定位及对应语料修订，并保存回答与实际 Agent 版本的关联

#### Scenario: 知识库无法支撑结论

- **WHEN** 用户要求确认一项没有可靠来源支持的论断
- **THEN** 回答标明证据不足，且不会将无关引用展示为该论断的证据

### Requirement: 首期用户容量和任务排队

平台 SHALL 支持首期 100 名用户使用。在约定的并发负载下，平台 SHALL 保持 Agent 目录、历史查询、任务受理和进度查询可用。执行槽用满时，已受理任务 SHALL 显示排队状态，队列达到上限时 SHALL 明确返回限流。

#### Scenario: 约定负载下 Agent 执行槽用满

- **GIVEN** 平台已创建 100 个账号，测试有 20 个活跃 Web 会话及 5 个在线 Agent 执行槽
- **WHEN** 用户并发查询目录和历史、提交任务与查看进度，且执行槽用满
- **THEN** 已受理任务可查询状态，目录和历史仍可访问，同键重试返回原任务，队列满时新提交收到明确的限流错误
