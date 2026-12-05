---
name: lab-relay
description: 算力搭子（Lab Relay v2）实验算力协作技能。当用户作为委托人（师弟）需要起草/预检/修复/追加实验委托，或作为冒险者（师兄）需要同步空闲 GPU 与本地公共数据集、匹配可接委托、执行前置检查、按先冒烟后运行护栏执行实验、遇错零调试退回、整理交付草稿时使用。
---

# Lab Relay v2（算力搭子）Agent 协作指南

> 核心铁律：**委托人负责「能跑通」，冒险者负责「跑起来、交回来」；Agent 跑腿，人类拍板。**

## 1. 一次配置（CLI + MCP + 本地数据集映射）

1. **获取个人访问令牌**：让用户在 Lab Relay 网页端「接入 Agent」（`#/agent`）点击生成个人访问令牌（`lr_...`，仅展示一次）。
2. **登录 CLI 或配置环境变量**：
   ```sh
   # 方式 A：保存到 ~/.config/lab-relay/config.json (mode 0600)
   npm run cli -- login --url http://127.0.0.1:8787 --token lr_your_token

   # 方式 B：直接通过环境变量注入
   export RELAY_URL=http://127.0.0.1:8787
   export RELAY_TOKEN=lr_your_token
   ```
3. **配置零额外依赖 MCP 服务**（Claude Code / Codex / Antigravity 通用）：
   ```json
   {
     "mcpServers": {
       "lab-relay": {
         "command": "npx",
         "args": ["tsx", "/绝对路径/lab-relay/agent/mcp.ts"],
         "env": {
           "RELAY_URL": "http://127.0.0.1:8787",
           "RELAY_TOKEN": "lr_your_token"
         }
       }
     }
   }
   ```
   也可在 Lab Relay 仓库内直接使用 `npm run mcp`。
4. **冒险者一次维护本地公共数据集缓存**（避免 TB 级数据重复下载）：
   复制 `agent/datasets.example.yaml` 到 `~/.config/lab-relay/datasets.yaml`（或设置 `RELAY_DATASETS_FILE`），映射标准数据集 ID 到公司/实验室共享盘路径：
   ```yaml
   datasets:
     imagenet-1k:
       path: /mnt/shared-data/vision/imagenet-1k
     nuscenes-v1.0:
       path: /mnt/shared-data/ad/nuscenes-v1.0-full
     meta-llama/Llama-3-8B: /mnt/shared-models/hf/Llama-3-8B
   ```

---

## 2. 委托人（发布者 / 师弟）工作流

当用户要「发一个算力委托 / 帮我写 relay.yaml / 修退回的委托 / 追加消融实验」时，严格按以下顺序执行：

1. **先本地调通并跑通小样本冒烟**：
   - 确认代码已提交并推送到固定 `commit`（7–40 位 SHA，工作区无未提交改动）。
   - 核实 `commands.smoke` 在小样本/10 分钟内可跑通，并拿到真实可比对的 `smokeRef`（如 50 step loss 区间与单步耗时）。
   - 核实 `gpu.basis` 有真实小卡实测折算依据（>= 12 字）；若 `gpu.estHours > 8`，必须确保脚本支持断点续跑且 `gpu.resumable: true`。
2. **生成并预检 `relay.yaml`**：
   - 仓库无 `relay.yaml` 时运行 `npm run cli -- init` 生成模板。
   - 公共数据集用标准 ID（如 `ImageNet-1k`、`nuscenes-v1.0`、`meta-llama/Llama-3-8B`）并声明 `envVar`（如 `IMAGENET_DIR`），方便冒险者本地缓存自动注入。
   - 私有数据标为 `kind: private_data`，只写脱敏访问说明（如「接取后线下发只读 STS 临时凭据」），绝不写明文密钥或签名链接。
   - 调用 MCP 工具 `relay_quest_draft`（或 `npm run cli -- draft --file relay.yaml --run-smoke`）。工具会自动执行密钥与本机路径扫描、准备度校验与草稿上传。
3. **交由人类在网页端点击发布**：
   - 将返回的 `webUrl`（`#/q/<id>`）和 `readiness` 检查结果展示给用户，请用户在网页核对、勾选两项委托人承诺后点击 **「发布委托」**。
4. **处理被退回的委托（`returned`）**：
   - 调用 `relay_todo` 或 `relay_quest_get` 查看 `returnInfo.category`、`returnInfo.reason` 与 `returnInfo.logExcerpt`。
   - 在委托人自己的仓库中定位并修复代码/显存/依赖问题，本地重跑冒烟通过并推送新 commit。
   - 告知用户新 commit SHA 与修复说明，请用户到网页点击 **「已修复，通知重跑」**。
5. **多轮追加实验（零重复折腾环境）**：
   - 在已完成委托基础上调用 `relay_quest_derive`（或 `npm run cli -- derive <parentId> --title "..." --commit <sha>`），自动携带 `parentQuestId` 与 `reusesEnvFrom`，让冒险者直接复用已有环境和数据。

---

## 3. 冒险者（接收者 / 师兄）工作流

当用户要「同步我空闲的 GPU / 看看有没有能接的单 / 帮我预检或跑某张委托」时，严格按以下顺序执行：

1. **同步空闲 GPU 与本地缓存数据集**：
   - 调用 `relay_gpu_sync`（或 `npm run cli -- gpu sync --status idle_now --note "今晚 8 卡空闲"`）。
   - 工具会自动探测显卡/磁盘并扫描 `~/.config/lab-relay/datasets.yaml` 中实际存在的目录，**绝不上传主机名或 IP**。
2. **筛选高匹配、本地已有数据的委托**：
   - 调用 `relay_quest_match`（或 `npm run cli -- list --state open --match`），优先推荐硬件匹配、本地公共数据集命中（免下载）或可复用自己之前环境（`reusesEnvFrom`）的委托。
3. **只读前置检查 → 人类网页接取**：
   - 调用 `relay_quest_precheck`（或 `npm run cli -- check <questId>`）核对显存/卡数/磁盘与本地缓存路径并上传预检报告。
   - 把报告和 `webUrl` 给用户，由用户本人在网页选择排程计划（`立刻跑 / 排入队列 / 预计今晚 / 周末`）并点击 **「接取委托」**。
4. **严格按「先冒烟、后运行」护栏执行**：
   - 接取解锁命令后，推荐运行 `npm run cli -- run <questId> --workdir <repoDir> --deliver-url <可选PR链接>`（可先加 `--dry-run` 预览注入的 `RELAY_DATASET_*` 与命令顺序）。
   - 执行顺序固定为：`prepare`（如有）→ `smoke` → 校验 `smokeRef.metrics` → `run` → `verify`（如有），期间通过 `relay_quest_progress` 自动上报阶段。
5. **【绝对红线】零调试止损原则**：
   - **绝不替委托人修改业务代码、调学习率、修 Bug 或自行排查模型崩溃！**（仅当委托书 `adjustable` 明确列出可微调项如 `dataloader num_workers` 时，方可在范围内调整并在交付时记录。）
   - 一旦出现非零退出、OOM、缺少依赖、冒烟指标偏离参考区间或数据权限报错：
     - **立刻中止，绝不进入 `run` 阶段**；
     - 立即调用 `relay_quest_return`（CLI `run` 已自动完成），附上正确 `category`、简短原因与脱敏尾段日志。
6. **成功完成 → 上传交付草稿 → 人类网页提交**：
   - 将产物按 `deliver.kind` 提交到指定 GitHub PR / 外部存储链接，逐项对照 `acceptance` 检查。
   - 调用 `relay_quest_draft_submission`（或 `npm run cli -- submit-draft <questId> --url <url>`），把生成的 `webUrl` 给用户，请用户本人复核后点击 **「提交结果」**。

---

## 4. 严禁逾越的四条安全与权责护栏

1. **不绕过人类承诺**：`publish`、`claim`、`fix`、`resume`、`submit`、`accept`、`request_changes`、`release`、`cancel` 均由服务端强制校验 `via === "human"`（Agent 调用将收到 `403 HUMAN_APPROVAL_REQUIRED`）。任何时候都应给出网页链接 `#/q/<id>` 请本人点击。
2. **不碰数据与密钥**：Lab Relay 仅做控制面协调。绝不把数据集文件、模型权重、Token、私钥、签名链接、内网 IP/主机名或 `/Users/...`、`/home/...` 本机路径写入 `relay.yaml`、日志、评论或 GPU 备注。
3. **不越界调试**：冒险者 Agent 遇到委托方代码/环境/冒烟问题立即 `relay_quest_return` 止损，不消耗冒险者算力与时间替委托人 debug。
4. **不接管调度器**：不对接或强绑 Slurm/K8s/内部调度 API；怎么排队或何时启动由冒险者按自己机器情况安排，临时腾不出卡时随时建议用户在网页端轻量点击「释放委托」。
