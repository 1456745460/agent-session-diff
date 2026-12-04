# session-diff-git

本地 CLI + 网页：每轮对话前后各记一个 git tree 指针，在浏览器里并排看这一轮的前后差异。不复制文件、不碰项目自己的 `HEAD`/index/分支。

- 运行时零依赖，Node.js ≥ 22，git ≥ 2.30
- 前端无构建步骤、无 CDN、无外部字体

## 开发

```bash
node --test test/*.test.js     # 全部单元测试
node bin/sdiff.js doctor       # 环境/对象库/服务自检
node bin/sdiff.js list         # 已有轮次
```

手动验证一轮：

```bash
sdiff begin -l "手工验证"
# 改几个文件
sdiff finish
```

约束：

- 不引入运行时依赖；前端保持 vanilla JS + 手写高亮
- 快照只走 `src/store.js`（临时 index + `write-tree` + `commit-tree` + 隐藏 ref），不要在别处拷贝目录
- 改协议/存储格式时同步 `goal-and-requirements.md` 和 `test/`
- 不擅自提交代码

## 每轮变更复查（强制）

本回合只要会改文件：

1. 改文件之前运行 `sdiff begin -l "<本回合任务一句话>"`
2. 正常编码、验证，不要中途 track 文件
3. 收尾运行 `sdiff finish`，在最终回复里给出它打印的链接
4. 说明这是本回合编码前 vs 改完后的差异，不是 git 工作区 diff，也不是整条聊天累计

本项目自身也用 sdiff 记录每轮改动（自举验证）。

如果本回合没执行 `begin` 就改了文件，如实说明这一轮没有基线，不要用 `git diff` 冒充。
