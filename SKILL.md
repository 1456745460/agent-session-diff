---
name: session-diff
description: 用 sdiff 记录「这一轮对话」改了哪些文件，并在本地网页里并排查看本回合 diff。任何会修改/新建/删除代码文件的编码任务收尾时使用；不用于只读问题、解释、检查。
---

# Session Diff

一轮对话 = 一个 sdiff 轮次。只展示**本回合**编码前 vs 改完后的差异，不是 git 工作区 diff，也不是整条聊天累计 diff。

同一轮对话跨多个**独立项目目录**改文件时，仍是一轮：每到一个目录、在该目录**改文件之前**再跑一次 `begin`（同一会话 id），它会自动并入当前轮次；收尾一次 `finish` 把全部项目一起对比，页面按项目分组列出改动文件。多目录靠「每个目录各执行一次 `begin`」收集，**不是**一次 `begin` 传多个目录（`--path` 仍然只指定一个目录）。

并行 agent 会共用同一个项目目录，**必须带上当前对话的稳定会话 id**，否则会误收尾别人的基线。ThinkRail / pi 用 `$PI_SESSION_ID`。同一对话的 `begin` 和 `finish` 必须用同一个 id，不要每轮编造，也不要让子 agent 自己再 begin。

## 强制流程

1. **改文件之前**（哪怕只改一个文件）：

   ```bash
   sdiff begin -l "<本回合任务一句话>" --session "$PI_SESSION_ID"
   ```

   本回合还要改别的项目目录时：进入那个目录，在改它的文件之前再执行一次同样的 `begin`（同一个 `--session`）。它会自动并入当前轮次，并输出 `已并入本轮`。每个目录各执行一次，不要试图用一次 `begin` 列多个目录。

2. 正常编码、验证。**不要**中途 track 文件、不要手动指定路径、不要用 `git diff` 代替。

3. **收尾**（在任一个本轮登记过的目录执行都行）：

   ```bash
   sdiff finish --session "$PI_SESSION_ID"
   ```

   它结束本轮所有项目、输出轮次 id 和链接，例如：

   ```
   ✓ 本轮 5 个文件  +42 −7
     项目 2 个：session-diff-git、pi 提示词
     轮次 20261203-180444-7c65de
     查看 http://127.0.0.1:4399/?turn=20261203-180444-7c65de
   ```

4. 最终回复给出该链接（见下方模板）。

没有 `$PI_SESSION_ID` 时，传 `--session "<当前对话会话id>"`，或设置 `SDIFF_SESSION`。都没有则命令拒绝执行。

## 规则

- 每轮重新 `begin`，禁止复用上一轮的轮次。
- 同一轮里在已登记的**非主项目**目录重复 `begin` 是幂等的（基线不变）；回到**主项目**（本轮第一个 `begin` 的目录）再 `begin` 会收尾上一轮并开新轮。要强制结束当前轮、另起一轮，用 `--new`。
- 跨项目轮次的 `finish` 可在任一个已登记目录执行，不需要回到主项目；某个目录已被删/移会标 `missing` 并跳过，其它项目照常收尾。
- 页面已打开时 `finish` 只刷新当前页，不会新开标签。
- 上一轮忘了 `finish`：下一次**本会话**的 `begin` 会自动收尾它，并在输出里提示。别的会话碰不到这份基线。
- 本轮没 `begin` 就改了文件：如实说明「这一轮没有基线」，不要伪造。没登记过的项目目录无法追溯基线。
- 链接打不开：`sdiff open` 会重新拉起本地服务。
- 需要看历史轮次：`sdiff list`，或页面顶部的轮次下拉；`sdiff open --turn <id>`。
- 轮次下拉太长：页面顶部「清理历史」确认后删除所有项目今天以前的轮次（今天的保留）；也可 `sdiff clean --keep 20` 按数量保留。
- 数据占空间：`sdiff clean --keep 20`。

## 命令速查

```bash
sdiff begin -l "说明" --session "$PI_SESSION_ID"   # 改文件前；另一个项目目录再执行一次即并入本轮
sdiff begin --session "$PI_SESSION_ID" --new       # 强制结束当前轮、另起一轮
sdiff finish --session "$PI_SESSION_ID"            # 收尾全部项目，打印链接
sdiff open [--turn id]                             # 打开/切换页面
sdiff list                                         # 历史轮次（多项目时标 N 个项目）
sdiff status [--session id]                        # 当前有没有进行中的轮次
sdiff doctor                                       # 环境自检
```

环境变量：`SDIFF_HOME`（数据目录）、`SDIFF_PORT`（默认 4399）、`SDIFF_NO_OPEN=1`（不自动开浏览器）、`SDIFF_SESSION` / `PI_SESSION_ID`（会话 id，`--session` 未传时使用）。

## 输出模板

```markdown
本回合代码变更：
- 轮次：`<id>`
- 查看：[打开本回合变更](<url>)

说明：这是本回合编码前 vs 改完后的差异，不是 git diff，也不是整条聊天累计 diff。
```

跨项目轮次时，可在「查看」前加一行项目：`- 项目：<项目1>、<项目2>`（与 `finish` 输出的一致）。
