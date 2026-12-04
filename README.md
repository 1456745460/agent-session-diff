# session-diff-git

看**这一轮对话** agent 到底改了什么——不是 `git diff` 里混着十几轮改动的累计差异，也不是把整个目录拷一份当基线。

每轮编码前后各记一个 git tree 指针，浏览器里并排看这一轮的前后差异。快照存进一个共享的裸对象库：不复制文件、不碰项目自己的 `HEAD` / index / 分支 / stash。

```
sdiff begin  → 改代码 →  sdiff finish  → 浏览器自动打开这一轮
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

```bash
# 1. 改文件之前：记录本轮起点
sdiff begin -l "实现登录页"

# 2. 正常改代码（不用 track，也不用管改了哪些文件）

# 3. 收尾：记录终点、算差异、起本地服务并打开页面
sdiff finish
```

`finish` 的输出：

```
✓ 本轮 3 个文件  +42 −7
  会话 20261203-180444-7c65de
  查看 http://127.0.0.1:4399/?turn=20261203-180444-7c65de
```

页面已经开着时，`finish` 不会新开标签，而是通过 SSE 让当前页面切到新一轮。

其它命令：

```bash
sdiff open [--turn <id>]   # 打开/聚焦页面，可指定历史轮次
sdiff list [--json]        # 所有项目的轮次
sdiff status               # 当前有没有进行中的轮次
sdiff clean --keep 20      # 每项目只留最近 20 轮，再 gc
sdiff serve --port 4399    # 只起服务（前台）
sdiff doctor               # 环境自检
sdiff version              # 版本号
```

常用参数：

- `--path <dir>`：对指定目录操作（默认当前目录）
- `-l, --label`：给这一轮起个名字，显示在页面和下拉里
- `--no-open`：`finish` 不自动打开浏览器
- `SDIFF_HOME`：数据目录（默认 `~/.session-diff-git`）
- `SDIFF_PORT`：端口（默认 `4399`）
- `SDIFF_NO_OPEN=1`：全局禁止自动开浏览器

## 让 agent 每轮自动用

把下面这段加进项目的 `AGENTS.md`（或 `CLAUDE.md`）：

```markdown
## 本回合变更复查（强制）

本回合只要会改文件，必须：
1. 改文件之前运行 `sdiff begin -l "<本回合任务一句话>"`
2. 正常编码
3. 收尾运行 `sdiff finish`，并在最终回复里给出它打印的链接

说明：这是本回合编码前 vs 改完后的变更，不是 git HEAD/工作区 diff，也不是整条聊天累计 diff。
```

## 页面

- **并排 / 统一**两种视图，切换记在 localStorage
- 文件树（可筛选，`/` 聚焦）、状态徽章 A/M/D/R、增删行数
- 行号、语法高亮、并排时词级高亮
- 图片前后对比、二进制文件提示
- 轮次下拉：按项目分组，永远看当时的 before vs after
- 「隐藏未改动」：只留增删行
- 快捷键：`j`/`k` 或 `↑`/`↓` 切文件，`[`/`]` 跳差异块，`v` 切视图，`h` 隐藏未改动，`t` 切主题，`/` 筛选
- 深色/浅色跟随系统，也可手动切换；尊重 `prefers-reduced-motion` 和 forced-colors
- 只监听 `127.0.0.1`，带 CSP，无外部资源、无 CDN

## 它怎么工作

```text
~/.session-diff-git/
├── objects.git/                    # 所有项目共享的裸对象库
│   └── refs/turns/<project>/<id>/  # begin 和 end 两个 commit（GC 锚点）
├── indexes/<project>.index         # 每项目一个持久 index（stat cache）
├── turns/<project>/<id>.json       # 轮次元数据
├── turns/<project>/<id>.patch.gz   # 这一轮的 patch
└── runtime.json                    # 当前服务端口 / pid
```

一次快照：

1. `GIT_DIR` 指向共享裸库，`GIT_WORK_TREE` 指向项目，`GIT_INDEX_FILE` 指向该项目的持久 index
2. `git add -A`（遵循 `.gitignore`，含未跟踪文件）
3. `git write-tree` 得到 tree
4. `git commit-tree` + `update-ref refs/turns/...` 给 tree 一个 GC 锚点

项目自己的 `.git` 完全不被触碰。不是 git 仓库的目录也能用。

## 已知取舍

- **被 `.gitignore` 忽略的文件不进快照**。改了 `target/`、`dist/` 这类产物不会出现在 diff 里。
- **嵌套的 git 仓库只记 gitlink**，不记内部文件内容。
- **首次快照会写全量对象**：65MB 项目约 2.6s；之后每轮 0.05s 左右。
- 轮次数据会累积，用 `sdiff clean --keep N` 清理。
- `sdiff` 是单机工具，不跨机器同步，不做评论/PR。

## 故障排查

```bash
sdiff doctor            # git/node/数据目录/对象库/服务状态
tail -f ~/.session-diff-git/server.log
```

- 页面打不开：`sdiff open` 会重新拉起服务
- 端口被别的程序占了：`SDIFF_PORT=4400 sdiff serve`
- 忘了 `begin` 就改了文件：这一轮没有基线，只能 `git diff`；下次记得先 begin
- 上一轮忘了 `finish`：下一次 `begin` 会自动把它收尾，并在输出里提示
