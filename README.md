# qoder-skills

个人 [Qoder](https://qoder.com) Desktop 的 Agent Skills 集合（脱敏公开版）。每个子目录是一个独立 skill：`SKILL.md` 是给 agent 读的操作手册（流程、闸、踩坑账），`scripts/` 是配套驱动脚本。

## 包含

- **duanju-link2ks** — 短剧「网盘链接 → 远端切片成片 → 快手发布」一条命令闭环的编排 skill：前置闸、切片终态判定、发布演练/真发、定时发布硬前提、人工残留清单。
- **drama-episode-pipeline** — 短剧从大纲到成片的九阶段主流程管线（分集大纲→定妆资产→分镜拆段→提示词层→音色层→提交→验片→后期→交付），含每阶段的唯一事实源与出场闸、验片探针脚本集。

## 使用

将子目录放入 Qoder Desktop 的 skills 目录（Windows：`%USERPROFILE%\.qoder-cn\skills\`）即可被 agent 按需加载；也可作为普通文档参考自行改造。

## 脱敏说明

公开版已做处理：服务器地址改为 `process.env.KS_API` 占位、第三方剧目名与发布账号标识泛化、第三方应用补丁细节摘除、生成物不入库。脚本中的远端路径（如切片目录、产物目录）为原作者环境约定，复用前按自己的环境调整。
