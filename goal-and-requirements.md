---
id: session-diff-git
type: goal-and-requirements
status: draft
title: Session Diff Git — 每轮对话的变更审查器
---

# session-diff-git

看「这一轮对话」agent 到底改了什么，而不是 git 工作区相对 HEAD 的累计 diff。

## Overview

一个本地 CLI + 网页：每轮编码前 `sdiff begin` 记一个 tree 指针，收尾 `sdiff finish` 再记一个，浏览器里并排看这一轮的前后差异。快照存进一个共享的裸 git 对象库——不复制文件，不碰项目自己的 HEAD / index / 分支 / stash。

替代 `~/.codex/skills/codex-session-diff-viewer`（8000 行自写前端 + 每轮拷贝整个目录）。

## Problem

agent 干完活，工作区里堆着十几轮改动，`git diff` 只能看到「相对 HEAD 的全部」，分不清哪一行是哪一轮写的。而按轮次拷一份目录当基线，成本是 O(工作区大小)：65MB 的项目跑 20 轮就 1.3GB，每轮还要 0.75s。多个 agent 同时改同一项目时，若共用一份进行中状态，后来的 `begin` 会收尾别人的基线，`finish` 也可能复用别人刚结束的轮次。

真正需要的只是「这一轮开始时的状态」和「这一轮结束时的状态」两个指针——git 的对象库本来就只存变化的内容，一轮通常只多几百 KB。

## Audience

本机使用 Codex / Claude Code / 任意能跑 shell 命令的编码 agent 的人。

## Capabilities

- `sdiff begin` / `sdiff finish`：一轮两个快照，只写 git 对象和隐藏 ref，不复制文件；同一轮重复 finish 不会产生错误。必须带当前对话的稳定会话 id（`--session`，或环境变量 `SDIFF_SESSION` / `PI_SESSION_ID`），进行中状态按「项目 × 会话」隔离，并行 agent 不会收尾或复用别人的基线。漏传会话 id 则拒绝执行，不退回每项目一份状态。
- 跨项目轮次：同一会话在多个独立项目目录里改文件时，只要在每个目录**改文件前**各跑一次 `begin`，后一个目录会自动并入当前轮次（输出「已并入本轮」）；`finish` 在任一个登记过的目录都能收尾全部根。主项目 = 第一个 `begin` 的目录，轮次仍归档在它下面，轮次下拉、`sdiff list`、`clean` 的分组不变。某个根已被删/移则跳过并标记 `missing`，其它根照常。`--new` 可强制结束当前轮并另起一轮。
- 浏览器里看这一轮：CodeBuddy 深色设定页；并排/统一、同步滚动、收起未更改、行号、文件路径、字体、字号、差异块导航；侧栏只列文件名（悬浮看完整路径），**多项目轮次按项目分组**（组头 = 项目名 + 绝对路径 + 该项目增删统计，搜索跨全部项目过滤）；代码上方显示可点击复制的绝对路径；未勾选「收起未更改」时按整份文件渲染（12,000 行内），勾选后回到紧凑差异块；语法高亮、词级变更、图片前后对比、二进制提示。查看设定记在 localStorage。
- 轮次历史：下拉切换任意一轮，永远看当时的 before vs after，不跟工作区最新文件跑。
- 清理历史：页面顶部按钮先确认再删除所有项目今天以前的轮次（今天的保留），避免轮次下拉越积越长；删除后刷新下拉与当前页面，其他打开的页面通过 SSE 同步刷新。数据仍可按数量用 `sdiff clean --keep N` 清理。
- 收尾自动起本地服务（单实例，仅 127.0.0.1），页面已打开时自动切到新轮次；没有页面时才开浏览器。
- 多项目共享一个对象库（跨项目去重），每个项目独立轮次与历史。
- 非 git 目录也能用：影子库只需要一个工作区路径。
- 快照排除：始终叠加内置默认规则（`.svn/`、依赖目录、构建产物、图片/二进制/归档、单个文件 >2MB），SVN 工作副本或没有 `.gitignore` 的目录也不会把 pristine 副本和大二进制写进对象库。项目 `.gitignore` 的 `!path` 可以把文件重新包含；项目根可选 `.sdiffignore`（gitignore 语法）追加规则，不写、不改项目任何文件。被跳过的文件记进轮次 JSON 并在 `finish` 提示。
- `sdiff clean` 清理旧轮次，`sdiff doctor` 自检。

## Non-Goals

- 不做 git 客户端，不替代 `git diff` / `git log`。
- 不做代码托管、行内评论、PR。
- 不跨机器同步，不做团队协作。
- 不对 agent 的编辑过程做拦截（那是编辑事件流的路子，会漏掉命令行的改动）。
- 审查页不做工作区撤销、文件监听、今日/往日过滤；轮次历史就是现在的 sdiff 下拉。

## Tech Notes

- Node.js ≥ 22，运行时零依赖；git ≥ 2.30。
- 存储：一个裸对象库 `~/.session-diff-git/objects.git` + 每项目一个持久 index + `refs/turns/<project>/<n>`。进行中状态在 `state/<project>/<sessionKey>.json`（会话 id 的 sha1 前 12 位），状态里记本轮 `roots`（每个根的路径与 before 快照）；`begin` / `finish` 扫描全部 `state/*/<sessionKey>.json` 找本会话的开放轮次，所以换目录也能并入、收尾。升级前遗留的 `state/<project>.json` 由下一次 begin 收尾，或被首次带会话的 finish 认领。
- 轮次 JSON 带 `roots: [{path, name, beforeTree, afterTree, ...}]` 与带 `root` 索引的 `files`；同时保留主根的旧字段（`beforeTree`/`afterTree`/`stats`），旧轮次没有 `roots` 时由读取层归一化成单根，页面无感。单根 patch 仍是 `<id>.patch.gz`，多根每个根一份 `<id>.<n>.patch.gz`；`/api/file` 的 `root` 参数决定读哪个根的树。
- 快照排除：每次 snapshot 把「内置默认规则（`defaults/exclude`）→ 用户全局 ignore → 项目 `.sdiffignore`」合并到 `~/.session-diff-git/excludes/<project>.ignore`，以 `git -c core.excludesFile=… add` 传入，不改对象库配置也不碰项目文件。优先级由文件内顺序决定（后置优先），项目 `.gitignore` 仍高于 `core.excludesFile`，所以 `!path` 能重新包含。已跟踪但被规则忽略的文件用 `git check-ignore --no-index` 找出并从 index 移除——否则 `git add -A` 会一直更新它、规则等于失效；不能用 `ls-files -ci --exclude-from`，它不认识项目 `.gitignore` 的否定规则。单个文件 >2MB（`MAX_SNAPSHOT_BYTES`）在 add 前用 `:(exclude,literal)` pathspec 排除，避免先 hash 进对象库，add 后再 `update-index --force-remove` 清旧索引项；被跳过的路径记在轮次 `skipped`。
- 服务在 `/api/health` 里报告自己的代码根与 `cwd`/`cwdOk`；`sdiff finish/open` 发现端口上的服务来自另一个（已移动或删除的）目录，或它自己的 cwd 已不可读（`/bin/pwd` 执行失败），就先停掉它再从当前代码启动——否则它会从消失的 `public/` 读静态资源（页面只剩 `not found`），或每条 git 子命令都因读不到工作目录报 exit 128、所有 `/api/*` 变成 500。守护进程 spawn 时把 cwd 固定到数据目录；对象库命令（diff / ls-tree / cat-file / numstat）只依赖 `GIT_DIR`，同样固定到数据目录，和进程从哪个目录启动无关。静态目录缺失时返回明确报错，而不是裸 404。
- 持久 index 自愈：`cleanTurnsBeforeToday` 删轮次 + `deleteRefs` + `gc --prune=now` 之后，index 里仍可能留着指向已 prune blob 的条目，而它们的 stat 未变、`git add -A` 会跳过。`snapshot()` 的 `write-tree` 遇到 `invalid object` / `error building trees` 时删掉该项目的 index 并全量重扫一次，清理历史不会让 `sdiff begin` 永久失败。
- 测试隔离：CLI 测试的 `finish` 用自己的 `SDIFF_HOME` 和一个探测出的空闲端口，结束后停掉它起的服务——测试永远不替换用户在 4399 上看的服务，也不会留下一个从临时目录启动的孤儿进程。
- 前端 vanilla JS + 逐行语法高亮，无构建步骤、无 CDN。页面固定深色（`color-scheme: dark`）；轮次 / 字体 / 字号用原生 `<select>`，能 `appearance: base-select` 的浏览器再套一层深色菜单；轮次用一层会省略的 face 盖住原生 select，长文案不再被切一半。
- 整份文件视图按需取 `/api/file` 的 old/new 全文，用 patch 行号把全文拼成覆盖整份文件的合成 hunk；行号对不上（载荷截断、编码漂移）就回退差异块视图。渲染上限 12,000 行，超出提示。
- 并排视图的两栏是两个独立滚动区（各带 10px 常驻滚动条），`#diff-body` 在并排时只做 flex 布局、自身不滚；同步滚动按「子元素索引 + 行内比例」把一侧位置映射到另一侧，两侧子元素一一对应、`display:none` 的收起行不参与索引，所以某侧长行换行只让那一行内部临时偏移，不会累积错位。
