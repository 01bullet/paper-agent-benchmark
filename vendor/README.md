# DSH 源码与镜像

`vendor/dsh/` 保存 Paper Agent 当前选用的 DSH 官方源码快照。初始版本是 `0.2.2-rc.5`，与已试装的 DSH 插件预览及论文 AgentBundle 一致。版本、官方 tag 和完整提交号以锁定文件为准。[版本锁定](dsh.lock.json) · [DSH 许可证](dsh/LICENSE) · [论文 AgentBundle](../services/agents/paper-agent/bundle/bundle.yaml)

`dsh-mirror` 是独立的 Git 分支，指向 DSH 官方 `master` 的提交，保留官方提交历史。两者独立更新：镜像用来跟踪上游，项目的 `vendor/dsh/` 用来固定开发、构建和评测所选的版本。

## 同步镜像

沿用当前项目工作分支。获准同步镜像时，从官方仓库更新 `dsh-mirror`，Git 会在无法快进时拒绝更新。发布镜像时核对 `origin`，按本次授权推送 `dsh-mirror`。

```bash
git fetch --no-tags --no-write-fetch-head https://github.com/deepseek-ai/deepseek-harness.git refs/heads/master:refs/heads/dsh-mirror
git log -1 --oneline dsh-mirror
```

## 更新项目使用的版本

1. 核对候选版本的官方 tag 和完整提交号，确认提交包含在 `dsh-mirror` 历史中。检查 `vendor/dsh/` 的工作区和暂存区状态。
2. 将该提交的源码树同步到 `vendor/dsh/`，一并更新 `dsh.lock.json`、AgentBundle 运行时兼容声明，以及实际受影响的启动与发布配置。核对文件内容、可执行位、符号链接和许可证。
3. 用目标 DSH 版本验证插件挂载、论文 AgentBundle 加载和 Benchmark 回归，记录客户端与云端实际使用的版本。项目升级与镜像同步可分别审核和回退。[开发验证入口](../workers/rsi/README.md#加载-dsh-原型插件)

首次暂存完整快照时，核对工作区源码树与锁定提交一致，再用 `git read-tree --prefix=vendor/dsh/ <锁定提交>` 将官方源码树放入索引。这样也会纳入被普通忽略规则命中的官方测试夹具和示例文件。暂存后核对 `git write-tree` 结果中的 `vendor/dsh` 子树与上游相同。

## 从固定源码启动

在仓库根目录运行下列命令。Node.js 和 pnpm 版本以快照清单为准。安装步骤使用 `CI=true` 跳过 DSH 的 Git hooks 安装，避免改动 Paper Agent 自己的 hooks。[上游构建说明](dsh/README.md#run-from-source) · [工具链版本](dsh/package.json)

```bash
export DSH_HOME="$(mktemp -d)"
CI=true pnpm --dir vendor/dsh install --frozen-lockfile
pnpm --dir vendor/dsh run build
pnpm --dir vendor/dsh dsh plugin --profile web add "link:$(pwd)/clients/dsh-plugin"
pnpm --dir vendor/dsh dsh web
```

## 维护项目补丁

Agent 拟修改 DSH 源码时，先向用户说明文件、原因、扩展点为何无法满足需求、预期影响和验证方法，并取得确认。从所选官方提交创建独立补丁分支，保留基线提交及补丁提交号，通过项目配置显式选用补丁版本。`dsh-mirror` 始终保留官方历史。[软件工程规范](../.agents/skills/software-standards/SKILL.md)
