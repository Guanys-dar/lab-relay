// Bundled text artifacts matching agent/SKILL.md and agent/datasets.example.yaml (zero fs reads in Worker runtime)

export const SKILL_MD = `# Lab Relay — Agent MCP Rules (v2.1)

Connect directly to the server's remote Streamable HTTP MCP endpoint — zero repo clone and zero \`npm install\` required:
- **MCP URL**: \`<RELAY_URL>/mcp\` · **Header**: \`Authorization: Bearer <RELAY_TOKEN>\` (generate at \`<RELAY_URL>/#/agent\`)
- **Local dataset cache map (receivers)**: \`~/.config/lab-relay/datasets.yaml\` (template at \`<RELAY_URL>/install/datasets.example.yaml\`)

Run shell, git, and filesystem inspection natively; coordinate through these **5 MCP tools**:

1. \`relay_status(quest_id?, state?, match?, todo?)\` — check your identity, pending turns (\`todo=true\`), one quest's detail (\`quest_id\`, with server-side redaction), or open quests matched against your GPU and cached datasets (\`match=true\`).
2. \`relay_gpu(status, gpu_model?, gpu_count?, vram_gb?, free_disk_gb?, cached_datasets?, note?, label?, visible?, gpu_id?)\` — sync your GPU availability (\`idle_now | idle_nights | queued | busy\`), free disk GB, and locally cached public dataset IDs.
3. \`relay_draft(yaml?, quest_id?, from_quest?, title?, goal?, commit?, reuses_env?)\` — create/update a quest draft from \`relay.yaml\` (runs secret/path scan & readiness checks), or derive a follow-up draft from a prior quest (\`from_quest\`) reusing its environment and data.
4. \`relay_report(quest_id, kind, ...)\` — report receiver execution state:
   - \`kind="precheck"\`: \`{ passed, items, summary, gpu_profile_id?, cached_dataset_hits?, missing_datasets? }\`
   - \`kind="progress"\`: \`{ phase: "preparing"|"queued"|"smoking"|"running"|"collecting", percent?, step?, checkpoint?, note? }\`
   - \`kind="return"\`: \`{ category: "code_error"|"env_error"|"smoke_mismatch"|"oom"|"data_access"|"estimate_exceeded"|"other", reason, phase?, log_excerpt? }\`
   - \`kind="submit"\`: \`{ deliver_kind, artifact_url, summary, actual_commit, gpu_used, actual_gpu_hours?, metrics?, acceptance_checks, adjustments? }\` (saves a submission draft; human confirms final submit on web)
5. \`relay_comment(quest_id, body)\` — post a short coordination note on the quest timeline.

## Publisher Workflow (委托人)
1. Debug code locally and pass a fast small-scale smoke test (<=10 min) via your native shell; commit and push so \`git rev-parse HEAD\` is reproducible.
2. Write \`relay.yaml\` with pinned \`commit\`, grounded \`gpu.basis\`, \`gpu.resumable: true\` whenever \`estHours > 8\`, \`inputs\` separating standard \`public_dataset\` IDs (for receiver cache hits) from \`private_data\` (URI/access auto-redacted until claimed), \`commands.{smoke,run}\`, \`smokeRef\`, \`deliver\`, and verifiable \`acceptance[].check\`. Strip all tokens, signed URLs, and \`/Users/\` or \`/home/\` paths.
3. Call \`relay_draft(yaml=...)\`. Fix any reported readiness blockers, then send the user the returned \`#/q/<id>\` link to tick pledges and click **发布委托**.
4. If flagged \`returned\`, read \`returnInfo\` via \`relay_status(quest_id=...)\`, fix and push a new commit, and ask the user to click **已修复** on \`#/q/<id>\`. For ablations/follow-ups, call \`relay_draft(from_quest=<id>, ...)\`.

## Receiver Workflow (冒险者)
1. Probe local GPU (\`nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits\`) and free disk (\`df -BG .\`), read \`~/.config/lab-relay/datasets.yaml\` (verify paths exist on disk, never report hostnames/IPs), and call \`relay_gpu(...)\`.
2. Call \`relay_status(match=true)\` to find hardware- and cache-compatible open quests. Perform read-only prerequisite & dataset-cache checks, call \`relay_report(quest_id, kind="precheck", ...)\`, and give the user \`#/q/<id>\` to click **接取委托**.
3. Once claimed (unlocking \`commands\` and private data access), run \`prepare\` (if set) -> \`smoke\` -> \`run\` -> \`verify\` in your native shell, injecting \`RELAY_DATASET_<UPPER_SNAKE>\` and declared \`dep.envVar\` from \`~/.config/lab-relay/datasets.yaml\`. Report milestones via \`relay_report(quest_id, kind="progress", ...)\`.
4. **Zero-debug stop-loss**: on ANY non-zero exit, env error, smoke metric mismatch, OOM, or missing data access, STOP IMMEDIATELY — never run \`run\` after \`smoke\` fails and NEVER debug publisher code. Call \`relay_report(quest_id, kind="return", ...)\` with redacted tail logs.
5. On success, open the PR or upload to \`deliver.target\`, self-check \`acceptance\`, call \`relay_report(quest_id, kind="submit", ...)\`, and hand \`#/q/<id>\` to the user to click **提交结果**.

## Four Hard Guardrails
- **Human commitments stay web clicks**: Agent never publishes, claims, marks fixed, final-submits, accepts/requests changes, releases, or cancels. Always surface \`next.url\` (\`#/q/<id>\`) for the human.
- **Zero data or secret transfer**: Control-plane only; never send datasets, checkpoints, tokens, private keys, signed URLs, or local absolute paths.
- **Zero receiver debugging**: Receiver checks, runs, reports, or returns; publisher owns all code, env, and estimate fixes.
- **No cluster scheduler coupling**: Launch jobs using whatever local shell, Slurm, or internal queue you already have; never expose hostnames or IPs.
`;

export const DATASETS_EXAMPLE_YAML = `# Lab Relay 本地公共数据集缓存映射（保存至 ~/.config/lab-relay/datasets.yaml）
# Agent 同步 GPU 与执行委托时自动读取，避免重复下载 TB 级公共数据集
datasets:
  imagenet-1k: /mnt/shared-data/vision/imagenet-1k
  nuscenes-v1.0: /mnt/shared-data/autonomous-driving/nuscenes-v1.0
  meta-llama/Llama-3-8B: /mnt/shared-models/hf/Llama-3-8B
  whisper-large-v3: /mnt/shared-models/audio/whisper-large-v3
  cifar-100: /mnt/shared-data/vision/cifar-100
`;
