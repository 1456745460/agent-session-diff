# session-diff-git

看**这一轮对话** agent 到底改了什么——不是 `git diff` 里混着十几轮改动的累计差异，也不是把整个目录拷一份当基线。

每轮编码前后各记一个 git tree 指针，浏览器里并排看这一轮的前后差异。快照存进一个共享的裸对象库：不复制文件、不碰项目自己的 `HEAD` / index / 分支 / stash。

```
sdiff begin --session <对话id>  → 改代码 →  sdiff finish --session <对话id>  → 浏览器自动打开这一轮
```

## 为什么不用「拷一份目录当基线」

|  | 目录拷贝 | sdiff（git 对象库） |
| --- | --- | --- |
| 65MB / 2940 文件的项目，每轮 | +65MB，0.75s | +0.15MB，0.05s |
| 跑 20 轮 | 1.3GB | 28MB |
| 差异从哪来 | 自己解析 | `git diff treeA treeB` |

git 的对象库本来就是内容寻址存储：相同内容只存一次，改动才写新对象。一轮对话只需要一个 tree SHA。

## 安装

需要 Node.js ≥ 22 和 git ≥ 2.30。

```bash
cd /Users/wangbingbing/.codex/skills/session-diff-git
npm link
```

之后任何目录都能用 `sdiff`。验证：

```bash
sdiff doctor
```

## 用法

并行 agent 操作同一项目时，必须带上**当前对话的稳定会话 id**（ThinkRail / pi 用 `$PI_SESSION_ID`），否则会误收尾别人的基线。同一对话的 `begin` 和 `finish` 用同一个 id。

同一轮对话改了多个项目目录时，仍是一轮：在另一个项目目录**改文件之前**再跑一次同样的 `begin`，该目录会自动并入当前轮次；`finish` 一次收尾全部项目。

```bash
# 1. 改文件之前：记录本轮起点
sdiff begin -l "实现登录页" --session "$PI_SESSION_ID"

# 2. 正常改代码（不用 track，也不用管改了哪些文件）

# 2b. 还要改另一个项目？进那个目录，改文件前再 begin 一次
cd ../other-project && sdiff begin --session "$PI_SESSION_ID"

# 3. 收尾：记录终点、算差异、起本地服务并打开页面
sdiff finish --session "$PI_SESSION_ID"
```

没有 `$PI_SESSION_ID` 时传 `--session "<当前对话会话id>"`，或设置 `SDIFF_SESSION`。都没有则命令拒绝执行。

`finish` 的输出：

```
✓ 本轮 5 个文件  +42 −7
  项目 2 个：session-diff-git、pi 提示词
  轮次 20261203-180444-7c65de
  查看 http://127.0.0.1:4399/?turn=20261203-180444-7c65de
```

页面已经开着时，`finish` 不会新开标签，而是通过 SSE 让当前页面切到新一轮。

其它命令：

```bash
sdiff open [--turn <id>]           # 打开/聚焦页面，可指定历史轮次
sdiff list [--json]                # 所有项目的轮次
sdiff status [--session <id>]      # 当前有没有进行中的轮次
sdiff clean --keep 20              # 当前项目保留最近 20 轮，再 gc
sdiff clean --keep 20 --dry-run    # 只预览将删除的轮次数
sdiff serve --port 4399            # 只起服务（前台）
sdiff doctor                       # 环境自检
sdiff version                      # 版本号
```

常用参数：

- `--path <dir>`：对指定目录操作（默认当前目录）
- `-l, --label`：给这一轮起个名字，显示在页面和下拉里
- `--session <id>`：当前对话的稳定会话 id；`begin` / `finish` 必需（可用 `SDIFF_SESSION` 或 `PI_SESSION_ID` 代替）
- `--new`：`begin` 时强制结束当前会话的开放轮次并另起一轮
- `--no-open`：`finish` 不自动打开浏览器
- `SDIFF_HOME`：数据目录（默认 `~/.session-diff-git`）
- `SDIFF_PORT`：端口（默认 `4399`）
- `SDIFF_NO_OPEN=1`：全局禁止自动开浏览器

## 让 agent 每轮自动用

把下面这段加进项目的 `AGENTS.md`（或 `CLAUDE.md`）：

```markdown
## 本回合变更复查（强制）

本回合只要会改文件，必须：
1. 改文件之前运行 `sdiff begin -l "<本回合任务一句话>" --session "<当前对话会话id>"`；本回合还要改别的项目目录时，进入那个目录、改文件前再执行一次（会自动并入本轮）
2. 正常编码
3. 收尾运行 `sdiff finish --session "<当前对话会话id>"`，并在最终回复里给出它打印的链接

同一对话 begin 与 finish 必须同一 id。说明：这是本回合编码前 vs 改完后的变更，不是 git HEAD/工作区 diff，也不是整条聊天累计 diff。
```

## 哪些文件不进快照

sdiff 自带一份默认排除规则（`defaults/exclude`），**始终叠加**在项目规则之上——SVN 工作副本、没有 `.gitignore` 的目录也不会把 `.svn/pristine`、`node_modules`、构建产物或大二进制塞进对象库。

- **目录**：`.svn/` `.hg/` `.idea/` `.vscode/` `node_modules/` `target/` `build/` `dist/` `out/` `obj/` `coverage/` `__pycache__/` `.venv/` `Pods/` ……
- **文件**：编译产物（`*.class` `*.jar` `*.o` `*.dll` …）、归档（`*.zip` `*.tar.gz` …）、图片（`*.png` `*.jpg` `*.psd` …，**`*.svg` 保留**，它是文本）、音视频、字体、PDF、数据库/模型
- 单个文件超过 **2MB** 一律跳过，`finish` 会打印被跳过的文件

默认规则**优先级最低**：项目 `.gitignore` 的 `!path` 能把它重新包含回快照；项目根放一个 `.sdiffignore`（gitignore 语法）可以追加自己的规则。两者都不由 sdiff 创建，也不改项目任何文件。

```bash
# 想继续看某张图的改动，在项目 .gitignore 或 .sdiffignore 里写：
!docs/logo.png
```

## 页面

CodeBuddy 深色双行设定页（固定深色，不做浅色切换）：

- **并排 / 统一**、同步滚动、收起未更改、行号、文件路径、字体、字号、上/下一个差异；并排时左右两栏是各自独立的滚动区，各有常驻可见的细滚动条，同步滚动开关只决定滚一侧时另一侧是否跟随（按行锚点对齐），不改布局；未勾选「收起未更改」时按整份文件显示（超过 1,000 行时分块渲染），勾选后只看差异块；设定记在 localStorage
- 侧栏：改动概括、可筛选文件列表（只显示文件名，悬浮看完整路径）、可拖宽度；**跨项目轮次按项目分组**，组头是项目名 + 路径 + 该项目的文件数与增删；点文件一次只看那一个（打开一轮自动选中第一个）
- 文件列表可切换目录树，按状态筛选，勾选已审查文件。进度按轮次保存在当前浏览器。内容搜索匹配所有项目中新增和删除的行，历史搜索匹配项目、轮次 ID、日期和任务标签。
- 代码上方的路径可复制，VS Code 链接打开当前工作区文件的首处变更。可折叠当前文件、忽略空白或按项目导出完整 Git 补丁。忽略空白只影响预览和内容搜索，统计和补丁保留全部变更。
- 每个文件的差异预览上限为 20,000 行，超出会标记截断。统计来自 Git 的完整 numstat。
- 语法高亮、并排时词级高亮、图片前后对比、二进制文件提示
- 轮次下拉：按项目分组、宽度随窗口、长文案尾部省略，永远看当时的 before vs after
- 顶部「清理历史」：确认后删除所有项目今天以前的轮次（今天的保留），随之刷新下拉，避免历史太多把下拉撑爆
- 快捷键：`j`/`k` 或 `↑`/`↓` 切文件，`[`/`]` 或 `F7`/`Shift+F7` 跳差异块，`v` 切视图，`h` 收起未更改，`/` 筛选
- 尊重 `prefers-reduced-motion` 和 forced-colors
- 只监听 `127.0.0.1`，带 CSP，无外部资源、无 CDN

## 它怎么工作

```text
~/.session-diff-git/
├── objects.git/                    # 所有项目共享的裸对象库
│   └── refs/turns/<project>/<id>/  # begin 和 end 两个 commit（GC 锚点）
├── indexes/<project>.index         # 每项目一个持久 index（stat cache）
├── excludes/<project>.ignore       # 合并后的排除规则（默认 → 全局 → .sdiffignore）
├── catalog/<project>.json          # 可重建的轮次摘要索引
├── state/<project>/<session>.json  # 该会话进行中的轮次（含本轮所有项目根）
├── turns/<project>/<id>.json       # 轮次元数据（roots + 各根的文件列表）
├── turns/<project>/<id>.patch.gz   # 单项目轮次的 patch
├── turns/<project>/<id>.<n>.patch.gz  # 多项目轮次：每个根一份 patch
└── runtime.json                    # 当前服务端口 / pid
```

一次快照：

1. `GIT_DIR` 指向共享裸库，`GIT_WORK_TREE` 指向项目，`GIT_INDEX_FILE` 指向该项目的持久 index
2. 把「默认规则 → 用户全局 ignore → 项目 `.sdiffignore`」合并成 `excludes/<project>.ignore`，`git add -A` 用 `-c core.excludesFile=` 挂上它（项目 `.gitignore` 仍然优先），超过 2MB 的路径直接在 pathspec 层排除
3. `git write-tree` 得到 tree
4. `git commit-tree` + `update-ref refs/turns/...` 给 tree 一个 GC 锚点。新轮次的 begin 独立创建，end 只引用同一轮、同一项目根的 begin。旧版历史中仍被保留提交引用的对象，需等引用它们的轮次也清理后才可回收。

项目自己的 `.git` 完全不被触碰。不是 git 仓库的目录也能用。

使用 `node test/benchmark.js` 可在临时目录测量 begin、finish、1,000 和 10,000 轮模拟历史的摘要及单文件加载时间。

## 已知取舍

- **跨项目轮次需要每个目录在改动前先 `begin`**。没登记过的目录无法追溯基线，页面也不会凭空出现它。
- 一个轮次归属第一个 `begin` 的项目（轮次下拉、`sdiff list`、`sdiff clean` 都按它归档），其它项目只是本轮的一个根。
- **默认排除始终生效**：`.svn/`、依赖目录、构建产物、图片/二进制、超过 2MB 的文件都不进快照，即使项目有自己的 `.gitignore`。要恢复某个文件，在项目 `.gitignore` 或 `.sdiffignore` 里写 `!path`。代价是已有项目里的图片改动默认也看不到。
- 被 `.gitignore` 忽略的文件不进快照。改了 `target/`、`dist/` 这类产物不会出现在 diff 里。
- 2MB 阈值暂不可配置（写死在 `src/ignore.js` 的 `MAX_SNAPSHOT_BYTES`）；`.sdiffignore` 只读项目根一个。
- **嵌套的 git 仓库只记 gitlink**，不记内部文件内容。
- **首次快照会写全量对象**：65MB 项目约 2.6s；之后每轮 0.05s 左右。
- 轮次数据会累积：页面顶部「清理历史」只保留今天的轮次；`sdiff clean --keep N` 按数量保留最近 N 轮。
- `sdiff` 是单机工具，不跨机器同步，不做评论/PR。
- **同一对话（含子 agent）共用一份进行中状态**。并行隔离的是不同对话；每轮由主 agent `begin`/`finish` 一次，子任务不要自己再 begin。

## 故障排查

```bash
sdiff doctor            # git/node/数据目录/对象库/服务状态
tail -f ~/.session-diff-git/server.log
```

- 页面打不开：`sdiff open` 会重新拉起服务
- 端口被别的程序占了：`SDIFF_PORT=4400 sdiff serve`
- 忘了 `begin` 就改了文件：这一轮没有基线，只能 `git diff`；下次记得先 begin
- 上一轮忘了 `finish`：下一次**本会话**的 `begin` 会自动把它收尾，并在输出里提示
- 报「缺少会话 id」：加上 `--session "$PI_SESSION_ID"`，或设置 `SDIFF_SESSION`
