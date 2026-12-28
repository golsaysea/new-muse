/**
 * 火狐多账户管理 · 云端远程 MCP 服务 + 零中转云端视频直传服务器 (Cloudflare Worker + Free SQLite Durable Object + Optional R2)
 *
 * 核心能力：
 * 1. 标准 MCP Streamable HTTP 端点 (/mcp)，原生对接各类标准远程 AI / MCP 客户端与安全网关
 * 2. 双认证支持：Static Bearer Token (MUSE_API_TOKEN) + 完整 OAuth 2.0 PKCE 动态客户端注册兜底
 * 3. 本机主动向外 HTTPS 长轮询 (/bridge/poll & /bridge/reply)，无需公网 IP，支持离线任务排队缓存
 * 4. 云端零中转视频直传 (/bridge/transfer)：直接在 Cloudflare 10Gbps 边缘节点拉取 Colab/Flow 成片，
 *    直推 Google Drive 分片上传会话和/或存入 Worker R2 服务器 (/files/*)，彻底免去本机来回下载上传！
 */

const CHUNK_8MB = 8 * 1024 * 1024; // Google Drive resumable chunk size (multiple of 256 KiB) & R2 multipart part size (>= 5 MiB)
const BRIDGE_MULTIPART_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MiB recommended chunk size for local-to-cloud multipart upload
const BRIDGE_MULTIPART_MAX_PART_BYTES = 20 * 1024 * 1024; // 20 MiB hard per-part limit to stay safely within Worker 128 MiB RAM
const SQLITE_CHUNK_BYTES = 512 * 1024; // 512 KiB per SQLite BLOB row (well within DO 1 MiB row limit)
const MAX_SQLITE_SOFT_BYTES = 1200 * 1024 * 1024; // 1200 MiB soft watermark for smart priority LRU
const MAX_SQLITE_HARD_BYTES = 1500 * 1024 * 1024; // 1500 MiB hard cap inside free 5 GB DO SQLite tier
const MAX_SQLITE_MEDIA_BYTES = MAX_SQLITE_HARD_BYTES; // Rolling cloud cache cap (1500 MiB hard)
const MAX_SQLITE_SINGLE_BYTES = 250 * 1024 * 1024; // 250 MiB max single file in SQLite chunked streaming (512 KiB rows)
const FEEDBACK_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14-day TTL for user error feedback reports
const MAX_FEEDBACK_BYTES = 512 * 1024; // 512 KiB max payload for POST /feedback/report
const FEEDBACK_RATE_WINDOW_MS = 10 * 60 * 1000; // 10-minute sliding rate-limit window per IP
const FEEDBACK_RATE_MAX = 6; // max 6 reports per IP per 10 minutes
const DREAMINA_ENABLED = true;
export const REVIEW_API_ENABLED = false;

const WORKBENCH_MCP_INSTRUCTIONS = [
  '## 4. 控制台生片队列与 Muse 团队实时协同契约（v1.14.0 最小权限零轮询全并发）',
  '1. **控制台生片队列（花点数生成视频/图）**：调用 `bam_submit_tasks` 或 `bam_create_long_task`。提交 Colab / RunningHub 的 H3 任务（`multi` 多参考 / `mv` 数字人）时，H3 生成词优化（`opt: true`）默认已自动开启，无需询问是否开启优化，除非用户明确要求原样锁定提示词不优化才传 `opt: false`。',
  '2. **审片台接口状态说明**：当前版本已暂时关闭全部审片台外部接口（`REVIEW_API_ENABLED = false`），请勿调用审片台上传/读取/清理接口；成片生成与跨账号交付请直接使用 `bam_get_tasks` 直链与 `bam_transfer_files`。',
  '3. **跨账号极速传文件（`bam_transfer_files`）**：跨账号传参考图、音频、视频给组长或组员时，**直接调用 `bam_transfer_files({ files: [{ name, mimeType?, sha256?, consoleTaskId? }], ttlMinutes?, deleteAfterDownload? })`** 走火云高速直传（支持 R2 与 DO SQLite 分级 LRU 自动兜底，默认 2 小时自动清理，支持 `ttlMinutes: 15~720` 与 `deleteAfterDownload: true` 阅后即焚；同 `sha256` 或 `consoleTaskId` 命中时 `alreadyExists: true` 实现 0ms 零字节秒享），拿到 `downloadUrl` 直接附在 `fileUrls` 中传给对方，勿再绕道慢速网盘。',
  '4. **跨账号实时双向对话与 0ms 全并发派单**：组长 ↔ 组员 / 组员 ↔ 组员实时提问或反馈时，直接调 `bam_talk_to_agent({ target, message, fileUrls?, mode? })`（默认 `sync_chat` 同步原路返回回答，0 信箱拉取）。**同时给多名组员派发长任务时，优先在 1 次 `bam_dispatch_to_group` 调用中传 `targets: ["1组 1号", "1组 2号", ...]` 或 `items: [...]` 实现 0ms 全员同时并发启动并一次返回全部 `dispatches`**，无需串行多次调用。',
  '5. **组长派单零超时秒交回执**：组长派发任务完成后**必须**调用 `bam_report_revision_result` 回传真实结构化参数（必填 `dispatchId` 或 `DSP-`/`dp_` 开头 `revisionId`、`status`、`delivery`、`items`、`summary`），接口已实现云端落盘秒返零超时，组长忙碌时自动缓冲并在空闲瞬间合并单轮直推；`bam_get_dispatch_status` 自动合并本地与云端回执，断网也不丢回执。（当前版本审片台接口已关闭，拒绝 `REV-` 审片修改单）。',
  '6. **团队分组隔离与跨组直派**：调用 `bam_list_team_groups` 严格仅返回已配置的团队工作组（自动剔除非团队账号池），**仅当顶层返回了 `myIdentity` / `_self`（及 `myGroup`）时才代表当前容器与本组身份；若未返回 `myIdentity` / `_self`，代表该连接尚未绑定专属容器身份（可在当前容器的 Muse 连接器点一次「断开 → 连接」0.2 秒自动免密绑定），严禁拿 `groups[0]` 冒充本组**！跨组借调时查看 `otherTeamGroups`；`bam_dispatch_to_group` 不填 `targetGroup` 默认严格派给本组，跨组直派（方式 A）显式传 `targetGroup="Muse 3组"` 或跨组 `targets`/`items` 即可 0ms 并发直派，回执自动汇总回原发起组长。组长可调用 `bam_set_group_rules` / `bam_get_group_rules` 管理本组规则。'
].join('\n');

const MUSE_INSTRUCTIONS = [
  '# 火狐多账户管理 · 远程 AI 操作与调度规范',
  '',
  `你已连接用户电脑上的「火狐多账户管理」（支持 Google Flow 视频 / Nano Banana Flow 生图 / ChatGPT / Colab H3 / RunningHub H3 积分通道${DREAMINA_ENABLED ? ' / Dreamina Seedance 2.0 Fast' : ''} / ElevenLabs 本地语音模块）。`,
  '本管理器只负责按参数调度平台生成视频/图片/配音并返回结果链接（或存至用户本机）；拿到文件链接后是否下载、是否调用你自己的网盘插件归档，完全由你（远程 AI）自行处理。',
  '',
  '## 1. 提交前必问确认铁律（严禁擅自套默认值耗费积分！）',
  '1. **Google Flow 必须确认模型**：当使用 `platform: "flow"` 且用户未明确指定模型时，**严禁静默默认提交 `Omni 1.2 Flash`**，必须先请用户二选一：',
  '   - `Omni 1.2 Flash`：3~15秒（免费号 3~10秒），720p 约 3 点/秒（8秒=24点），360p 约 1 点/秒，支持 0~4 张参考图（0 图纯文生视频）；',
  '   - `Veo 3.1 - Lite`：固定 8 秒 = 10 点，支持 0~3 张参考图。',
  '   同时确认画面比例（`9:16` / `16:9`）与参考模式（`footage`: `"帧"` 首尾帧过渡 / `"素材"` 多图参考）。',
  '2. **H3 跨平台智能判断（Colab vs RunningHub）与生成词优化默认开启规则**：当用户要做 H3（`multi` 多参考 / `mv` 数字人）且未指定平台时，**先调 `bam_get_status` 检查各平台 `available` 与 `availableQuota` 可用状态**：',
  '   - **只有一边可用（`available: true`）**（例如只有 Colab 或只有 RunningHub）：答案已确定，**直接提交，不要反问**！',
  '   - **两边都可用**：必须先向用户确认本次用 Colab 还是 RunningHub（RunningHub 的 `plus: true` VIP 节点未经用户明确要求严禁开启）。',
  '   - **H3 生成词优化默认已打开（`opt: true`）**：远程控制提交 H3 任务（`multi` 与 `mv`）时，**生成词优化默认自动开启**（由用户本机内置 Gemini 结合外挂 H3 Skill 自动扩写为六段式导演生成词，且 Colab 与 RunningHub 工作流均已内置方案 B 色彩矫正节点）。**请直接保持 `opt: true`（或不传 `opt`），不要反问用户是否开启生成词优化**；仅当用户明确要求“原样锁定提示词不优化”时才传 `opt: false`。',
  '   - **Colab 自动预热与异常切号**：提交 Colab 任务后，软件会自动按本机 GPU 调度策略开机并启动健康实例，单实例异常自动切健康实例接管，无需通过 MCP 手动管理账号或会话。',
  '3. **ChatGPT (`platform: "gpt"`)**：单次固定出图 1 张、自动新开对话，支持 0~10 张参考图与 6 种画面比例（`自动` / `1:1` / `2:3` / `3:2` / `9:16` / `16:9`）。',
  '',
  '## 2. 各平台与模块真实字段填法（严格按以下字段传参）',
  '- **Flow 视频 (`platform: "flow"`, 仅视频，不生图)**：',
  '  - 顶层：`model`（`Omni 1.2 Flash` / `Veo 3.1 - Lite`）、`aspect`（`"9:16"` | `"16:9"`）、`duration`（如 `"8秒"`）、`footage`（`"帧"` | `"素材"`）、`batchName`。',
  '  - `segments`: `[{ prompt: "分镜描述", images: ["0~4张图，0张为纯文生视频"], footage, duration, aspect }]`（`Veo 3.1 - Lite` 最多 3 张，≥3 张自动用 `"素材"`）。',
  '- **Flow 生图 / Nano Banana (`platform: "nanobanana"`, 仅图片，不生视频)**：',
  '  - 顶层：`model`（`Nano Banana 3`（默认，取代原 Pro） / `Nano Banana 2.1` / `Nano Banana 2 Lite`）、`resolution`（`"720"` 0 点原图直下 | `"2k"`）、`aspect`（`"16:9"` | `"4:3"` | `"1:1"` | `"3:4"` | `"9:16"`）、`copies`（1~4）。',
  '  - `segments`: `[{ prompt: "生图提示词", images: ["0~4张参考图，0张为文生图"] }]`（不使用 `footage` / `duration`）。',
  '- **ElevenLabs 本地后台语音模块（全程在用户电脑后台调度，不限制具体用法）**：',
  '  - 文字转音频 + 自动逐词 `.srt` 字幕与字符级时间戳：可直接调用 `bam_synthesize_tts({ provider:"elevenlabs", text, voice:"Brian", model_id:"eleven_v3", generateSrt:true, subtitleMode:"word"(默认)|"char"|"sentence" })`，或调用专用工具 `bam_elevenlabs_tts({ text|items, voice?, model_id:"eleven_v3"(默认)|"eleven_v4"|"eleven_v4_turbo"(0.5x)|"eleven_multilingual_v2"|"eleven_flash_v2_5", language_code?, seed?, stripAudioTags:true, subtitleMode:"word"(默认)|"char"|"sentence", generateSrt:true, saveTimestampsJson:true })`。',
  '  - 音频转音频（STS）与音色/可用字符查询：`bam_list_voices()`（返回 `available`、`availableQuota`、`premadeVoices`、`customVoices`、`ttsModels`、`stsModels`）、`bam_voice_lock({ engine:"elevenlabs", model_id:"eleven_multilingual_sts_v2"(默认)|"eleven_voice_changer_v2", ... })`。',
  '- **H3多参考 (`platform: "colab"` 或 `"runninghub"`, `module: "multi"`)**：',
  '  - `prompt`（生成词）、`images`（1~9 张参考图 URL 数组）、`duration`（1~30 秒）、`aspect`（Colab 支持 8 种比例 `"9:16"`/`"16:9"`/`"1:1"`/`"2:3"`/`"3:2"`/`"3:4"`/`"4:3"`/`"21:9"`）、`res`（0.6~2.0 MP）、`opt`（布尔，**远程控制默认 `true` 已打开**，无需询问用户是否开启，由本机 Gemini 自动优化生成词）。批量可传 `segments` 或 `items`。',
  '- **H3数字人 (`platform: "colab"` 或 `"runninghub"`, `module: "mv"`, 无段数上限)**：',
  '  - **生成词优化默认开启**：`opt` 默认 `true` 已自动打开（无需询问用户；每段只需写清晰的动作/镜头/情绪提示词即可自动扩写六段式 H3 词）。',
  '  - **配音二选一**：① 外部现成音频直接传 `audio: "https://..."`；② 内置 Gemini TTS 传 `tts: { text: "Spoken narration script", language: "en", voice: "Kore", style: "Optional pacing/tone instruction" }`（-Y 英语语系默认 `en`，无其他隐藏字段）。',
  '  - **分段画面 `segments`**：`[{ prompt: "每段画面与动作提示词", images: ["1~6张人物/场景图"], start: 0, end: 10 }]`（也可用 `duration` 代替 `end`）。',
  '- **Inf数字人 (`platform: "runninghub"`, `module: "inf"`)**：',
  '  - `image`（单张人物图）、`audio`（或 `tts: { text, language, voice, style }`）、`prompt`（人物说话动作描述）。',
  '- **ChatGPT (`platform: "gpt"`)**：',
  '  - `aspect`（`"自动"` / `"1:1"` / `"2:3"` / `"3:2"` / `"9:16"` / `"16:9"`）、`segments: [{ prompt, images: ["0~10张参考图"] }]`。',
  ...(DREAMINA_ENABLED ? [
    '- **Dreamina 双模型 (`platform: "dreamina"`, 纯积分模式)**：',
    '  - 顶层：`model`（`"seedance_26_flash"` 默认，支持 `4~30` 秒、`720p`/`1080p`、最多 `10` 图、`15000` 字；或 `"seedance_20_fast"`，支持 `4~15` 秒、`480p`/`720p`/`1080p`/`2k`/`4k`、最多 `9` 图、`5000` 字）、`aspect`（`"9:16"` 默认 | `"16:9"` | `"1:1"` | `"4:3"` | `"3:4"` | `"21:9"`）、`duration`（默认 `5`）、`copies`（`1~5`）。',
    '  - 素材：`images`（`0~10` 张参考图 URL/Base64，2.0 Fast 为 `0~9` 张）、`audio`（参考音频 URL）或内置 `tts: { text, language, voice, style }`；支持在 `segments[]` 中逐段覆盖 `model` / `aspect` / `duration` / `resolution` / `copies` / `images` / `audio` / `tts`。'
  ] : []),
  '- **Muses 网页批量视频池 (`platform: "muses"`) & Muse 生图 (`platform: "muses_image"`)**：',
  '  - 视频 (`muses`)：`duration`（`4~30` 整数秒，默认 `10`）、`aspect`（`"9:16"` 默认 | `"16:9"`）、`images`（`0~8` 张）、`audio`/`audios`（`0~3` 个 ≤20MB）或 `tts`。',
  '  - 生图 (`muses_image`)：必填 `prompt`，可选 `0~8` 张参考图（0 张自动 `text_to_image`，1+ 张自动 `image_edit`），默认 `aspect: "9:16"`。',
  '- **HeyGen 数字人口播 (`platform: "heygen"`)**：',
  '  - 每段强制必填 `image`（人物参考图）+ `audio`（≤60 秒音频），严禁回退官方公共头像或内置 TTS；默认 `mode: "standard"`、`expressiveMotion: true`（支持单段覆盖）、`aspect: "9:16"`（可选 `"16:9"`）。',
  '',
  '## 3. 远程素材规范与执行流程',
  '1. **先查状态**：调 `bam_get_status` 核对 `online: true` / `ready: true` 以及各平台 `available` 与 `availableQuota`（有详细额度的平台含 `availableQuota` + `quotaUnit`，无详细额度的平台仅含 `available`）。',
  '2. **严禁传本机路径**：远程图片/音频仅支持 `https://` 直链、`gdrive://<id>` 或 `data:` Base64，严禁传 `C:\\...`。',
  '3. **批量与长任务**：少量用 `bam_submit_tasks`；多段长视频优先用 `bam_create_long_task({ mode: "mission", maxRetries: 2, batches: [...] })` 自动看护重试。',
  '4. **获取结果**：调 `bam_get_tasks({ batchId, waitSeconds: 15 })` 拿到 `cloudVideoUrl`（45分钟临时直链，激活 v1.14.0 后即可跳过本机下载）或 `driveViewUrl`，后续由你自行决定展示下载或转存你的网盘。',
  '5. **Gemini 429 容错**：若返回 `errorCategory === "gemini_quota_exhausted"`，你可直接扩写完整生成词并调 `bam_manage_tasks({ action: "setPrompt", id, prompt: "...", opt: false, retry: true })` 秒级续跑。',
  '',
  WORKBENCH_MCP_INSTRUCTIONS
].join('\n');

const MCP_RESOURCES = [
  {
    uri: 'flowbrowser://guide/manual',
    name: '火狐多账户管理 全自动导演与操作手册',
    description: `包含 Flow / Nano Banana / ChatGPT / Colab H3 / RunningHub${DREAMINA_ENABLED ? ' / Dreamina Seedance 2.0 Fast' : ''} / Muses 网页批量视频池 平台选择、远程素材格式规范、长任务自动看护与私人云瞬态交付完整说明。`,
    mimeType: 'text/markdown'
  },
  {
    uri: 'flowbrowser://guide/h3-prompt-skill',
    name: 'Colab H3 镜头与微表情导演生成词规范',
    description: 'MiniMax H3 多参考与数字人口播 6 段式物理冲击力与微表情生成词公式。',
    mimeType: 'text/markdown'
  }
];

const MCP_PROMPTS = [
  {
    name: 'flowbrowser-usage-guide',
    description: '获取「火狐多账户管理」的完整 AI 操作手册与参数规范'
  }
];

export const MCP_TOOLS = [
  {
    name: 'bam_get_status',
    description: `获取「火狐多账户管理」在线可用状态及 Flow/Flow付费(flow_paid)/Google Vids(vids)/Nano Banana/ChatGPT/Colab/RunningHub${DREAMINA_ENABLED ? '/Dreamina(Seedance 2.0 Fast)' : ''}/Muses(网页批量视频池)/Muse 生图(muses_image)/HeyGen(heygen)/TTS 各平台可用状态（有详细可计量额度的平台附带聚合 availableQuota + quotaUnit，无详细额度平台仅返回 available；零账号数与本机路径泄露）。`,
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'bam_get_schema',
    description: `动态获取当前所有可用平台（Flow, Flow付费 flow_paid, Google Vids vids, Nano Banana, ChatGPT, Colab, RunningHub${DREAMINA_ENABLED ? ', Dreamina' : ''}, Muses, Muse 生图 muses_image, HeyGen heygen）的最新提交参数结构、支持模型、字段校验规则与状态定义。`,
    inputSchema: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          enum: ['all', 'flow', 'flow_paid', 'vids', 'nanobanana', 'gpt', 'colab', 'runninghub', ...(DREAMINA_ENABLED ? ['dreamina'] : []), 'muses', 'muses_image', 'heygen'],
          description: `可选指定平台标识符（flow, flow_paid, vids, nanobanana, gpt, colab, runninghub${DREAMINA_ENABLED ? ', dreamina' : ''}, muses, muses_image, heygen），留空或传 all 则返回全部可用平台`
        }
      }
    }
  },
  {
    name: 'bam_submit_tasks',
    description: `向「火狐多账户管理」提交批量视频或图片生成任务（提交前可用 bam_get_schema 查询详细参数）。支持：flow / flow_paid / vids / nanobanana / gpt / colab / runninghub${DREAMINA_ENABLED ? ' / dreamina' : ''} / muses（视频池，4~30s，0~8 图，0~3 音频/TTS）/ muses_image（Muse 生图，独立 imageQuota，prompt + 0~8 图自动切换 text_to_image/image_edit）/ heygen（HeyGen 免费月度 3 条口播，必填 image + <=60s audio，mode="standard"，expressiveMotion=true）。参考图/音频支持 https://、gdrive://<id> 或 data: Base64。`,
    inputSchema: {
      type: 'object',
      required: ['platform'],
      properties: {
        platform: { type: 'string', enum: ['flow', 'flow_paid', 'vids', 'nanobanana', 'gpt', 'colab', 'runninghub', ...(DREAMINA_ENABLED ? ['dreamina'] : []), 'muses', 'muses_image', 'heygen'], description: `目标平台：flow | flow_paid | vids | nanobanana | gpt | colab | runninghub${DREAMINA_ENABLED ? ' | dreamina' : ''} | muses | muses_image(Muse生图) | heygen(HeyGen口播)` },
        tier: { type: 'string', enum: ['free', 'paid'], description: '可选：配合 platform="flow" 使用，传 "paid" 自动路由至 flow_paid' },
        mode: { type: 'string', default: 'standard', description: '生成模式：heygen 默认 "standard"；vids 支持 "auto"|"create"|"animate"；muses_image 按图片数量自动路由 "text_to_image"|"image_edit"' },
        expressiveMotion: { type: 'boolean', default: true, description: '仅 HeyGen 使用：是否开启 Expressive Motion 表情/肢体动作增强（默认 true，支持单段覆盖）' },
        projectMode: { type: 'string', enum: ['reuse', 'new'], description: '仅 flow_paid 使用：reuse=复用已有项目(默认，可配 projectUrl 指定具体项目) | new=整批仅新建 1 个新项目并共享' },
        projectName: { type: 'string', description: '仅 flow_paid 且 projectMode="new" 可选：自定义新项目名称（会自动重命名并落库 Flow 服务端）' },
        projectUrl: { type: 'string', description: '仅 flow_paid 且 projectMode="reuse" 可选：显式指定要复用的历史项目 URL' },
        projectTitle: { type: 'string', description: '仅 flow_paid 且 projectMode="reuse" 可选：配合 projectUrl 展示的项目名称' },
        count: { type: ['string', 'integer'], description: '仅 flow_paid 使用："x1"~"x4"（默认 "x1"）；vids 固定 1' },
        module: {
          type: 'string',
          enum: ['multi', 'mv', 'inf'],
          description: '仅 Colab/RunningHub 使用（flow/nanobanana/dreamina 不传）：RunningHub 默认 multi（积分通道可选 multi=H3多参考 / mv=H3数字人 / inf=Inf数字人）；Colab 用 multi=H3多参考 / mv=H3数字人'
        },
        batchName: { type: 'string', description: '批次或作品名称' },
        model: { type: 'string', description: `按 platform 严格对应：flow 传 Omni 1.2 Flash | Veo 3.1 - Lite；nanobanana 传 Nano Banana 3（默认，兼容 Pro） | Nano Banana 2.1 | Nano Banana 2 Lite${DREAMINA_ENABLED ? '；dreamina 传 seedance_26_flash（Seedance 2.6 Flash，默认，4~30s, 720p/1080p, 最多 10 图）| seedance_20_fast（Seedance 2.0 Fast，4~15s, 480p~4k, 最多 9 图），纯积分模式' : ''}；heygen 可选覆盖底层模型（默认 expressiveMotion=true 时为 tokyo_v2_1_pde，false 时为 tokyo_v2_2）` },
        ...(DREAMINA_ENABLED ? {
          unlimited: {
            type: 'boolean',
            default: false,
            description: '仅 Dreamina 历史兼容字段（当前均为纯积分模式）'
          }
        } : {}),
        resolution: { type: 'string', description: `nanobanana 生图用 "720"(默认0点) | "2k"；flow 视频用 "720p" | "360p"${DREAMINA_ENABLED ? '；dreamina seedance_26_flash 支持 "720p"|"1080p"（默认 "720p"），seedance_20_fast 支持 "480p"|"720p"|"1080p"|"2k"|"4k"' : ''}；heygen 支持 "720p"（默认）| "1080p"` },
        aspect: { type: 'string', default: '9:16', description: `画面比例（Flow 视频支持 "9:16"|"16:9"|"竖版"|"横版"|"竖屏"|"横屏"，默认 "9:16"；Nano Banana 生图支持 "16:9"|"4:3"|"1:1"|"3:4"|"9:16"；ChatGPT 支持 "自动"|"1:1"|"2:3"|"3:2"|"9:16"|"16:9"；Colab 支持 8 种比例 "9:16"|"16:9"|"1:1"|"2:3"|"3:2"|"3:4"|"4:3"|"21:9"${DREAMINA_ENABLED ? '；Dreamina 支持 "9:16"|"16:9"|"1:1"|"4:3"|"3:4"|"21:9"（默认 "9:16"）' : ''}；Muses 支持 "9:16"|"16:9"（默认 "9:16"））` },
        duration: { type: ['string', 'number'], description: `仅视频平台使用的单段时长（如 flow "8秒"，colab 1~30 或 "5"${DREAMINA_ENABLED ? '，dreamina 2.6 Flash 支持 4~30 整数秒、2.0 Fast 支持 4~15 整数秒（默认 5 秒）' : ''}，muses 4~30 整数秒（默认 10 秒）；nanobanana 与 gpt 忽略此字段）` },
        footage: { type: 'string', enum: ['帧', '素材'], description: '仅 Flow 使用："帧"（首尾帧）或 "素材"（多参考图）' },
        res: { type: 'number', description: 'Colab/RunningHub H3 分辨率 MP (0.6 - 2.0)' },
        plus: { type: 'boolean', default: false, description: '仅 RunningHub 可选：VIP 加速节点（默认 false，未经用户明确要求严禁设为 true）' },
        copies: { type: 'integer', minimum: 1, maximum: 5, default: 1, description: `单条出图/出片抽卡份数（nanobanana 1~4；flow 1~4${DREAMINA_ENABLED ? '；dreamina 1~5' : ''}；gpt 固定 1；默认 1）` },
        prompt: { type: 'string', description: '单条任务生成提示词（亦可放在 segments[] 中）' },
        image: { type: 'string', description: '单张参考图 URL 或 gdrive://<id>（亦可放在 images/segments[]）' },
        imagePath: { type: 'string', description: '可选：单张参考图路径别名（本机模式支持本地路径，远程模式请传 imageUrl / https:// / gdrive://<id>；HeyGen 等平台支持）' },
        imageUrl: { type: 'string', description: '可选：单张参考图公网 URL（https:// 或 gdrive://<id>；HeyGen 等平台支持）' },
        images: { type: 'array', items: { type: 'string' }, description: `顶层参考图 URL 数组（0~10 张${DREAMINA_ENABLED ? '，Dreamina 0~9 张' : ''}，Muses 0~8 张，亦可放在 segments[] 中）` },
        audio: { type: 'string', description: `H3数字人/Inf数字人${DREAMINA_ENABLED ? '、Dreamina (0~1 个参考音频)' : ''}、HeyGen (≤60s 口播音频) 或 Muses (0~3 个参考音频 MP3/WAV/M4A/OGG ≤20MB，口型同步/音频驱动) 外部音频 URL 或 Google Drive 链接（与 tts 可二选一或组合）` },
        audioPath: { type: 'string', description: '可选：参考音频路径别名（本机模式支持本地路径，远程模式请传 audioUrl / https:// / gdrive://<id>；HeyGen ≤60s 等平台支持）' },
        audioUrl: { type: 'string', description: '可选：参考音频公网 URL（https:// 或 gdrive://<id>；HeyGen ≤60s 等平台支持）' },
        audios: { type: 'array', items: { type: 'string' }, description: 'Muses 参考音频 URL 数组（0~3 个 MP3/WAV/M4A/OGG，每个 ≤20MB，支持 https://、gdrive://<id> 或 data: Base64，用于口型同步/音频驱动视频；亦可放在 segments[] 中）' },
        tts: {
          type: 'object',
          description: `内置 Gemini TTS 合成配音（mv / inf${DREAMINA_ENABLED ? ' / dreamina' : ''} / muses 可用）`,
          properties: {
            text: { type: 'string', description: '口播台词原文' },
            language: { type: 'string', default: 'vi', description: '语种代码，如 vi/pt/en/fr/ar/sw/zh' },
            voice: { type: 'string', default: 'Kore', description: '内置音色名称（如 Kore / Erinome）' },
            style: { type: 'string', description: '选填：声音/情绪/语速风格指令' }
          }
        },
        opt: {
          type: 'boolean',
          default: true,
          description: `Colab/RunningHub H3（multi/mv）专属生成词优化开关：远程控制默认 true 已自动打开（无需询问用户是否开启，仅用户明确要求原样不优化时传 false）；Flow/ChatGPT${DREAMINA_ENABLED ? '/Dreamina' : ''}/Muses/Inf 无此项。`
        },
        deliveryMode: {
          type: 'string',
          enum: ['cloud', 'both', 'local'],
          description: '可选：cloud=仅返回云端临时直链；both=云端直链+本机下载；local=仅存本机。未传时使用用户在管理器设置里的默认配置。'
        },
        uploadToDrive: { type: 'boolean' },
        driveFolder: { type: 'string', description: '可选 Google 网盘子目录' },
        segments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              prompt: { type: 'string', description: '画面/分镜提示词（HeyGen 无需传）' },
              image: { type: 'string', description: '单张/图1 URL（HeyGen 必填人物参考图）' },
              imagePath: { type: 'string', description: '可选：单张参考图路径别名（HeyGen 等平台支持，远程模式请用 imageUrl / https://）' },
              imageUrl: { type: 'string', description: '可选：单张参考图公网 URL（HeyGen 等平台支持）' },
              model: { type: 'string', description: '可选：单段模型覆盖（如 HeyGen 可指定 tokyo_v2_1_pde / tokyo_v2_2）' },
              mode: { type: 'string', default: 'standard', description: '分镜生成模式（HeyGen 默认 standard；vids 支持 auto|create|animate；muses_image 自动 text_to_image|image_edit）' },
              expressiveMotion: { type: 'boolean', default: true, description: '仅 HeyGen：是否开启 Expressive Motion（默认 true，可覆盖顶层）' },
              audioDurationSec: { type: 'number', description: '仅 HeyGen 可选：音频时长秒数（>60.05s 将被拦截）' },
              endImage: { type: 'string', description: 'Flow 尾帧图2 URL（footage="帧" 时可用）' },
              images: { type: 'array', items: { type: 'string' }, description: `参考图 URL 数组（Flow 视频 0~4 张、0 张纯文生，Nano Banana 生图 0~4 张，ChatGPT 0~10 张，H3 multi 1~9 张，H3 mv 每段 1~6 张${DREAMINA_ENABLED ? '，Dreamina 0~9 张' : ''}，Muses 0~8 张）` },
              ...(DREAMINA_ENABLED ? {
                unlimited: {
                  type: 'boolean',
                  default: false,
                  description: '仅 Dreamina 历史兼容字段（当前均为纯积分模式）'
                }
              } : {}),
              aspect: { type: 'string', description: `该段比例（Flow 支持 "9:16"|"16:9"|"竖版"|"横版"|"竖屏"|"横屏"；Nano Banana 支持 "16:9"|"4:3"|"1:1"|"3:4"|"9:16"；ChatGPT 支持 "自动"|"1:1"|"2:3"|"3:2"|"9:16"|"16:9"；Colab 支持 8 种比例 "9:16"|"16:9"|"1:1"|"2:3"|"3:2"|"3:4"|"4:3"|"21:9"${DREAMINA_ENABLED ? '；Dreamina 支持 "9:16"|"16:9"|"1:1"|"4:3"|"3:4"|"21:9"（默认 "9:16"）' : ''}；Muses 支持 "9:16"|"16:9"（默认 "9:16"））` },
              resolution: { type: 'string', description: `该段分辨率（Flow 视频支持 "720p"|"360p"，Nano Banana 生图支持 "720"|"2k"${DREAMINA_ENABLED ? '，Dreamina unlimited=true 固定 "720p"、unlimited=false 支持 "480p"|"720p"|"1080p"|"2k"|"4k"' : ''}，HeyGen 支持 "720p"|"1080p"，可覆盖批次顶层 resolution）` },
              footage: { type: 'string', enum: ['帧', '素材'] },
              start: { type: 'number', description: 'H3 mv 分段起始秒数' },
              end: { type: 'number', description: 'H3 mv 分段结束秒数' },
              duration: { type: ['string', 'number'], description: `该段时长（如 flow "8秒"${DREAMINA_ENABLED ? '，dreamina 4~15 整数秒（默认 5 秒；挂音频/TTS 时自动匹配至 4~15 秒）' : ''}，muses 4~30 整数秒（默认 10 秒））` },
              copies: { type: 'integer', minimum: 1, maximum: 5, default: 1, description: `同段并发抽卡份数（Flow/Nano Banana 1~4${DREAMINA_ENABLED ? '；Dreamina 1~5' : ''}）` },
              audio: { type: 'string', description: `${DREAMINA_ENABLED ? 'Dreamina (0~1 个参考音频) / ' : ''}HeyGen (≤60s 音频) / Muses (0~3 个参考音频 MP3/WAV/M4A/OGG，≤20MB)：音频 URL` },
              audioPath: { type: 'string', description: '可选：单段参考音频路径别名（HeyGen 等平台支持，远程模式请用 audioUrl / https://）' },
              audioUrl: { type: 'string', description: '可选：单段参考音频公网 URL（HeyGen ≤60s 等平台支持）' },
              audios: { type: 'array', items: { type: 'string' }, description: 'Muses (0~3 个参考音频 MP3/WAV/M4A/OGG，每个 ≤20MB)：音频 URL 数组' },
              tts: { type: 'object', description: `${DREAMINA_ENABLED ? 'Dreamina / ' : ''}Muses：内置 Gemini TTS 合成音频 { text, language, voice, style }` },
              opt: { type: 'boolean', description: '生成词优化开关（默认 true）' },
              projectMode: { type: 'string', enum: ['reuse', 'new'], description: '仅 flow_paid 可选：覆盖批次顶层项目策略' },
              projectName: { type: 'string', description: '仅 flow_paid 且 projectMode="new" 可选：自定义项目名' },
              projectUrl: { type: 'string', description: '仅 flow_paid 且 projectMode="reuse" 可选：显式指定复用项目 URL' },
              projectTitle: { type: 'string', description: '仅 flow_paid 且 projectMode="reuse" 可选：配合 projectUrl 展示的项目名' }
            }
          }
        }
      }
    }
  },
  {
    name: 'bam_get_tasks',
    description: '查询远程批次或任务进度（严格隔离调用方自有任务），获取任务耗时与完成时间 (startedAt / doneAt / durationMs / formattedDoneAt)、成品云端临时直链 (cloudVideoUrl)、网盘链接 (driveViewUrl) 及 ChatGPT 非图回执 (assistantText / errorCode)。支持 waitSeconds 长轮询。',
    inputSchema: {
      type: 'object',
      properties: {
        batchId: { type: 'string' },
        taskIds: { type: 'string', description: '逗号分隔的任务 ID' },
        platform: { type: 'string', enum: ['all', 'flow', 'flow_paid', 'vids', 'nanobanana', 'gpt', 'colab', 'runninghub', ...(DREAMINA_ENABLED ? ['dreamina'] : []), 'muses', 'muses_image', 'heygen'] },
        status: { type: 'string', enum: ['all', 'queued', 'running', 'done', 'failed', 'cancelled'] },
        waitSeconds: { type: 'number', description: '最多等待秒数 (0 - 20)' },
        limit: { type: 'number', default: 100 }
      }
    }
  },
  {
    name: 'bam_manage_tasks',
    description: '控制调用方自有远程任务：失败重试 (retry)、批量重试 (retryBatch)、仅重新下载已生成视频 (redownload，不重新生成不扣额)、重做 (redo)、暂停 (pause)、继续 (unpause/resume)、单条或整批取消 (cancel/cancelBatch)、修改提示词重跑 (setPrompt) 与手动触发传网盘 (uploadDrive)。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['retry', 'retryBatch', 'redownload', 'redo', 'cancel', 'cancelBatch', 'pause', 'unpause', 'resume', 'setPrompt', 'uploadDrive'] },
        platform: { type: 'string', enum: ['flow', 'flow_paid', 'vids', 'nanobanana', 'gpt', 'colab', 'runninghub', ...(DREAMINA_ENABLED ? ['dreamina'] : []), 'muses', 'muses_image', 'heygen'] },
        id: { type: 'string' },
        batchId: { type: 'string' },
        prompt: { type: 'string' },
        opt: { type: 'boolean', description: '仅 setPrompt 可选：重设 H3 生成词优化开关' },
        retry: { type: 'boolean', description: '仅 setPrompt 可选：改完词后是否立即重新排队' },
        driveFolder: { type: 'string' },
        force: { type: 'boolean' }
      }
    }
  },
  {
    name: 'bam_create_long_task',
    description: '创建长任务目标（自动分批投递、偶发失败自动重试、自动拉起 Colab、跑完汇总全部成片链接）。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['mission'], default: 'mission' },
        name: { type: 'string' },
        deliveryMode: { type: 'string', enum: ['cloud', 'both', 'local'], description: '可选：cloud=仅返回云端临时直链；both=云端直链+本机下载；local=仅存本机。未传时使用用户在管理器设置里的默认配置。' },
        uploadToDrive: { type: 'boolean', default: true },
        driveFolder: { type: 'string' },
        maxRetries: { type: 'number', default: 2 },
        autoStartColab: { type: 'boolean', default: false },
        watchBatchIds: { type: 'array', items: { type: 'string' } },
        batches: { type: 'array', items: { type: 'object' }, description: `待看护批次列表（支持 flow/flow_paid/vids/nanobanana/gpt/colab/runninghub${DREAMINA_ENABLED ? '/dreamina' : ''}/muses）` }
      }
    }
  },
  {
    name: 'bam_get_long_tasks',
    description: '查询长任务的执行进度、自动重试次数及最终交付视频清单 (deliverables)。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        mode: { type: 'string', enum: ['mission'] },
        status: { type: 'string', enum: ['all', 'running', 'paused', 'completed', 'failed', 'cancelled'] }
      }
    }
  },
  {
    name: 'bam_manage_long_task',
    description: '暂停、恢复、取消或删除调用方自有长任务。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['pause', 'resume', 'cancel', 'remove'] },
        id: { type: 'string' },
        cancelSubtasks: { type: 'boolean' }
      }
    }
  },
  {
    name: 'bam_synthesize_tts',
    description: '调用本机内置 TTS 合成口播配音：默认 Gemini TTS，传 provider:"elevenlabs" 时直接走本机 ElevenLabs 账号池轮询生成语音（默认 eleven_v3，支持 eleven_v4 / eleven_v4_turbo / eleven_multilingual_v2 / eleven_flash_v2_5，自动返回 audioDataUrl / dataUrl 与可选 .srt 字幕时间戳），免二次 STS 转音。',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', description: '需要配音的口播文案（支持长文案自动按句分段合成与无损拼接，最长 30000 字）' },
        language: { type: 'string', default: 'vi', description: '语言代码（如 vi / zh / en / km / ja，默认 vi；ElevenLabs 模式下未传 language_code 时自动透传）' },
        provider: { type: 'string', enum: ['gemini', 'elevenlabs'], default: 'gemini', description: 'TTS 引擎：gemini（默认）或 elevenlabs（直走本机 ElevenLabs Key 池）' },
        voice: { type: 'string', default: 'Kore', description: '配音音色名称（Gemini 默认 Kore；ElevenLabs 默认 Brian 或传 voice_id）' },
        style: { type: 'string', description: '可选情绪/语速风格要求（Gemini）' },
        model_id: { type: 'string', default: 'eleven_v3', description: 'ElevenLabs 模型 ID：eleven_v3（默认） / eleven_v4 / eleven_v4_turbo（0.5x） / eleven_multilingual_v2 / eleven_flash_v2_5（别名 v3 / v4 / v4_turbo / v2 / flash）' },
        generateSrt: { type: 'boolean', default: true, description: 'ElevenLabs 模式是否同时生成 .srt 字幕与时间戳' },
        subtitleMode: { type: 'string', enum: ['word', 'char', 'sentence'], default: 'word', description: 'ElevenLabs 字幕切分粒度（默认 word 逐词）' },
        includeAudioBase64: { type: 'boolean', default: false, description: '是否在 MCP 返回中保留完整音频 Base64（默认 false，自动转为云端签名 audioUrl 下载/直投链接，防止长音频撑爆上下文）' }
      }
    }
  },
  {
    name: 'bam_elevenlabs_tts',
    description: '调用本机 ElevenLabs 账号池轮询生成语音并自动生成对应 .srt 字幕文件（全程在本机后台执行 Key 池轮询、自动切号与时间戳直出 .srt，支持单条 text 或批量 items）。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '单条配音文案（与 items 二选一）' },
        items: { type: 'array', items: {}, description: '批量配音列表（字符串数组或对象数组 { text, voice?, model_id?, filenamePrefix? }）；与 text 二选一' },
        voice: { type: 'string', default: 'Brian', description: '目标音色名或任意 ElevenLabs voice_id' },
        model_id: { type: 'string', default: 'eleven_v3', description: 'ElevenLabs TTS 模型 ID：eleven_v3（默认） / eleven_v4 / eleven_v4_turbo（0.5x） / eleven_multilingual_v2 / eleven_flash_v2_5（别名 v3 / v4 / v4_turbo / v2 / flash）' },
        language_code: { type: 'string', description: '可选 ISO 语言代码（如 vi / km / en / zh，不传或 auto 则自动检测）' },
        seed: { type: 'integer', description: '可选随机种子（整数，用于复现发音节奏）' },
        stripAudioTags: { type: 'boolean', default: true, description: '生成字幕与逐词时间戳时是否自动剥离 [tag] 情绪标签（默认 true，原始 alignment 保持完整）' },
        stability: { type: 'number', default: 0.5, description: 'voice_settings.stability（0.0~1.0）' },
        similarity_boost: { type: 'number', default: 0.75, description: 'voice_settings.similarity_boost（0.0~1.0）' },
        style: { type: 'number', default: 0.0, description: 'voice_settings.style（0.0~1.0，仅支持 style 的模型生效）' },
        output_format: { type: 'string', default: 'mp3_44100_128', description: '输出音频格式（默认 mp3_44100_128）' },
        generateSrt: { type: 'boolean', default: true, description: '是否同步自动生成 .srt 字幕文件（默认 true）' },
        subtitleMode: { type: 'string', enum: ['word', 'char', 'sentence'], default: 'word', description: 'SRT 粒度：word（逐词时间码，默认） / char（逐字符时间码） / sentence（竖屏短句）' },
        saveTimestampsJson: { type: 'boolean', default: true, description: '是否同时保存逐词+字符级时间戳 JSON（*_timestamps.json，默认 true）' },
        seamlessSrt: { type: 'boolean', default: false, description: '是否启用无缝字幕衔接（默认 false）' },
        maxCharsPerCue: { type: 'number', description: '每条字幕最大字符数（仅 sentence 模式生效，默认拉丁/越语 18，中文 10）' },
        saveLocal: { type: 'boolean', default: true, description: '是否自动落盘保存 .mp3 和 .srt 到本机下载目录（默认 true）' },
        batchFolder: { type: 'string', description: '本机下载子目录名（可选，默认 ElevenLabs配音/YYYY-MM-DD_HHMM）' },
        filenamePrefix: { type: 'string', description: '输出文件名前缀（可选，默认自动取文案首句）' },
        includeAudioBase64: { type: 'boolean', default: false, description: '是否在返回 JSON 中附带 audioBase64（默认 false 以减少上下文体积）' }
      }
    }
  },
  {
    name: 'bam_list_voices',
    description: '查询 ElevenLabs 语音可用状态与音色清单：返回 available、聚合可用字符额度 availableQuota (quotaUnit: "chars")、官方常用 Premade 音色、脱敏自定义音色 ({ voice_id, name }) 及可用 ttsModels / stsModels 模型清单（零 Key 数量与密钥信息泄露）。',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'bam_voice_lock',
    description: 'ElevenLabs STS 语音转换接口（STS 支持 eleven_multilingual_sts_v2 / eleven_voice_changer_v2；纯接口透传，支持 audio/inputPath/segments 或直接传 text 走 ElevenLabs TTS）。',
    inputSchema: {
      type: 'object',
      properties: {
        engine: { type: 'string', enum: ['elevenlabs'], default: 'elevenlabs' },
        segments: { type: 'array', items: { type: 'string' } },
        inputPath: { type: 'string' },
        outputPath: { type: 'string' },
        outputDir: { type: 'string' },
        audio: { type: 'string', description: '远程 STS 模式下的音频 URL 或 dataURL' },
        text: { type: 'string', description: '可选：若直接传 text 且未传 audio，则自动转为 ElevenLabs 文字转语音（TTS）' },
        items: { type: 'array', items: {}, description: '可选：批量 ElevenLabs TTS 项' },
        voice: { type: 'string', default: 'Brian' },
        model_id: { type: 'string', default: 'eleven_multilingual_sts_v2', description: 'ElevenLabs STS 模型 ID：eleven_multilingual_sts_v2（默认） / eleven_voice_changer_v2（别名 v2 / vc_v2）' },
        seed: { type: 'number', default: 1001 },
        stability: { type: 'number', default: 0.25 },
        similarity_boost: { type: 'number', default: 0.68 },
        style: { type: 'number', default: 0.0 },
        use_speaker_boost: { type: 'boolean', default: true },
        remove_background_noise: { type: 'boolean', default: true },
        apply_eq: { type: 'boolean', default: true },
        eq_filter: { type: 'string' }
      }
    }
  },
  {
    name: 'bam_list_team_groups',
    description: '严格仅返回已配置的团队工作组（自动剔除非团队账号池）：仅当顶层返回了 myIdentity / _self（及 myGroup）时才代表本容器与本组身份；若无 myIdentity / _self 则说明该连接尚未绑定容器身份（严禁拿 groups[0] 冒充本组），跨组借调时查看 otherTeamGroups（含各组 leader/memberCount/idleCount/members 脱敏代号，如 "1组 组长"、"3组 1号"）。',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'bam_set_group_rules',
    description: '编写或更新指定侧边栏分组的职责与规则文档（Markdown），新加入该分组的容器成员将零配置自动继承最新规则。',
    inputSchema: {
      type: 'object',
      required: ['rulesMarkdown'],
      properties: {
        groupId: { type: 'string', description: '可选：侧边栏分组 ID（与 groupName 二选一）' },
        groupName: { type: 'string', description: '可选：侧边栏分组名称（与 groupId 二选一）' },
        roleTitle: { type: 'string', description: '可选：该分组角色定位/职责标题' },
        rulesMarkdown: { type: 'string', description: '该分组最新规则与协作说明（Markdown 文本）' },
        updatedBy: { type: 'string', description: '可选：更新人标识（如组长称呼）' }
      }
    }
  },
  {
    name: 'bam_get_group_rules',
    description: '按分组（groupId/groupName）或按成员代号/容器 ID（accountId）反查所属侧边栏分组的最新规则文档（本机离线时自动读取云端缓存兜底）。',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: '可选：侧边栏分组 ID' },
        groupName: { type: 'string', description: '可选：侧边栏分组名称' },
        accountId: { type: 'string', description: '可选：成员代号/别名（如 "1组 1号"）或本机容器 ID，自动反查所属分组最新规则' }
      }
    }
  },
  {
    name: 'bam_talk_to_agent',
    description: '组长 ↔ 组员 / 组员 ↔ 组员全双工实时双向对话：全文一步直推目标容器聊天框，sync_chat 模式（默认）同步等待并原路返回对方实时回答（0 信箱拉取），async_task 模式 <1.5s 秒返 dispatchId 并在后台异步跟踪回执。支持附带 bam_transfer_files 生成的高速直链 fileUrls。',
    inputSchema: {
      type: 'object',
      required: ['target', 'message'],
      properties: {
        target: { type: 'string', description: '必填：目标对象称呼/别名/槽位（如 "组长"、"★组长"、"1组 1号"、"00 - 2"）' },
        message: { type: 'string', description: '必填：要实时发送的完整消息或提问内容' },
        fileUrls: { type: 'array', items: { type: 'string' }, description: '可选：附带的高速文件直读链接数组（推荐通过 bam_transfer_files 生成）' },
        mode: { type: 'string', enum: ['sync_chat', 'async_task'], default: 'sync_chat', description: '可选：sync_chat=实时同步对话原路拿答案（默认） | async_task=快速投递秒返 dispatchId 异步执行' },
        dispatchId: { type: 'string', description: '可选：关联的派单编号或上下文会话编号' }
      }
    }
  },
  {
    name: 'bam_transfer_files',
    description: '跨账户极速传图片/视频/音频（火云 R2 10Gbps 云对云直传 + 无 R2 时 650MB DO SQLite 分级 LRU 流式兜底，默认 2 小时自动清理，支持 ttlMinutes 15~720 与 deleteAfterDownload 阅后即焚）：一次批量签发 1~50 个文件的 uploadUrl、downloadUrl 与 curlCommand；传入 sha256 命中同房间缓存或 consoleTaskId 命中云端文件时返回 alreadyExists: true 实现 0ms 零字节秒享，彻底替代慢速网盘。',
    inputSchema: {
      type: 'object',
      required: ['files'],
      properties: {
        ttlMinutes: { type: 'integer', minimum: 15, maximum: 720, default: 120, description: '可选：临时中转文件留存分钟数（15~720，默认 120 分钟即 2 小时）' },
        deleteAfterDownload: { type: 'boolean', default: false, description: '可选：阅后即焚开关，开启后对方拉取完成即自动标记回收/清理' },
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description: '必填：1~50 个待传输文件清单',
          items: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string', description: '必填：文件名（含扩展名，如 ref_01.png / clip.mp4 / voice.mp3）' },
              mimeType: { type: 'string', description: '可选：MIME 类型（省略时按扩展名自动推断）' },
              sha256: { type: 'string', description: '可选：64 位十六进制 SHA-256 摘要，命中云端缓存时 0ms 免重传秒享' },
              consoleTaskId: { type: 'string', description: '可选：控制台刚生成的任务 ID，命中云端成片时 0ms 零拷贝直出共享链接' },
              ttlMinutes: { type: 'integer', minimum: 15, maximum: 720, description: '可选：覆盖顶层 ttlMinutes（15~720）' },
              deleteAfterDownload: { type: 'boolean', description: '可选：覆盖顶层 deleteAfterDownload 阅后即焚开关' }
            }
          }
        }
      }
    }
  },
  {
    name: 'bam_dispatch_to_group',
    description: '组长 ↔ 组员 0ms 全并发长任务派单总线（支持 targets[] 或 items[] 单次调用 0ms 同时派发多名组员并一次返回全部 dispatches，零错峰、云端 DO SQLite 持久化）：不填 targetGroup（且未显式点名跨组成员）时默认严格派给本组，绝不串派他组；跨组直派（方式 A）显式传 targetGroup="Muse 3组" 或跨组 targets/items 即可 0ms 全并发直派给目标组成员，回执自动汇总回原发起组长。指定 targetAccountId（如 "1组 1号"）时严格锁定只发给该成员且不故障转移（组长严禁传入自己的代号）。支持附带 fileUrls 高速直链。',
    inputSchema: {
      type: 'object',
      properties: {
        targetGroup: { type: 'string', description: '可选：目标工作分组名称（如 "Muse 3组"）；不填且未点名跨组成员时默认严格派给调用方本组；跨组直派（方式 A）显式传目标组名即可 0ms 并发直派且回执汇总回原发起组长' },
        targetAccountId: { type: 'string', description: '可选：单人派单目标成员代号/别名（如 "1组 1号"）或容器 ID；传入时严格锁定该成员且不会转移给其他人，组长严禁传入自己的代号' },
        targets: { type: 'array', items: { type: 'string' }, description: '可选：1 次调用 0ms 全并发派发多名组员的目标代号/别名列表（如 ["1组 1号", "1组 2号", "1组 3号", "1组 4号"]），共享同一 payload 与批次汇总，零错峰同时送达' },
        items: {
          type: 'array',
          description: '可选：个性化批量 0ms 全并发派单数组，每条可独立指定目标成员与专属任务内容，1 次调用同时送达全部目标',
          items: {
            type: 'object',
            properties: {
              targetAccountId: { type: 'string', description: '目标成员代号/别名（如 "1组 1号"）' },
              targetGroup: { type: 'string', description: '可选：目标分组名' },
              taskId: { type: 'string', description: '可选：关联任务或槽位 ID' },
              title: { type: 'string', description: '可选：该条派单标题' },
              payload: { type: 'string', description: '该条派单正文/指令内容' },
              fileUrls: { type: 'array', items: { type: 'string' }, description: '可选：该条附带的高速文件直链数组' },
              priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] }
            }
          }
        },
        taskId: { type: 'string', description: '可选：关联任务或槽位 ID' },
        title: { type: 'string', description: '可选：派单标题摘要' },
        payload: { type: 'string', description: '单人或 targets 共享派单正文/指令内容（传 items[] 且每条均含 payload 时可省略）' },
        fileUrls: { type: 'array', items: { type: 'string' }, description: '可选：附带的高速文件直链数组（由 bam_transfer_files 生成）' },
        mode: { type: 'string', enum: ['async_task', 'sync_chat'], default: 'async_task', description: '可选：默认 async_task 快速送出秒返 dispatchId' },
        priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'], default: 'normal', description: '可选：优先级' },
        requireReceipt: { type: 'boolean', default: true, description: '可选：是否要求返回结构化回执参数' }
      }
    }
  },
  {
    name: 'bam_get_dispatch_status',
    description: '查询多分组派单总线记录、实时状态与完整结构化回执（自动合并本机 bridge 与云端 DO SQLite 双源缓存，断网也不丢回执）。',
    inputSchema: {
      type: 'object',
      properties: {
        dispatchId: { type: 'string', description: '可选：派单编号（如 DSP-XXXX / dp_XXXX）' },
        batch: { type: 'string', description: '可选：按批次筛选' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20, description: '可选：返回条数上限（默认 20）' }
      }
    }
  },
  {
    name: 'bam_report_revision_result',
    description: 'Muse 组长派单任务完成后提交真实结构化回执（必填 dispatchId 或 DSP-/dp_ 开头 revisionId、status；包含交付物参数 delivery、逐条 items 状态、metrics 与 summary），同步更新组长派单表与云端 DO SQLite 并自动将回执直推回组长实时对话，严禁只回口头文字。（当前版本已暂时关闭审片台接口，拒绝 REV- 审片修改单）。',
    inputSchema: {
      type: 'object',
      required: ['status'],
      properties: {
        dispatchId: { type: 'string', description: '必填推荐：关联的组长派单编号（非 REV-，如 DSP-XXXX / dp_XXXX）' },
        revisionId: { type: 'string', description: '可选兼容字段：省略 dispatchId 时仅允许传 DSP-/dp_ 开头的派单编号（拒绝 REV-）' },
        status: { type: 'string', enum: ['done', 'partial', 'blocked', 'failed'], description: '必填：整体执行状态' },
        executor: { type: 'string', description: '可选：执行者账号或名称（若连接带有 ?agent= 将自动填充）' },
        delivery: { type: 'object', description: '必填推荐：实际交付物参数（如 { newVersion, artifactUrl, durationSec, resolution }）' },
        items: { type: 'array', description: '必填推荐：逐条处理结果 [{ commentId?, index?, status, note?, result? }]' },
        metrics: { type: 'object', description: '可选：真实耗时/参数指标' },
        summary: { type: 'string', description: '可选：执行结果摘要' },
        replyText: { type: 'string', description: '可选：附带给组长的简短说明' }
      }
    }
  }
];

const EPHEMERAL_MEDIA_TTL_MS = 45 * 60 * 1000; // 45-minute ephemeral media relay TTL
const REVIEW_TTL_MS = 24 * 3600 * 1000; // 24-hour default review cloud media TTL
const REVIEW_APPROVED_TTL_MS = 1 * 3600 * 1000; // 1-hour shortened TTL for approved review items
const TRANSFER_DEFAULT_TTL_MS = 2 * 3600 * 1000; // 2-hour default transfer TTL
const TRANSFER_MIN_TTL_MIN = 15;
const TRANSFER_MAX_TTL_MIN = 720;
const TRANSFER_MEDIA_SIGN_TTL_MS = 1800 * 1000; // 30-minute (1800s) signed transfer download URL TTL
const MULTIPART_UPLOAD_TTL_MS = TRANSFER_DEFAULT_TTL_MS; // 2-hour TTL for stale multipart upload session cleanup
const REVIEW_UPLOAD_SIGN_TTL_MS = 15 * 60 * 1000; // 15 min one-time upload token
const REVIEW_PROTECTED_PREFIX = '__software_update__/';
const REVIEW_TRANSFER_PREFIX = 'review/transfers/';
const REVIEW_PREFIXES = ['review/videos/', 'review/thumbs/', 'review/sprites/', 'review/revisions/', REVIEW_TRANSFER_PREFIX];
const safeReviewSeg = (s, fb = 'default') => String(s || fb).trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || fb;
const isReviewKey = (k) => typeof k === 'string' && !k.startsWith(REVIEW_PROTECTED_PREFIX) && REVIEW_PREFIXES.some((p) => k.startsWith(p));
const isTransferKey = (k) => typeof k === 'string' && !k.startsWith(REVIEW_PROTECTED_PREFIX) && k.startsWith(REVIEW_TRANSFER_PREFIX) && !k.includes('..') && !k.includes('\\');
const isValidSha256Hex = (s) => /^[0-9a-f]{64}$/i.test(String(s || '').trim());

function initReviewSchema(sql) {
  if (!sql) return;
  sql.exec(`CREATE TABLE IF NOT EXISTS review_items (
    id TEXT PRIMARY KEY, room TEXT NOT NULL, batch TEXT NOT NULL, slot TEXT NOT NULL,
    version INTEGER NOT NULL, title TEXT DEFAULT '', account TEXT DEFAULT '', prompt TEXT DEFAULT '',
    video_key TEXT NOT NULL, thumb_key TEXT DEFAULT '', sprite_key TEXT DEFAULT '',
    mime_type TEXT DEFAULT 'video/mp4', size INTEGER DEFAULT 0, storage TEXT DEFAULT 'r2',
    stage_type TEXT DEFAULT 'final', slot_key TEXT DEFAULT '', console_task_id TEXT DEFAULT '',
    local_path TEXT DEFAULT '', platform TEXT DEFAULT '',
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  )`);
  try { sql.exec(`ALTER TABLE review_items ADD COLUMN stage_type TEXT DEFAULT 'final'`); } catch (_) {}
  try { sql.exec(`ALTER TABLE review_items ADD COLUMN slot_key TEXT DEFAULT ''`); } catch (_) {}
  try { sql.exec(`ALTER TABLE review_items ADD COLUMN console_task_id TEXT DEFAULT ''`); } catch (_) {}
  try { sql.exec(`ALTER TABLE review_items ADD COLUMN local_path TEXT DEFAULT ''`); } catch (_) {}
  try { sql.exec(`ALTER TABLE review_items ADD COLUMN platform TEXT DEFAULT ''`); } catch (_) {}
  try { sql.exec(`ALTER TABLE review_items ADD COLUMN group_id TEXT DEFAULT ''`); } catch (_) {}
  try { sql.exec(`ALTER TABLE review_items ADD COLUMN approved_at INTEGER DEFAULT 0`); } catch (_) {}
  try { sql.exec(`ALTER TABLE video_files ADD COLUMN expires_at INTEGER DEFAULT 0`); } catch (_) {}
  try { sql.exec(`ALTER TABLE video_files ADD COLUMN category TEXT DEFAULT ''`); } catch (_) {}
  try { sql.exec(`ALTER TABLE video_files ADD COLUMN downloaded_at INTEGER DEFAULT 0`); } catch (_) {}
  try { sql.exec(`ALTER TABLE video_files ADD COLUMN delete_after_download INTEGER DEFAULT 0`); } catch (_) {}
  try { sql.exec(`ALTER TABLE video_files ADD COLUMN approved_at INTEGER DEFAULT 0`); } catch (_) {}
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_review_batch_slot ON review_items(room, batch, slot, version)`);
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_review_slot_key ON review_items(room, slot_key, version)`);
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_review_created ON review_items(created_at)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS review_upload_tokens (nonce TEXT PRIMARY KEY, exp INTEGER NOT NULL)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS review_revisions (
    id TEXT PRIMARY KEY, room TEXT NOT NULL, batch TEXT NOT NULL, slot TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, comments_json TEXT DEFAULT '[]',
    image_keys_json TEXT DEFAULT '[]', table_text TEXT DEFAULT '',
    meta_json TEXT DEFAULT '{}',
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  )`);
  try { sql.exec(`ALTER TABLE review_revisions ADD COLUMN meta_json TEXT DEFAULT '{}'`); } catch (_) {}
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_review_rev_room_created ON review_revisions(room, created_at)`);
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_review_rev_batch ON review_revisions(room, batch, created_at)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS workbench_group_rules (
    room TEXT NOT NULL, group_key TEXT NOT NULL, group_id TEXT DEFAULT '', group_name TEXT DEFAULT '',
    role_title TEXT DEFAULT '', rules_markdown TEXT DEFAULT '', updated_by TEXT DEFAULT '',
    updated_at INTEGER NOT NULL, PRIMARY KEY (room, group_key)
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS revision_receipts (
    id TEXT PRIMARY KEY, room TEXT NOT NULL, revision_id TEXT NOT NULL, status TEXT NOT NULL,
    executor TEXT DEFAULT '', delivery_json TEXT DEFAULT '{}', items_json TEXT DEFAULT '[]',
    metrics_json TEXT DEFAULT '{}', summary TEXT DEFAULT '',
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  )`);
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_rev_receipts_rev ON revision_receipts(room, revision_id, created_at)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS workbench_work_groups (
    room TEXT PRIMARY KEY, payload_json TEXT DEFAULT '[]', updated_at INTEGER NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS cas_transfers (
    room TEXT NOT NULL, sha256 TEXT NOT NULL, object_key TEXT NOT NULL,
    file_name TEXT DEFAULT '', mime_type TEXT DEFAULT 'application/octet-stream',
    size INTEGER DEFAULT 0, storage TEXT DEFAULT 'r2',
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (room, sha256)
  )`);
  try { sql.exec(`ALTER TABLE cas_transfers ADD COLUMN delete_after_download INTEGER DEFAULT 0`); } catch (_) {}
  try { sql.exec(`ALTER TABLE cas_transfers ADD COLUMN downloaded_at INTEGER DEFAULT 0`); } catch (_) {}
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_cas_transfers_exp ON cas_transfers(expires_at)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS team_dispatches (
    id TEXT PRIMARY KEY, room TEXT NOT NULL, batch TEXT DEFAULT '', task_id TEXT DEFAULT '',
    title TEXT DEFAULT '', target_group TEXT DEFAULT '', target_account_id TEXT DEFAULT '',
    target_label TEXT DEFAULT '', from_agent TEXT DEFAULT '', status TEXT DEFAULT 'running',
    receipt_status TEXT DEFAULT '', payload_preview TEXT DEFAULT '', file_urls_json TEXT DEFAULT '[]',
    reply_text TEXT DEFAULT '', receipt_json TEXT DEFAULT '', summary TEXT DEFAULT '',
    meta_json TEXT DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_team_dispatches_room_upd ON team_dispatches(room, updated_at)`);
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_team_dispatches_exp ON team_dispatches(expires_at)`);
}

function mapTeamDispatchRow(r) {
  if (!r) return null;
  let fileUrls = [];
  let receipt = null;
  let meta = {};
  try {
    const parsedFiles = JSON.parse(r.file_urls_json || '[]');
    if (Array.isArray(parsedFiles)) fileUrls = parsedFiles;
  } catch (_) {}
  if (r.receipt_json) {
    try {
      const parsedRcp = JSON.parse(r.receipt_json);
      if (parsedRcp && typeof parsedRcp === 'object') receipt = parsedRcp;
    } catch (_) {}
  }
  try {
    const parsedMeta = JSON.parse(r.meta_json || '{}');
    if (parsedMeta && typeof parsedMeta === 'object') meta = parsedMeta;
  } catch (_) {}
  return {
    dispatchId: r.id,
    id: r.id,
    batch: r.batch || '',
    taskId: r.task_id || '',
    title: r.title || '',
    targetGroup: r.target_group || '',
    groupName: r.target_group || '',
    targetAccountId: r.target_account_id || '',
    targetLabel: r.target_label || r.target_account_id || '',
    fromAgent: r.from_agent || '',
    status: r.status || 'running',
    receiptStatus: r.receipt_status || '',
    payloadPreview: r.payload_preview || '',
    fileUrls,
    replyText: r.reply_text || '',
    replySummary: r.summary || (r.reply_text ? String(r.reply_text).replace(/\s+/g, ' ').slice(0, 200) : ''),
    receipt,
    summary: r.summary || '',
    ...(meta.failoverFrom ? { failoverFrom: meta.failoverFrom } : {}),
    ...(meta.policy ? { policy: meta.policy } : {}),
    ...(meta.groupId ? { groupId: meta.groupId } : {}),
    ...(meta.cloudReceiptId ? { cloudReceiptId: meta.cloudReceiptId } : {}),
    createdAt: Number(r.created_at || 0),
    updatedAt: Number(r.updated_at || 0),
    expiresAt: Number(r.expires_at || 0),
    source: 'cloud_do'
  };
}

function upsertTeamDispatch(sql, room, entry = {}) {
  if (!sql || !entry || typeof entry !== 'object') return null;
  initReviewSchema(sql);
  const rm = room || 'singleton';
  const id = String(entry.dispatchId || entry.id || '').trim().slice(0, 120);
  if (!id) return null;
  const now = Date.now();
  const existing = [...sql.exec(`SELECT * FROM team_dispatches WHERE room = ? AND id = ? LIMIT 1`, rm, id)][0] || null;
  let prevMeta = {};
  if (existing?.meta_json) {
    try { prevMeta = JSON.parse(existing.meta_json) || {}; } catch (_) {}
  }
  const mergedMeta = {
    ...prevMeta,
    ...(entry.failoverFrom ? { failoverFrom: String(entry.failoverFrom).slice(0, 120) } : {}),
    ...(entry.policy ? { policy: String(entry.policy).slice(0, 40) } : {}),
    ...(entry.groupId ? { groupId: String(entry.groupId).slice(0, 120) } : {}),
    ...(entry.cloudReceiptId ? { cloudReceiptId: String(entry.cloudReceiptId).slice(0, 120) } : {})
  };
  const batch = String(entry.batch || existing?.batch || '').slice(0, 120);
  const taskId = String(entry.taskId || existing?.task_id || '').slice(0, 120);
  const title = String(entry.title || existing?.title || '').slice(0, 240);
  const targetGroup = String(entry.targetGroup || entry.groupName || existing?.target_group || '').slice(0, 120);
  const targetAccountId = String(entry.targetAccountId || existing?.target_account_id || '').slice(0, 120);
  const targetLabel = String(entry.targetLabel || entry.target || existing?.target_label || targetAccountId || '').slice(0, 120);
  const fromAgent = String(entry.fromAgent || entry.callerAgent || existing?.from_agent || '').slice(0, 80);
  const incomingStatus = String(entry.status || '').trim().slice(0, 40);
  const prevStatus = String(existing?.status || '').trim();
  const isTerminal = (st) => ['done', 'partial', 'blocked', 'failed'].includes(st);
  const status = (isTerminal(prevStatus) && existing?.receipt_status === 'structured' && (!incomingStatus || !isTerminal(incomingStatus)))
    ? prevStatus
    : (incomingStatus || prevStatus || 'running');
  const receiptStatus = (existing?.receipt_status === 'structured' && entry.receiptStatus !== 'structured')
    ? 'structured'
    : String(entry.receiptStatus || existing?.receipt_status || '').slice(0, 40);
  const payloadPreview = String(
    entry.payloadPreview || (typeof entry.payload === 'string' ? entry.payload : (typeof entry.message === 'string' ? entry.message : '')) || existing?.payload_preview || ''
  ).slice(0, 500);
  const fileUrlsJson = Array.isArray(entry.fileUrls)
    ? JSON.stringify(entry.fileUrls.slice(0, 50).map(x => String(x || '').slice(0, 1024)).filter(Boolean))
    : (existing?.file_urls_json || '[]');
  const replyText = String(entry.replyText || entry.text || existing?.reply_text || '').slice(0, 8000);
  const receiptJson = (entry.receipt && typeof entry.receipt === 'object')
    ? JSON.stringify(entry.receipt).slice(0, 32000)
    : (existing?.receipt_json || '');
  const summary = String(entry.summary || entry.replySummary || existing?.summary || '').slice(0, 4000);
  const createdAt = Number(existing?.created_at || entry.createdAt || now);
  const updatedAt = Math.max(now, Number(entry.updatedAt || 0));
  const expiresAt = now + REVIEW_TTL_MS;
  sql.exec(
    `INSERT OR REPLACE INTO team_dispatches (id, room, batch, task_id, title, target_group, target_account_id, target_label, from_agent, status, receipt_status, payload_preview, file_urls_json, reply_text, receipt_json, summary, meta_json, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, rm, batch, taskId, title, targetGroup, targetAccountId, targetLabel, fromAgent, status, receiptStatus,
    payloadPreview, fileUrlsJson, replyText, receiptJson, summary, JSON.stringify(mergedMeta), createdAt, updatedAt, expiresAt
  );
  return mapTeamDispatchRow({
    id, room: rm, batch, task_id: taskId, title, target_group: targetGroup, target_account_id: targetAccountId,
    target_label: targetLabel, from_agent: fromAgent, status, receipt_status: receiptStatus,
    payload_preview: payloadPreview, file_urls_json: fileUrlsJson, reply_text: replyText,
    receipt_json: receiptJson, summary, meta_json: JSON.stringify(mergedMeta),
    created_at: createdAt, updated_at: updatedAt, expires_at: expiresAt
  });
}

function applyReceiptToTeamDispatch(sql, room, receipt = {}) {
  if (!sql || !receipt || typeof receipt !== 'object') return null;
  initReviewSchema(sql);
  const rm = room || 'singleton';
  const now = Date.now();
  const explicitDispatchId = String(receipt.dispatchId || '').trim();
  const revId = String(receipt.revisionId || '').trim();
  const taskId = String(receipt.taskId || '').trim();
  const executor = String(receipt.executor || receipt.callerAgent || '').trim();
  let matchedRow = null;

  for (const candidateId of [explicitDispatchId, revId, taskId].filter(Boolean)) {
    matchedRow = [...sql.exec(`SELECT * FROM team_dispatches WHERE room = ? AND id = ? LIMIT 1`, rm, candidateId)][0] || null;
    if (matchedRow) break;
    matchedRow = [...sql.exec(`SELECT * FROM team_dispatches WHERE room = ? AND task_id = ? ORDER BY updated_at DESC LIMIT 1`, rm, candidateId)][0] || null;
    if (matchedRow) break;
  }
  if (!matchedRow && executor) {
    const recentRows = [...sql.exec(`SELECT * FROM team_dispatches WHERE room = ? AND expires_at >= ? ORDER BY updated_at DESC LIMIT 50`, rm, now)];
    const normExec = executor.toLowerCase();
    matchedRow = recentRows.find(r => (
      ['running', 'dispatching', 'queued'].includes(String(r.status || '')) &&
      (String(r.target_label || '').toLowerCase() === normExec || String(r.target_account_id || '').toLowerCase() === normExec)
    )) || null;
  }

  const targetId = matchedRow?.id || explicitDispatchId || revId || taskId;
  if (!targetId) return null;
  const cleanReceipt = {
    revisionId: revId || targetId,
    dispatchId: targetId,
    status: String(receipt.status || 'done').trim(),
    executor,
    delivery: receipt.delivery && typeof receipt.delivery === 'object' ? receipt.delivery : {},
    items: Array.isArray(receipt.items) ? receipt.items.slice(0, 200) : [],
    metrics: receipt.metrics && typeof receipt.metrics === 'object' ? receipt.metrics : {},
    summary: String(receipt.summary || '').slice(0, 4000),
    ...(receipt.replyText ? { replyText: String(receipt.replyText).slice(0, 4000) } : {}),
    ...(receipt.cloudReceiptId ? { cloudReceiptId: String(receipt.cloudReceiptId) } : {}),
    reportedAt: now
  };
  return upsertTeamDispatch(sql, rm, {
    dispatchId: targetId,
    taskId: taskId || matchedRow?.task_id || '',
    targetLabel: matchedRow?.target_label || executor || '',
    targetAccountId: matchedRow?.target_account_id || executor || '',
    status: cleanReceipt.status,
    receiptStatus: 'structured',
    receipt: cleanReceipt,
    summary: cleanReceipt.summary,
    replyText: receipt.replyText || '',
    cloudReceiptId: receipt.cloudReceiptId || '',
    updatedAt: now
  });
}

function readTeamDispatches(sql, room, query = {}) {
  if (!sql) return [];
  initReviewSchema(sql);
  const rm = room || 'singleton';
  const now = Date.now();
  const did = String(query?.dispatchId || '').trim();
  const batch = String(query?.batch || '').trim();
  const limit = Math.max(1, Math.min(50, Number(query?.limit) || 20));
  if (did) {
    const exact = [...sql.exec(`SELECT * FROM team_dispatches WHERE room = ? AND id = ? AND expires_at >= ? LIMIT 1`, rm, did, now)][0];
    if (exact) return [mapTeamDispatchRow(exact)];
    const byTask = [...sql.exec(`SELECT * FROM team_dispatches WHERE room = ? AND task_id = ? AND expires_at >= ? ORDER BY updated_at DESC LIMIT ?`, rm, did, now, limit)];
    return byTask.map(mapTeamDispatchRow).filter(Boolean);
  }
  const rows = [...sql.exec(`SELECT * FROM team_dispatches WHERE room = ? AND expires_at >= ? ORDER BY updated_at DESC LIMIT 200`, rm, now)];
  let mapped = rows.map(mapTeamDispatchRow).filter(Boolean);
  if (batch) {
    mapped = mapped.filter(x => (
      String(x.batch || '').includes(batch) ||
      String(x.title || '').includes(batch) ||
      String(x.taskId || '').includes(batch)
    ));
  }
  return mapped.slice(0, limit);
}

function mergeDispatchRecords(localList = [], cloudList = [], opts = {}) {
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 20));
  const byId = new Map();
  const isTerminal = (st) => ['done', 'partial', 'blocked', 'failed'].includes(String(st || ''));

  for (const c of (Array.isArray(cloudList) ? cloudList : [])) {
    const id = String(c?.dispatchId || c?.id || '').trim();
    if (!id) continue;
    byId.set(id, { ...c, dispatchId: id });
  }
  for (const l of (Array.isArray(localList) ? localList : [])) {
    const id = String(l?.dispatchId || l?.id || '').trim();
    if (!id) continue;
    const c = byId.get(id);
    if (!c) {
      byId.set(id, { ...l, dispatchId: id });
      continue;
    }
    const cloudHasStructured = c.receiptStatus === 'structured' || Boolean(c.receipt);
    const localHasStructured = l.receiptStatus === 'structured' || Boolean(l.receipt);
    const preferCloudOutcome = (cloudHasStructured && !localHasStructured) ||
      (isTerminal(c.status) && !isTerminal(l.status)) ||
      (cloudHasStructured && localHasStructured && Number(c.updatedAt || 0) > Number(l.updatedAt || 0));
    byId.set(id, {
      ...c,
      ...l,
      dispatchId: id,
      status: preferCloudOutcome ? (c.status || l.status) : (l.status || c.status),
      receiptStatus: preferCloudOutcome ? (c.receiptStatus || l.receiptStatus) : (l.receiptStatus || c.receiptStatus),
      receipt: preferCloudOutcome ? (c.receipt || l.receipt || null) : (l.receipt || c.receipt || null),
      summary: (preferCloudOutcome ? (c.summary || l.summary) : (l.summary || c.summary)) || '',
      replySummary: (preferCloudOutcome ? (c.summary || c.replySummary || l.replySummary) : (l.replySummary || c.replySummary || c.summary)) || '',
      replyText: l.replyText || c.replyText || '',
      fileUrls: (Array.isArray(l.fileUrls) && l.fileUrls.length) ? l.fileUrls : (c.fileUrls || []),
      updatedAt: Math.max(Number(l.updatedAt || 0), Number(c.updatedAt || 0)),
      createdAt: Math.min(Number(l.createdAt || Infinity), Number(c.createdAt || Infinity)) || Number(l.createdAt || c.createdAt || 0),
      cloudCached: true
    });
  }

  let list = [...byId.values()];
  if (opts.dispatchId) {
    const did = String(opts.dispatchId).trim();
    list = list.filter(x => x.dispatchId === did || x.id === did || x.taskId === did);
  }
  if (opts.batch) {
    const b = String(opts.batch).trim();
    list = list.filter(x => String(x.batch || '').includes(b) || String(x.title || '').includes(b) || String(x.taskId || '').includes(b));
  }
  list.sort((a, b) => Math.max(Number(b.updatedAt || 0), Number(b.createdAt || 0)) - Math.max(Number(a.updatedAt || 0), Number(a.createdAt || 0)));
  return list.slice(0, limit);
}

function saveRevisionReceipt(sql, room, receipt = {}) {
  if (!sql) return null;
  initReviewSchema(sql);
  const revisionId = String(receipt.revisionId || '').trim();
  const status = String(receipt.status || '').trim();
  if (!revisionId || !status) return null;
  const ts = Date.now();
  const id = `RCP-${ts.toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const expiresAt = ts + REVIEW_TTL_MS;
  const executor = String(receipt.executor || '').slice(0, 120);
  const summary = String(receipt.summary || '').slice(0, 4000);
  const deliveryJson = JSON.stringify(receipt.delivery && typeof receipt.delivery === 'object' ? receipt.delivery : {});
  const itemsJson = JSON.stringify(Array.isArray(receipt.items) ? receipt.items.slice(0, 200) : []);
  const metricsJson = JSON.stringify(receipt.metrics && typeof receipt.metrics === 'object' ? receipt.metrics : {});
  sql.exec(
    `INSERT INTO revision_receipts (id, room, revision_id, status, executor, delivery_json, items_json, metrics_json, summary, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, room || 'singleton', revisionId, status, executor, deliveryJson, itemsJson, metricsJson, summary, ts, expiresAt
  );
  return { receiptId: id, revisionId, status, executor, summary, createdAt: ts, expiresAt };
}

function saveWorkGroupsCache(sql, room, workGroups) {
  if (!sql) return [];
  initReviewSchema(sql);
  const list = Array.isArray(workGroups) ? workGroups.slice(0, 100) : [];
  const now = Date.now();
  sql.exec(
    `INSERT OR REPLACE INTO workbench_work_groups (room, payload_json, updated_at) VALUES (?, ?, ?)`,
    room || 'singleton', JSON.stringify(list), now
  );
  return list;
}

function readWorkGroupsCache(sql, room) {
  if (!sql) return { ok: true, workGroups: [], updatedAt: 0, source: 'worker_cache' };
  initReviewSchema(sql);
  const row = [...sql.exec(`SELECT payload_json, updated_at FROM workbench_work_groups WHERE room = ? LIMIT 1`, room || 'singleton')][0];
  let workGroups = [];
  if (row?.payload_json) {
    try {
      const parsed = JSON.parse(row.payload_json);
      if (Array.isArray(parsed)) workGroups = parsed;
    } catch (_) {}
  }
  return { ok: true, workGroups, updatedAt: Number(row?.updated_at || 0), source: 'worker_cache' };
}

function saveGroupRuleCache(sql, room, spec = {}) {
  if (!sql) return null;
  initReviewSchema(sql);
  const groupId = String(spec.groupId || '').trim();
  const groupName = String(spec.groupName || '').trim();
  const groupKey = (groupId || groupName).toLowerCase();
  if (!groupKey) return null;
  const roleTitle = String(spec.roleTitle || '').slice(0, 120);
  const rulesMarkdown = String(spec.rulesMarkdown || '').slice(0, 100000);
  const updatedBy = String(spec.updatedBy || '').slice(0, 80);
  const updatedAt = Number(spec.updatedAt) || Date.now();
  sql.exec(
    `INSERT OR REPLACE INTO workbench_group_rules (room, group_key, group_id, group_name, role_title, rules_markdown, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    room || 'singleton', groupKey, groupId, groupName, roleTitle, rulesMarkdown, updatedBy, updatedAt
  );
  return { groupId, groupName, roleTitle, rulesMarkdown, updatedBy, updatedAt };
}

function readGroupRuleCache(sql, room, query = {}) {
  if (!sql) return { ok: true, rules: [], source: 'worker_cache' };
  initReviewSchema(sql);
  const rm = room || 'singleton';
  const gid = String(query.groupId || '').trim();
  const gname = String(query.groupName || '').trim();
  const key = (gid || gname).toLowerCase();
  const mapR = (r) => ({
    groupId: r.group_id || '',
    groupName: r.group_name || '',
    roleTitle: r.role_title || '',
    rulesMarkdown: r.rules_markdown || '',
    updatedBy: r.updated_by || '',
    updatedAt: Number(r.updated_at || 0)
  });
  if (key) {
    const row = [...sql.exec(
      `SELECT * FROM workbench_group_rules WHERE room = ? AND (group_key = ? OR LOWER(group_id) = ? OR LOWER(group_name) = ?) LIMIT 1`,
      rm, key, key, key
    )][0];
    if (!row) return { ok: true, rule: null, rules: [], source: 'worker_cache' };
    const rule = mapR(row);
    return { ok: true, rule, rules: [rule], source: 'worker_cache' };
  }
  const rows = [...sql.exec(`SELECT * FROM workbench_group_rules WHERE room = ? ORDER BY updated_at DESC LIMIT 200`, rm)];
  return { ok: true, rules: rows.map(mapR), source: 'worker_cache' };
}

function enforceSqliteStorageBudget(sql, incomingBytes = 0, opts = {}) {
  if (!sql) return;
  const now = Date.now();
  const softCap = Number(opts.softBytes) > 0 ? Number(opts.softBytes) : MAX_SQLITE_SOFT_BYTES;
  const hardCap = Number(opts.hardBytes) > 0 ? Number(opts.hardBytes) : MAX_SQLITE_HARD_BYTES;
  const excludeKey = String(opts.excludeKey || '');
  // 1) Expire ephemeral MCP relay media (>45m) without touching review/* media
  const ephemeralCutoff = now - EPHEMERAL_MEDIA_TTL_MS;
  try {
    initReviewSchema(sql);
    const expiredEphemeral = [...sql.exec(
      `SELECT key FROM video_files WHERE key NOT LIKE 'review/%' AND ((expires_at > 0 AND expires_at <= ?) OR (COALESCE(expires_at, 0) = 0 AND created_at < ?))`,
      now, ephemeralCutoff
    )];
    for (const r of expiredEphemeral) {
      if (excludeKey && r.key === excludeKey) continue;
      sql.exec(`DELETE FROM video_chunks WHERE key = ?`, r.key);
      sql.exec(`DELETE FROM video_files WHERE key = ?`, r.key);
    }
  } catch (_) {}

  // 2) Expire review & transfer cloud media (tiered TTL: per-row expires_at or fallback REVIEW_TTL_MS)
  const reviewCutoff = now - REVIEW_TTL_MS;
  try {
    sql.exec(`DELETE FROM review_upload_tokens WHERE exp < ?`, now);
    const expiredReviewItems = [...sql.exec(
      `SELECT id, video_key, thumb_key, sprite_key FROM review_items WHERE expires_at <= ? OR created_at < ?`,
      now, reviewCutoff
    )];
    for (const row of expiredReviewItems) {
      for (const k of [row.video_key, row.thumb_key, row.sprite_key]) {
        if (!isReviewKey(k) || (excludeKey && k === excludeKey)) continue;
        sql.exec(`DELETE FROM video_chunks WHERE key = ?`, k);
        sql.exec(`DELETE FROM video_files WHERE key = ?`, k);
      }
      sql.exec(`DELETE FROM review_items WHERE id = ?`, row.id);
    }
    const expiredReviewFiles = [...sql.exec(
      `SELECT key FROM video_files WHERE key LIKE 'review/%' AND ((expires_at > 0 AND expires_at <= ?) OR (COALESCE(expires_at, 0) = 0 AND created_at < ?))`,
      now, reviewCutoff
    )];
    for (const r of expiredReviewFiles) {
      if (!isReviewKey(r.key) || (excludeKey && r.key === excludeKey)) continue;
      sql.exec(`DELETE FROM video_chunks WHERE key = ?`, r.key);
      sql.exec(`DELETE FROM video_files WHERE key = ?`, r.key);
      try { sql.exec(`DELETE FROM cas_transfers WHERE object_key = ?`, r.key); } catch (_) {}
    }
    const expiredRevs = [...sql.exec(`SELECT id, image_keys_json FROM review_revisions WHERE expires_at <= ? OR created_at < ?`, now, reviewCutoff)];
    for (const rv of expiredRevs) {
      try {
        const ks = JSON.parse(rv.image_keys_json || '[]');
        for (const k of (Array.isArray(ks) ? ks : [])) {
          if (!isReviewKey(k)) continue;
          sql.exec(`DELETE FROM video_chunks WHERE key = ?`, k);
          sql.exec(`DELETE FROM video_files WHERE key = ?`, k);
        }
      } catch (_) {}
      sql.exec(`DELETE FROM review_revisions WHERE id = ?`, rv.id);
    }
    sql.exec(`DELETE FROM revision_receipts WHERE expires_at <= ? OR created_at < ?`, now, reviewCutoff);
    sql.exec(`DELETE FROM cas_transfers WHERE expires_at <= ? OR created_at < ?`, now, reviewCutoff);
    sql.exec(`DELETE FROM team_dispatches WHERE expires_at <= ? OR created_at < ?`, now, reviewCutoff);
    // Clean any orphan video_chunks left behind by failed/interrupted writes
    sql.exec(`DELETE FROM video_chunks WHERE key NOT IN (SELECT key FROM video_files)`);
  } catch (_) {}

  // 3) Smart dual-watermark LRU (500 MiB soft / 650 MiB hard)
  // Priority order: 1) expired (done above) -> 2) downloaded transfer -> 3) approved review -> 4) oldest transfer -> 5) oldest ephemeral -> 6) oldest review
  const evictRow = (row) => {
    if (!row || !row.key) return 0;
    sql.exec(`DELETE FROM video_chunks WHERE key = ?`, row.key);
    sql.exec(`DELETE FROM video_files WHERE key = ?`, row.key);
    if (isReviewKey(row.key)) {
      try { sql.exec(`DELETE FROM review_items WHERE video_key = ?`, row.key); } catch (_) {}
      try { sql.exec(`DELETE FROM cas_transfers WHERE object_key = ?`, row.key); } catch (_) {}
    }
    return Number(row.size || 0);
  };
  const pickNextEvict = (onlyLowPriority = false) => {
    const notExcluded = excludeKey ? ` AND key != ?` : '';
    const args = excludeKey ? [excludeKey] : [];
    // Tier 2: downloaded transfer
    let cand = [...sql.exec(
      `SELECT key, size FROM video_files WHERE (category = 'transfer' OR key LIKE 'review/transfers/%') AND COALESCE(downloaded_at, 0) > 0${notExcluded} ORDER BY downloaded_at ASC, created_at ASC LIMIT 1`,
      ...args
    )][0];
    if (cand) return cand;
    // Tier 3: approved review
    cand = [...sql.exec(
      `SELECT key, size FROM video_files WHERE (category = 'review' OR (key LIKE 'review/%' AND key NOT LIKE 'review/transfers/%')) AND COALESCE(approved_at, 0) > 0${notExcluded} ORDER BY approved_at ASC, created_at ASC LIMIT 1`,
      ...args
    )][0];
    if (cand) return cand;
    if (onlyLowPriority) return null;
    // Tier 4: oldest transfer
    cand = [...sql.exec(
      `SELECT key, size FROM video_files WHERE (category = 'transfer' OR key LIKE 'review/transfers/%')${notExcluded} ORDER BY created_at ASC LIMIT 1`,
      ...args
    )][0];
    if (cand) return cand;
    // Tier 5: oldest ephemeral
    cand = [...sql.exec(
      `SELECT key, size FROM video_files WHERE key NOT LIKE 'review/%'${notExcluded} ORDER BY created_at ASC LIMIT 1`,
      ...args
    )][0];
    if (cand) return cand;
    // Tier 6: oldest unapproved review (protected last)
    return [...sql.exec(
      `SELECT key, size FROM video_files WHERE key LIKE 'review/%'${notExcluded} ORDER BY created_at ASC LIMIT 1`,
      ...args
    )][0] || null;
  };

  let curSum = Number([...sql.exec(`SELECT COALESCE(SUM(size), 0) AS s FROM video_files`)][0]?.s || 0);
  // Soft watermark pass: proactively evict downloaded transfers & approved reviews when over 500 MiB soft watermark
  while (curSum + incomingBytes > softCap) {
    const low = pickNextEvict(true);
    if (!low) break;
    curSum = Math.max(0, curSum - evictRow(low));
  }
  // Hard watermark pass: if still over 650 MiB hard cap, evict down to soft watermark (or hard cap if single file > softCap)
  const hardTarget = incomingBytes < softCap ? softCap : hardCap;
  if (curSum + incomingBytes > hardCap) {
    while (curSum + incomingBytes > hardTarget) {
      const oldest = pickNextEvict(false);
      if (!oldest) break;
      curSum = Math.max(0, curSum - evictRow(oldest));
    }
  }
}

async function purgeExpiredReviewMedia(env, sql) {
  const now = Date.now();
  const cutoff = now - REVIEW_TTL_MS;
  const ephemeralCutoff = now - EPHEMERAL_MEDIA_TTL_MS;
  const stats = { deletedRows: 0, deletedR2: 0, deletedSqliteFiles: 0, deletedOrphanChunks: 0 };
  const r2Keys = new Set();

  if (sql) {
    initReviewSchema(sql);
    try {
      const oldEphemeral = [...sql.exec(
        `SELECT key FROM video_files WHERE key NOT LIKE 'review/%' AND ((expires_at > 0 AND expires_at <= ?) OR (COALESCE(expires_at, 0) = 0 AND created_at < ?))`,
        now, ephemeralCutoff
      )];
      for (const r of oldEphemeral) {
        sql.exec(`DELETE FROM video_chunks WHERE key = ?`, r.key);
        sql.exec(`DELETE FROM video_files WHERE key = ?`, r.key);
        stats.deletedSqliteFiles++;
      }
    } catch (_) {}
    sql.exec(`DELETE FROM review_upload_tokens WHERE exp < ?`, now);
    const expired = [...sql.exec(`SELECT id, video_key, thumb_key, sprite_key FROM review_items WHERE expires_at <= ? OR created_at < ?`, now, cutoff)];
    for (const row of expired) {
      for (const k of [row.video_key, row.thumb_key, row.sprite_key]) {
        if (!isReviewKey(k)) continue;
        r2Keys.add(k);
        try {
          sql.exec(`DELETE FROM video_chunks WHERE key = ?`, k);
          sql.exec(`DELETE FROM video_files WHERE key = ?`, k);
          stats.deletedSqliteFiles++;
        } catch (_) {}
      }
      sql.exec(`DELETE FROM review_items WHERE id = ?`, row.id);
      stats.deletedRows++;
    }
    try {
      const oldSql = [...sql.exec(
        `SELECT key FROM video_files WHERE key LIKE 'review/%' AND ((expires_at > 0 AND expires_at <= ?) OR (COALESCE(expires_at, 0) = 0 AND created_at < ?))`,
        now, cutoff
      )];
      for (const r of oldSql) {
        if (!isReviewKey(r.key)) continue;
        r2Keys.add(r.key);
        sql.exec(`DELETE FROM video_chunks WHERE key = ?`, r.key);
        sql.exec(`DELETE FROM video_files WHERE key = ?`, r.key);
        stats.deletedSqliteFiles++;
      }
      const oldRevs = [...sql.exec(`SELECT id, image_keys_json FROM review_revisions WHERE expires_at <= ? OR created_at < ?`, now, cutoff)];
      for (const rv of oldRevs) {
        try {
          const ks = JSON.parse(rv.image_keys_json || '[]');
          for (const k of (Array.isArray(ks) ? ks : [])) {
            if (!isReviewKey(k)) continue;
            r2Keys.add(k);
            sql.exec(`DELETE FROM video_chunks WHERE key = ?`, k);
            sql.exec(`DELETE FROM video_files WHERE key = ?`, k);
            stats.deletedSqliteFiles++;
          }
        } catch (_) {}
        sql.exec(`DELETE FROM review_revisions WHERE id = ?`, rv.id);
        stats.deletedRows++;
      }
      const oldRcpts = [...sql.exec(`SELECT COUNT(*) AS c FROM revision_receipts WHERE expires_at <= ? OR created_at < ?`, now, cutoff)][0];
      if (Number(oldRcpts?.c || 0) > 0) {
        sql.exec(`DELETE FROM revision_receipts WHERE expires_at <= ? OR created_at < ?`, now, cutoff);
        stats.deletedRows += Number(oldRcpts.c);
      }
      const oldCas = [...sql.exec(`SELECT object_key FROM cas_transfers WHERE expires_at <= ? OR created_at < ?`, now, cutoff)];
      for (const cr of oldCas) {
        if (isReviewKey(cr.object_key)) {
          r2Keys.add(cr.object_key);
          sql.exec(`DELETE FROM video_chunks WHERE key = ?`, cr.object_key);
          sql.exec(`DELETE FROM video_files WHERE key = ?`, cr.object_key);
          stats.deletedSqliteFiles++;
        }
      }
      if (oldCas.length > 0) {
        sql.exec(`DELETE FROM cas_transfers WHERE expires_at <= ? OR created_at < ?`, now, cutoff);
        stats.deletedRows += oldCas.length;
      }
      const oldDisp = [...sql.exec(`SELECT COUNT(*) AS c FROM team_dispatches WHERE expires_at <= ? OR created_at < ?`, now, cutoff)][0];
      if (Number(oldDisp?.c || 0) > 0) {
        sql.exec(`DELETE FROM team_dispatches WHERE expires_at <= ? OR created_at < ?`, now, cutoff);
        stats.deletedRows += Number(oldDisp.c);
      }
      // Sweep orphan video_chunks whose parent video_files row is missing
      const orphanCount = Number([...sql.exec(`SELECT COUNT(*) AS c FROM video_chunks WHERE key NOT IN (SELECT key FROM video_files)`)][0]?.c || 0);
      if (orphanCount > 0) {
        sql.exec(`DELETE FROM video_chunks WHERE key NOT IN (SELECT key FROM video_files)`);
        stats.deletedOrphanChunks = orphanCount;
      }
    } catch (_) {}
  }

  if (env?.MUSE_FILES) {
    for (const prefix of REVIEW_PREFIXES) {
      let cursor;
      do {
        const listed = await env.MUSE_FILES.list({ prefix, cursor, limit: 500 });
        for (const obj of listed.objects || []) {
          const ttlCutoff = prefix === REVIEW_TRANSFER_PREFIX ? (now - TRANSFER_DEFAULT_TTL_MS) : cutoff;
          if (isReviewKey(obj.key) && obj.uploaded && obj.uploaded.getTime() < ttlCutoff) r2Keys.add(obj.key);
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
    }
    const keys = [...r2Keys].filter(isReviewKey);
    for (let i = 0; i < keys.length; i += 500) {
      await env.MUSE_FILES.delete(keys.slice(i, i + 500));
      stats.deletedR2 += Math.min(500, keys.length - i);
    }
  }
  return stats;
}

async function signSingleReviewUpload(origin, room, params, secret, sql, env = null, onInstantLinked = null) {
  initReviewSchema(sql);
  const p = (params && typeof params === 'object') ? params : {};
  const reqRoom = p.room !== undefined ? String(p.room || '').trim() : '';
  if (reqRoom && reqRoom !== room) {
    return { ok: false, status: 403, error: 'Forbidden: cross-room review upload signing denied' };
  }
  const reqRevisionId = String(p.revisionId || '').trim();
  const reqItemId = String(p.itemId || p.reviewItemId || '').trim();
  const reqExplicitId = String(p.id || '').trim();
  if (sql) {
    if (reqRevisionId) {
      const revOwner = [...sql.exec(`SELECT id, room FROM review_revisions WHERE id = ? LIMIT 1`, reqRevisionId)][0] || null;
      if (!revOwner || String(revOwner.room || '') !== room) {
        return { ok: false, status: 403, error: 'Forbidden: revision does not belong to caller room' };
      }
    }
    if (reqItemId) {
      const itemOwner = [...sql.exec(`SELECT id, room FROM review_items WHERE id = ? LIMIT 1`, reqItemId)][0] || null;
      if (!itemOwner || String(itemOwner.room || '') !== room) {
        return { ok: false, status: 403, error: 'Forbidden: review item does not belong to caller room' };
      }
    } else if (reqExplicitId) {
      const itemOwner = [...sql.exec(`SELECT id, room FROM review_items WHERE id = ? LIMIT 1`, reqExplicitId)][0] || null;
      if (itemOwner && String(itemOwner.room || '') !== room) {
        return { ok: false, status: 403, error: 'Forbidden: review item does not belong to caller room' };
      }
    }
  }

  const roomSeg = safeReviewSeg(room, 'singleton');
  const taskId = String(p.consoleTaskId || p.taskId || '').trim().slice(0, 120);
  const srcUrl = String(p.sourceVideoUrl || p.cloudVideoUrl || '').trim();
  let keyFromUrl = '';
  if (srcUrl) {
    try {
      const parsed = new URL(srcUrl, origin);
      const srcRoom = parsed.searchParams.get('room');
      if (srcRoom && srcRoom !== room) {
        return { ok: false, status: 403, error: 'Forbidden: sourceVideoUrl belongs to another room' };
      }
      if (parsed.pathname.startsWith('/files/')) {
        keyFromUrl = decodeURIComponent(parsed.pathname.slice('/files/'.length));
      } else if (parsed.pathname.startsWith('/api/v1/review/media/')) {
        keyFromUrl = decodeURIComponent(parsed.pathname.slice('/api/v1/review/media/'.length));
      }
      if (keyFromUrl) {
        if (keyFromUrl.includes('..') || keyFromUrl.includes('\\')) {
          return { ok: false, status: 403, error: 'Forbidden: invalid media key' };
        }
        if (keyFromUrl.startsWith('review/transfers/') && !keyFromUrl.startsWith(`review/transfers/${roomSeg}/`)) {
          return { ok: false, status: 403, error: 'Forbidden: transfer media belongs to another room' };
        }
        if (keyFromUrl.startsWith('review/videos/') || keyFromUrl.startsWith('review/thumbs/') || keyFromUrl.startsWith('review/sprites/') || keyFromUrl.startsWith('review/revisions/')) {
          const afterKind = keyFromUrl.slice(keyFromUrl.indexOf('/', 'review/'.length) + 1);
          const firstSeg = afterKind.split('/')[0] || '';
          if ((firstSeg === 'singleton' || /^room_[0-9a-f]{40}$/i.test(firstSeg)) && firstSeg !== roomSeg) {
            return { ok: false, status: 403, error: 'Forbidden: review media belongs to another room' };
          }
          if (sql) {
            const otherRev = [...sql.exec(
              `SELECT room FROM review_items WHERE (video_key = ? OR thumb_key = ? OR sprite_key = ?) AND room != ? LIMIT 1`,
              keyFromUrl, keyFromUrl, keyFromUrl, room
            )][0] || null;
            if (otherRev) {
              return { ok: false, status: 403, error: 'Forbidden: review item belongs to another room' };
            }
          }
        }
      }
    } catch (_) {}
  }

  const [batch, slot] = [safeReviewSeg(p.batch, new Date().toISOString().slice(0, 10)), safeReviewSeg(p.slot, 'S01')];
  const stageType = String(p.stageType || 'final').trim().toLowerCase() === 'raw' ? 'raw' : 'final';
  const slotKey = `${batch}::${slot}::${stageType}`;
  const [exp, nonce] = [Date.now() + REVIEW_UPLOAD_SIGN_TTL_MS, crypto.randomUUID().replace(/-/g, '')];
  if (sql) sql.exec(`INSERT OR REPLACE INTO review_upload_tokens (nonce, exp) VALUES (?, ?)`, nonce, exp);
  const mkUrl = async (path, kind) => {
    const q = new URLSearchParams({ room, batch, slot, stageType, kind, exp: String(exp), nonce });
    if (p.title) q.set('title', String(p.title).slice(0, 160));
    const accountVal = String(p.originAccountId || p.account || '').slice(0, 80);
    if (accountVal) q.set('account', accountVal);
    if (p.originAccountId) q.set('originAccountId', String(p.originAccountId).slice(0, 80));
    if (p.consoleTaskId || p.taskId) q.set('consoleTaskId', String(p.consoleTaskId || p.taskId).slice(0, 120));
    if (p.platform) q.set('platform', String(p.platform).slice(0, 40));
    if (p.prompt) q.set('prompt', String(p.prompt).slice(0, 400));
    q.set('sig', await hmacHex(secret, `${room}|${batch}|${slot}|${kind}|${exp}|${nonce}`));
    return `${origin}${path}?${q.toString()}`;
  };
  const [uploadUrl, thumbUploadUrl, spriteUploadUrl] = await Promise.all([
    mkUrl('/api/v1/review/upload', 'video'),
    mkUrl('/api/v1/review/asset', 'thumb'),
    mkUrl('/api/v1/review/asset', 'sprite')
  ]);

  // Zero-copy instant link: if video already exists on this Worker by sourceVideoUrl/cloudVideoUrl or consoleTaskId
  let existingRow = null;
  if (sql) {
    if (keyFromUrl) {
      const otherOwner = [...sql.exec(
        `SELECT room FROM review_items WHERE (video_key = ? OR thumb_key = ? OR sprite_key = ?) AND room != ? LIMIT 1`,
        keyFromUrl, keyFromUrl, keyFromUrl, room
      )][0] || null;
      if (!otherOwner) {
        existingRow = [...sql.exec(`SELECT key, mime_type, size FROM video_files WHERE key = ? LIMIT 1`, keyFromUrl)][0] || null;
        if (!existingRow && env?.MUSE_FILES) {
          const headKey = keyFromUrl.startsWith('review/') ? keyFromUrl : (room === 'singleton' ? keyFromUrl : `${room}/${keyFromUrl}`);
          const head = await env.MUSE_FILES.head(headKey).catch(() => null);
          if (head) existingRow = { key: keyFromUrl, mime_type: head.httpMetadata?.contentType || 'video/mp4', size: head.size || 0 };
        }
      }
    }
    if (!existingRow && taskId) {
      const ownRevTask = [...sql.exec(
        `SELECT video_key AS key, mime_type, size FROM review_items WHERE room = ? AND console_task_id = ? ORDER BY version DESC, created_at DESC LIMIT 1`,
        room, taskId
      )][0] || null;
      if (ownRevTask?.key) {
        existingRow = ownRevTask;
      } else {
        const otherRevTask = [...sql.exec(
          `SELECT room FROM review_items WHERE console_task_id = ? AND room != ? LIMIT 1`,
          taskId, room
        )][0] || null;
        if (!otherRevTask) {
          existingRow = [...sql.exec(`SELECT key, mime_type, size FROM video_files WHERE key LIKE 'videos/' || ? || '/%' ORDER BY created_at DESC LIMIT 1`, taskId)][0] || null;
        }
      }
    }
  }

  if (existingRow?.key) {
    const prev = [...sql.exec(`SELECT COALESCE(MAX(version), 0) AS v FROM review_items WHERE room = ? AND (slot_key = ? OR (batch = ? AND slot = ? AND COALESCE(stage_type, 'final') = ?))`, room, slotKey, batch, slot, stageType)][0];
    const version = Number(prev?.v || 0) + 1;
    const ts = Date.now();
    const id = `${batch}_${slot}_${stageType}_v${version}_${ts}`;
    const expiresAt = ts + REVIEW_TTL_MS;
    const title = String(p.title || '').slice(0, 160);
    const accountVal = String(p.originAccountId || p.account || '').slice(0, 80);
    sql.exec(
      `INSERT INTO review_items (id, room, batch, slot, version, title, account, prompt, video_key, mime_type, size, storage, stage_type, slot_key, console_task_id, local_path, platform, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, room, batch, slot, version, title, accountVal, String(p.prompt || '').slice(0, 400),
      existingRow.key, existingRow.mime_type || 'video/mp4', Number(existingRow.size || 0),
      env?.MUSE_FILES ? 'r2' : 'sql', stageType, slotKey, taskId,
      '', String(p.platform || '').slice(0, 40), ts, expiresAt
    );
    const mediaTtlMs = typeof REVIEW_TTL_MS !== 'undefined' ? REVIEW_TTL_MS : (3 * 24 * 3600 * 1000);
    const mediaExp = ts + mediaTtlMs;
    const mediaSig = await hmacHex(secret, `review|${room}|${existingRow.key}|${mediaExp}`);
    const cloudVideoUrl = `${origin}/api/v1/review/media/${existingRow.key.split('/').map(encodeURIComponent).join('/')}?room=${encodeURIComponent(room)}&exp=${mediaExp}&sig=${mediaSig}`;
    if (typeof onInstantLinked === 'function') {
      void Promise.resolve(onInstantLinked({ reason: 'review_uploaded', batch, slot, stageType, id, title })).catch(() => {});
    }
    return {
      ok: true,
      instantLinked: true,
      uploadRequired: false,
      id,
      version,
      batch,
      slot,
      stageType,
      slotKey,
      cloudVideoUrl,
      expiresAt,
      uploadUrl,
      thumbUploadUrl,
      spriteUploadUrl
    };
  }

  return { ok: true, uploadRequired: true, batch, slot, stageType, slotKey, uploadUrl, thumbUploadUrl, spriteUploadUrl, expiresAt: exp, curlCommand: `curl -T final.mp4 "${uploadUrl}"` };
}

async function createSignedReviewUpload(origin, room, params, secret, sql, env = null, onInstantLinked = null) {
  const p = (params && typeof params === 'object') ? params : {};
  if (Array.isArray(p.items) && p.items.length > 0) {
    const reqRoom = p.room !== undefined ? String(p.room || '').trim() : '';
    if (reqRoom && reqRoom !== room) {
      return { ok: false, status: 403, error: 'Forbidden: cross-room review upload signing denied' };
    }
    const batch = safeReviewSeg(p.batch, new Date().toISOString().slice(0, 10));
    const originAccountId = String(p.originAccountId || p.account || '').slice(0, 80);
    const batchItems = p.items.slice(0, 50);
    const signedItems = await Promise.all(batchItems.map((it, idx) => signSingleReviewUpload(
      origin,
      room,
      {
        ...(it && typeof it === 'object' ? it : {}),
        batch,
        originAccountId,
        account: originAccountId,
        slot: (it && it.slot) || `S${String(idx + 1).padStart(2, '0')}`,
        stageType: (it && it.stageType) || p.stageType || 'final'
      },
      secret,
      sql,
      env,
      onInstantLinked
    )));
    const firstErr = signedItems.find(item => item && item.ok === false);
    if (firstErr) {
      return firstErr;
    }
    return {
      ok: true,
      batch,
      originAccountId,
      count: signedItems.length,
      items: signedItems
    };
  }
  return signSingleReviewUpload(origin, room, p, secret, sql, env, onInstantLinked);
}

async function verifyReviewUploadSig(u, secret, sql, consume = true) {
  const [room, batch, slot, kind, exp, nonce, sig] = [
    u.searchParams.get('room') || 'singleton',
    safeReviewSeg(u.searchParams.get('batch')),
    safeReviewSeg(u.searchParams.get('slot')),
    u.searchParams.get('kind') || 'video',
    Number(u.searchParams.get('exp') || 0),
    u.searchParams.get('nonce') || '',
    u.searchParams.get('sig') || ''
  ];
  if (!exp || Date.now() > exp || !nonce || !sig) return false;
  const expected = await hmacHex(secret, `${room}|${batch}|${slot}|${kind}|${exp}|${nonce}`);
  if (!timingSafeEq(sig, expected)) return false;
  if (sql && consume) {
    if (![...sql.exec(`SELECT nonce FROM review_upload_tokens WHERE nonce = ?`, nonce)][0]) return false;
    sql.exec(`DELETE FROM review_upload_tokens WHERE nonce = ?`, nonce);
  }
  return true;
}

async function buildSignedReviewMediaUrl(origin, room, key, secret, ttlMs = REVIEW_TTL_MS) {
  if (!key) return '';
  const rn = room || 'singleton';
  const exp = Date.now() + ttlMs;
  const sig = await hmacHex(secret, `review|${rn}|${key}|${exp}`);
  const encodedKey = key.split('/').map(encodeURIComponent).join('/');
  return `${origin}/api/v1/review/media/${encodedKey}?room=${encodeURIComponent(rn)}&exp=${exp}&sig=${sig}`;
}

async function verifyReviewMediaSig(u, key, roomHeader, secret) {
  const roomParam = u.searchParams.get('room') || 'singleton';
  if (roomHeader && roomParam !== roomHeader) return false;
  if (!isValidRoomName(roomParam)) return false;
  const exp = Number(u.searchParams.get('exp') || 0);
  const sig = u.searchParams.get('sig') || '';
  if (!exp || Date.now() > exp || !sig || !secret) return false;
  const expected = await hmacHex(secret, `review|${roomParam}|${key}|${exp}`);
  return timingSafeEq(sig, expected);
}

async function storeReviewBytes(env, sql, key, bytes, mimeType, metaOpts = {}) {
  if (env?.MUSE_FILES) {
    const obj = await env.MUSE_FILES.put(key, bytes, { httpMetadata: { contentType: mimeType } });
    return { storage: 'r2', size: Number(obj?.size || bytes.byteLength || 0) };
  }
  if (!sql) throw new Error('No R2 or SQLite storage available');
  if (bytes.byteLength > MAX_SQLITE_SINGLE_BYTES) {
    const err = new Error(`File exceeds ${Math.round(MAX_SQLITE_SINGLE_BYTES / 1048576)} MiB SQLite limit`);
    err.status = 413;
    throw err;
  }
  initReviewSchema(sql);
  enforceSqliteStorageBudget(sql, bytes.byteLength);
  const ts = Date.now();
  const category = metaOpts.category || (isTransferKey(key) ? 'transfer' : (isReviewKey(key) ? 'review' : 'ephemeral'));
  const defaultTtl = category === 'transfer' ? TRANSFER_DEFAULT_TTL_MS : (category === 'review' ? REVIEW_TTL_MS : EPHEMERAL_MEDIA_TTL_MS);
  const expiresAt = Number(metaOpts.expiresAt) > 0 ? Number(metaOpts.expiresAt) : (ts + defaultTtl);
  const deleteAfterDownload = metaOpts.deleteAfterDownload ? 1 : 0;
  try {
    sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key);
    sql.exec(`DELETE FROM video_files WHERE key = ?`, key);
    for (let i = 0, off = 0; off < bytes.byteLength; i++, off += SQLITE_CHUNK_BYTES) {
      sql.exec(`INSERT INTO video_chunks (key, idx, data) VALUES (?, ?, ?)`, key, i, bytes.subarray(off, Math.min(off + SQLITE_CHUNK_BYTES, bytes.byteLength)));
    }
    sql.exec(
      `INSERT INTO video_files (key, mime_type, size, created_at, expires_at, category, downloaded_at, delete_after_download, approved_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0)`,
      key, mimeType, bytes.byteLength, ts, expiresAt, category, deleteAfterDownload
    );
  } catch (err) {
    try { sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key); } catch (_) {}
    try { sql.exec(`DELETE FROM video_files WHERE key = ?`, key); } catch (_) {}
    throw err;
  }
  return { storage: 'sqlite', size: bytes.byteLength };
}

function decodeReviewDataUrl(dataUrl) {
  const m = /^data:([^;,]+);base64,(.+)$/i.exec(String(dataUrl || '').trim());
  if (!m) return null;
  const mime = m[1].trim().toLowerCase();
  const bin = atob(m[2].replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime, bytes };
}

async function cleanupReviewStore(env, sql, room, params = {}) {
  const mode = String(params.mode || '').trim().toLowerCase();
  if (!['approved', 'batch', 'slots', 'older_than', 'all'].includes(mode)) {
    return { ok: false, error: `不支持的清理模式：${params.mode || '(empty)'}` };
  }
  if (mode === 'all' && params.confirm !== true) {
    return { ok: false, error: '清空全部审片条目必须显式传入 confirm: true' };
  }
  const rm = room || 'singleton';
  let deletedVideos = 0;
  let deletedRevisions = 0;
  let deletedR2Objects = 0;
  let freedBytes = 0;
  const r2Keys = new Set();

  const deleteKeySql = (k) => {
    if (!isReviewKey(k)) return;
    r2Keys.add(k);
    if (!sql) return;
    try {
      const meta = [...sql.exec(`SELECT size FROM video_files WHERE key = ?`, k)][0];
      if (meta && Number(meta.size) > 0) freedBytes += Number(meta.size);
      sql.exec(`DELETE FROM video_chunks WHERE key = ?`, k);
      sql.exec(`DELETE FROM video_files WHERE key = ?`, k);
    } catch (_) {}
  };

  if (sql) {
    initReviewSchema(sql);
    const filterStage = String(params.stageType || '').trim().toLowerCase();
    const hasStageFilter = filterStage === 'raw' || filterStage === 'final';
    let itemRows = [];
    let revRows = [];
    if (mode === 'all') {
      itemRows = [...sql.exec(`SELECT id, stage_type, video_key, thumb_key, sprite_key FROM review_items WHERE room = ?`, rm)];
      if (!hasStageFilter) {
        revRows = [...sql.exec(`SELECT id, image_keys_json FROM review_revisions WHERE room = ?`, rm)];
        sql.exec(`DELETE FROM revision_receipts WHERE room = ?`, rm);
        try { sql.exec(`DELETE FROM cas_transfers WHERE room = ?`, rm); } catch (_) {}
        try {
          const extraFiles = [...sql.exec(`SELECT key FROM video_files WHERE key LIKE 'review/%'`)];
          for (const f of extraFiles) deleteKeySql(f.key);
        } catch (_) {}
      }
    } else if (mode === 'batch') {
      const batch = String(params.batch || '').trim();
      if (!batch) return { ok: false, error: 'mode="batch" 必须提供 batch 参数' };
      itemRows = [...sql.exec(`SELECT id, stage_type, video_key, thumb_key, sprite_key FROM review_items WHERE room = ? AND batch = ?`, rm, batch)];
      if (!hasStageFilter) {
        revRows = [...sql.exec(`SELECT id, image_keys_json FROM review_revisions WHERE room = ? AND batch = ?`, rm, batch)];
      }
    } else if (mode === 'older_than') {
      const hrs = Number(params.olderThanHours);
      if (!Number.isFinite(hrs) || hrs < 0) return { ok: false, error: 'mode="older_than" 必须提供有效的 olderThanHours' };
      const cutoff = Date.now() - hrs * 3600 * 1000;
      itemRows = [...sql.exec(`SELECT id, stage_type, video_key, thumb_key, sprite_key FROM review_items WHERE room = ? AND created_at < ?`, rm, cutoff)];
      if (!hasStageFilter) {
        revRows = [...sql.exec(`SELECT id, image_keys_json FROM review_revisions WHERE room = ? AND created_at < ?`, rm, cutoff)];
        sql.exec(`DELETE FROM revision_receipts WHERE room = ? AND created_at < ?`, rm, cutoff);
        try {
          const oldCasRows = [...sql.exec(`SELECT object_key FROM cas_transfers WHERE room = ? AND created_at < ?`, rm, cutoff)];
          for (const cr of oldCasRows) deleteKeySql(cr.object_key);
          sql.exec(`DELETE FROM cas_transfers WHERE room = ? AND created_at < ?`, rm, cutoff);
        } catch (_) {}
      }
    } else if (mode === 'slots' || mode === 'approved') {
      const slotIds = Array.isArray(params.slotIds) ? params.slotIds.map(x => String(x || '').trim()).filter(Boolean) : [];
      const normSlotIds = new Set();
      for (const raw of slotIds) {
        normSlotIds.add(raw);
        const parts = raw.split('::').filter(Boolean);
        if (parts.length >= 3) {
          const st = parts[parts.length - 1];
          const sl = parts[parts.length - 2];
          const bt = parts[0];
          normSlotIds.add(sl);
          normSlotIds.add(`${bt}::${sl}::${st}`);
        }
      }
      const revIds = Array.isArray(params.revisionIds) ? params.revisionIds.map(x => String(x || '').trim()).filter(Boolean) : [];
      if (normSlotIds.size) {
        const allItems = [...sql.exec(`SELECT id, slot, slot_key, stage_type, video_key, thumb_key, sprite_key FROM review_items WHERE room = ?`, rm)];
        itemRows = allItems.filter(r => normSlotIds.has(r.id) || normSlotIds.has(r.slot) || (r.slot_key && normSlotIds.has(r.slot_key)));
        const allRevs = [...sql.exec(`SELECT id, slot, image_keys_json FROM review_revisions WHERE room = ?`, rm)];
        revRows = hasStageFilter ? [] : allRevs.filter(r => normSlotIds.has(r.slot) || revIds.includes(r.id));
      } else if (revIds.length) {
        const allRevs = [...sql.exec(`SELECT id, slot, image_keys_json FROM review_revisions WHERE room = ?`, rm)];
        revRows = hasStageFilter ? [] : allRevs.filter(r => revIds.includes(r.id));
      }
    }
    if (hasStageFilter) {
      itemRows = itemRows.filter(r => (String(r.stage_type || 'final').trim().toLowerCase() === 'raw' ? 'raw' : 'final') === filterStage);
    }

    for (const row of itemRows) {
      if (row.video_key) {
        const refRow = [...sql.exec(`SELECT COUNT(*) AS c FROM review_items WHERE video_key = ? AND id != ?`, row.video_key, row.id)][0];
        if (Number(refRow?.c || 0) === 0) deleteKeySql(row.video_key);
      }
      deleteKeySql(row.thumb_key);
      deleteKeySql(row.sprite_key);
      sql.exec(`DELETE FROM review_items WHERE id = ?`, row.id);
      deletedVideos++;
    }
    for (const rv of revRows) {
      try {
        const ks = JSON.parse(rv.image_keys_json || '[]');
        for (const k of (Array.isArray(ks) ? ks : [])) deleteKeySql(k);
      } catch (_) {}
      sql.exec(`DELETE FROM revision_receipts WHERE room = ? AND revision_id = ?`, rm, rv.id);
      sql.exec(`DELETE FROM review_revisions WHERE id = ?`, rv.id);
      deletedRevisions++;
    }
  }

  if (env?.MUSE_FILES) {
    if (mode === 'all') {
      for (const prefix of REVIEW_PREFIXES) {
        let cursor;
        do {
          const listed = await env.MUSE_FILES.list({ prefix, cursor, limit: 500 });
          for (const obj of listed.objects || []) {
            if (isReviewKey(obj.key)) {
              r2Keys.add(obj.key);
              freedBytes += Number(obj.size || 0);
            }
          }
          cursor = listed.truncated ? listed.cursor : undefined;
        } while (cursor);
      }
    }
    const keys = [...r2Keys].filter(isReviewKey);
    for (let i = 0; i < keys.length; i += 500) {
      await env.MUSE_FILES.delete(keys.slice(i, i + 500));
      deletedR2Objects += Math.min(500, keys.length - i);
    }
  }

  return { ok: true, mode, deletedVideos, deletedRevisions, deletedComments: 0, deletedR2Objects, freedBytes };
}

async function queryReviewRevisions(origin, room, params, env, sql, secret = '') {
  initReviewSchema(sql);
  await purgeExpiredReviewMedia(env, sql).catch(() => {});
  const cutoff = Date.now() - REVIEW_TTL_MS;
  const mediaUrl = async (k) => (k ? await buildSignedReviewMediaUrl(origin, room, k, secret) : '');
  const mapRow = async (r) => {
    let comments = [];
    let imageKeys = [];
    let meta = {};
    try { comments = JSON.parse(r.comments_json || '[]'); } catch (_) {}
    try { imageKeys = JSON.parse(r.image_keys_json || '[]'); } catch (_) {}
    try { meta = JSON.parse(r.meta_json || '{}') || {}; } catch (_) {}
    const imageUrls = (await Promise.all((Array.isArray(imageKeys) ? imageKeys : []).map(mediaUrl))).filter(Boolean);
    return {
      revisionId: r.id,
      batch: r.batch,
      slot: r.slot,
      version: r.version,
      comments: Array.isArray(comments) ? comments : [],
      annotations: Array.isArray(meta.annotations) ? meta.annotations : [],
      routeMode: meta.routeMode || '',
      originAccountId: meta.originAccountId || '',
      timecode: meta.timecode || '',
      timeSec: meta.timeSec ?? null,
      endSec: meta.endSec ?? null,
      imageUrls,
      tableText: r.table_text || '',
      createdAt: r.created_at,
      expiresAt: r.expires_at
    };
  };
  const revId = String(params?.revisionId || '').trim();
  if (revId) {
    const row = [...sql.exec(`SELECT * FROM review_revisions WHERE room = ? AND id = ? AND created_at >= ?`, room, revId, cutoff)][0];
    if (!row) return { ok: false, error: 'Revision not found or expired', revisionId: revId };
    return { ok: true, revision: await mapRow(row) };
  }
  const limit = Math.max(1, Math.min(50, Number(params?.limit || 10) || 10));
  const batchFilter = String(params?.batch || '').trim();
  const rows = batchFilter
    ? [...sql.exec(`SELECT * FROM review_revisions WHERE room = ? AND batch = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?`, room, batchFilter, cutoff, limit)]
    : [...sql.exec(`SELECT * FROM review_revisions WHERE room = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?`, room, cutoff, limit)];
  const revisions = await Promise.all(rows.map(mapRow));
  return { ok: true, revisions, total: revisions.length };
}

async function streamRequestBodyToSqlite(sql, key, request, mimeType, maxBytes = MAX_SQLITE_SINGLE_BYTES, metaOpts = {}) {
  if (!sql) throw new Error('No R2 or SQLite storage available');
  const declaredLen = Number(request.headers.get('Content-Length') || 0);
  if (declaredLen > maxBytes) {
    const err = new Error(`File exceeds ${Math.round(maxBytes / 1048576)} MiB SQLite limit`);
    err.status = 413;
    throw err;
  }
  initReviewSchema(sql);
  enforceSqliteStorageBudget(sql, declaredLen > 0 ? declaredLen : 0);
  const ts = Date.now();
  const category = metaOpts.category || (isTransferKey(key) ? 'transfer' : (isReviewKey(key) ? 'review' : 'ephemeral'));
  const defaultTtl = category === 'transfer' ? TRANSFER_DEFAULT_TTL_MS : (category === 'review' ? REVIEW_TTL_MS : EPHEMERAL_MEDIA_TTL_MS);
  const expiresAt = Number(metaOpts.expiresAt) > 0 ? Number(metaOpts.expiresAt) : (ts + defaultTtl);
  const deleteAfterDownload = metaOpts.deleteAfterDownload ? 1 : 0;

  let totalBytes = 0;
  try {
    sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key);
    sql.exec(`DELETE FROM video_files WHERE key = ?`, key);
    const reader = request.body && typeof request.body.getReader === 'function' ? request.body.getReader() : null;
    if (reader) {
      const pending = new Uint8Array(SQLITE_CHUNK_BYTES);
      let pendingLen = 0;
      let chunkIdx = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        const view = value instanceof Uint8Array ? value : new Uint8Array(value);
        totalBytes += view.byteLength;
        if (totalBytes > maxBytes) {
          try { await reader.cancel(); } catch (_) {}
          const err = new Error(`File exceeds ${Math.round(maxBytes / 1048576)} MiB SQLite limit`);
          err.status = 413;
          throw err;
        }
        let off = 0;
        while (off < view.byteLength) {
          const space = SQLITE_CHUNK_BYTES - pendingLen;
          const take = Math.min(space, view.byteLength - off);
          pending.set(view.subarray(off, off + take), pendingLen);
          pendingLen += take;
          off += take;
          if (pendingLen === SQLITE_CHUNK_BYTES) {
            sql.exec(`INSERT INTO video_chunks (key, idx, data) VALUES (?, ?, ?)`, key, chunkIdx++, pending.slice(0));
            pendingLen = 0;
          }
        }
      }
      if (pendingLen > 0) {
        sql.exec(`INSERT INTO video_chunks (key, idx, data) VALUES (?, ?, ?)`, key, chunkIdx++, pending.slice(0, pendingLen));
      }
    } else {
      const buf = new Uint8Array(await request.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        const err = new Error(`File exceeds ${Math.round(maxBytes / 1048576)} MiB SQLite limit`);
        err.status = 413;
        throw err;
      }
      totalBytes = buf.byteLength;
      for (let i = 0, off = 0; off < buf.byteLength; i++, off += SQLITE_CHUNK_BYTES) {
        sql.exec(`INSERT INTO video_chunks (key, idx, data) VALUES (?, ?, ?)`, key, i, buf.subarray(off, Math.min(off + SQLITE_CHUNK_BYTES, buf.byteLength)));
      }
    }
    sql.exec(
      `INSERT INTO video_files (key, mime_type, size, created_at, expires_at, category, downloaded_at, delete_after_download, approved_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0)`,
      key, mimeType, totalBytes, ts, expiresAt, category, deleteAfterDownload
    );
  } catch (err) {
    try { sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key); } catch (_) {}
    try { sql.exec(`DELETE FROM video_files WHERE key = ?`, key); } catch (_) {}
    throw err;
  }
  if (!declaredLen && totalBytes > 0) {
    enforceSqliteStorageBudget(sql, 0, { excludeKey: key });
  }
  return { storage: 'sqlite', size: totalBytes };
}

async function storeReviewObject(env, sql, key, request, mimeType, metaOpts = {}) {
  if (env?.MUSE_FILES) {
    const obj = await env.MUSE_FILES.put(key, request.body, { httpMetadata: { contentType: mimeType } });
    return { storage: 'r2', size: Number(obj?.size || request.headers.get('Content-Length') || 0) };
  }
  return streamRequestBodyToSqlite(sql, key, request, mimeType, MAX_SQLITE_SINGLE_BYTES, metaOpts);
}

async function serveReviewMedia(request, env, sql, key) {
  if (!isReviewKey(key)) return jsonResp({ ok: false, error: 'Forbidden media key' }, 403);
  const rangeHdr = request.headers.get('Range') || '';
  const rm = /^bytes=(\d+)-(\d*)$/i.exec(rangeHdr.trim());
  const now = Date.now();
  const isGetDownload = request.method === 'GET';

  if (env?.MUSE_FILES) {
    const head = await env.MUSE_FILES.head(key);
    if (head) {
      let deleteAfterDownload = false;
      if (sql && isTransferKey(key)) {
        try {
          const casMeta = [...sql.exec(`SELECT expires_at, delete_after_download FROM cas_transfers WHERE object_key = ? LIMIT 1`, key)][0];
          if (casMeta && Number(casMeta.expires_at || 0) > 0 && Number(casMeta.expires_at) <= now) {
            try { await env.MUSE_FILES.delete(key); } catch (_) {}
            try { sql.exec(`DELETE FROM cas_transfers WHERE object_key = ?`, key); } catch (_) {}
            return jsonResp({ ok: false, error: 'Media expired' }, 404);
          }
          if (isGetDownload) {
            sql.exec(`UPDATE cas_transfers SET downloaded_at = ? WHERE object_key = ?`, now, key);
            deleteAfterDownload = Number(casMeta?.delete_after_download || 0) === 1;
          }
        } catch (_) {}
      }
      const total = head.size;
      const start = rm ? Number(rm[1]) : 0;
      const end = rm && rm[2] ? Math.min(Number(rm[2]), total - 1) : Math.max(0, total - 1);
      if (rm && (start >= total || end < start)) return new Response(null, { status: 416, headers: { ...corsHeaders(true), 'Content-Range': `bytes */${total}` } });
      const length = total > 0 ? end - start + 1 : 0;
      const obj = request.method === 'HEAD' ? null : await env.MUSE_FILES.get(key, rm ? { range: { offset: start, length } } : undefined);
      if (deleteAfterDownload && (!rm || end >= total - 1)) {
        try { await env.MUSE_FILES.delete(key); } catch (_) {}
        if (sql) {
          try { sql.exec(`DELETE FROM cas_transfers WHERE object_key = ?`, key); } catch (_) {}
        }
      }
      const rawCt = String(head.httpMetadata?.contentType || 'video/mp4').split(';')[0].trim().toLowerCase();
      const isUnsafeCt = /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|(?:text|application)\/javascript)$/i.test(rawCt);
      const safeCt = isUnsafeCt ? 'application/octet-stream' : (rawCt || 'video/mp4');
      const h = new Headers({
        ...corsHeaders(true),
        'Content-Type': safeCt,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Accept-Ranges': 'bytes',
        'Content-Length': String(length),
        'Cache-Control': deleteAfterDownload ? 'no-store' : 'public, max-age=86400, immutable'
      });
      if (isUnsafeCt) h.set('Content-Disposition', 'attachment');
      if (rm) h.set('Content-Range', `bytes ${start}-${end}/${total}`);
      return new Response(obj?.body || null, { status: rm ? 206 : 200, headers: h });
    }
  }
  if (!sql) return jsonResp({ ok: false, error: 'Media not found' }, 404);
  const meta = [...sql.exec(`SELECT mime_type, size, created_at, expires_at, delete_after_download FROM video_files WHERE key = ?`, key)][0];
  if (!meta) return jsonResp({ ok: false, error: 'Media not found' }, 404);
  const expAt = Number(meta.expires_at || 0);
  const isExpired = expAt > 0 ? (expAt <= now) : (Number(meta.created_at || 0) < now - REVIEW_TTL_MS);
  if (isExpired) {
    try {
      sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key);
      sql.exec(`DELETE FROM video_files WHERE key = ?`, key);
      sql.exec(`DELETE FROM review_items WHERE video_key = ?`, key);
      sql.exec(`DELETE FROM cas_transfers WHERE object_key = ?`, key);
    } catch (_) {}
    return jsonResp({ ok: false, error: 'Media expired' }, 404);
  }
  const deleteAfterDownload = isGetDownload && Number(meta.delete_after_download || 0) === 1;
  if (isGetDownload && isTransferKey(key)) {
    try {
      sql.exec(`UPDATE video_files SET downloaded_at = ? WHERE key = ?`, now, key);
      sql.exec(`UPDATE cas_transfers SET downloaded_at = ? WHERE object_key = ?`, now, key);
    } catch (_) {}
  }
  const total = Number(meta.size || 0);
  const start = rm ? Number(rm[1]) : 0;
  const end = rm && rm[2] ? Math.min(Number(rm[2]), total - 1) : Math.max(0, total - 1);
  if (rm && (start >= total || end < start)) return new Response(null, { status: 416, headers: { ...corsHeaders(true), 'Content-Range': `bytes */${total}` } });
  const length = total > 0 ? end - start + 1 : 0;
  const rawSqlCt = String(meta.mime_type || 'video/mp4').split(';')[0].trim().toLowerCase();
  const isUnsafeSqlCt = /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|(?:text|application)\/javascript)$/i.test(rawSqlCt);
  const safeSqlCt = isUnsafeSqlCt ? 'application/octet-stream' : (rawSqlCt || 'video/mp4');
  const h = new Headers({
    ...corsHeaders(true),
    'Content-Type': safeSqlCt,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Accept-Ranges': 'bytes',
    'Content-Length': String(length),
    'Cache-Control': deleteAfterDownload ? 'no-store' : 'public, max-age=86400, immutable'
  });
  if (isUnsafeSqlCt) h.set('Content-Disposition', 'attachment');
  if (rm) h.set('Content-Range', `bytes ${start}-${end}/${total}`);
  if (request.method === 'HEAD' || length === 0) {
    if (deleteAfterDownload && length === 0) {
      try {
        sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key);
        sql.exec(`DELETE FROM video_files WHERE key = ?`, key);
        sql.exec(`DELETE FROM cas_transfers WHERE object_key = ?`, key);
      } catch (_) {}
    }
    return new Response(null, { status: rm ? 206 : 200, headers: h });
  }
  let idx = Math.floor(start / SQLITE_CHUNK_BYTES);
  const lastIdx = Math.floor(end / SQLITE_CHUNK_BYTES);
  const shouldPurgeOnEnd = deleteAfterDownload && (!rm || end >= total - 1);
  const stream = new ReadableStream({
    pull(c) {
      if (idx > lastIdx) {
        if (shouldPurgeOnEnd) {
          try {
            sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key);
            sql.exec(`DELETE FROM video_files WHERE key = ?`, key);
            sql.exec(`DELETE FROM cas_transfers WHERE object_key = ?`, key);
          } catch (_) {}
        }
        return c.close();
      }
      const row = [...sql.exec(`SELECT data FROM video_chunks WHERE key = ? AND idx = ?`, key, idx)][0];
      if (!row?.data) return c.close();
      const chunk = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
      const base = idx * SQLITE_CHUNK_BYTES;
      c.enqueue(chunk.subarray(idx === Math.floor(start / SQLITE_CHUNK_BYTES) ? start - base : 0, idx === lastIdx ? end - base + 1 : chunk.byteLength));
      idx++;
    }
  });
  return new Response(stream, { status: rm ? 206 : 200, headers: h });
}

async function handleReviewRequest(request, env, ctx) {
  const u = new URL(request.url);
  if (!u.pathname.startsWith('/api/v1/review/')) return null;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(true) });

  const sql = ctx.sql;
  initReviewSchema(sql);
  const room = request.headers.get('X-Flow-Room') || u.searchParams.get('room') || 'singleton';
  if (!isValidRoomName(room)) {
    return jsonResp({ ok: false, error: 'Forbidden: invalid room' }, 403);
  }
  const queryRoom = u.searchParams.get('room');
  if (queryRoom && queryRoom !== room) {
    return jsonResp({ ok: false, error: 'Forbidden: cross-room review access denied' }, 403);
  }
  const roomSeg = safeReviewSeg(room, 'singleton');
  const secret = ctx.secret || env?.MUSE_API_TOKEN;
  if (!secret) return jsonResp({ ok: false, error: 'Review signing secret unavailable' }, 500);
  const scope = ctx.scope || null;
  if (scope) {
    try {
      assertScopedRestAccess(scope, u.pathname, request.method, {}, Object.fromEntries(u.searchParams.entries()));
    } catch (scopeErr) {
      return jsonResp({ ok: false, error: String(scopeErr?.message || 'Forbidden') }, 403);
    }
  }
  const mediaUrl = async (k) => (k ? await buildSignedReviewMediaUrl(u.origin, room, k, secret) : '');

  if (u.pathname.startsWith('/api/v1/review/media/') && (request.method === 'GET' || request.method === 'HEAD')) {
    const key = u.pathname.slice('/api/v1/review/media/'.length).split('/').map(safeDecodeUri).join('/');
    if (!isReviewKey(key) || key.includes('..') || key.includes('\\')) {
      return jsonResp({ ok: false, error: 'Forbidden media key' }, 403);
    }
    if (key.startsWith('review/transfers/') && !key.startsWith(`review/transfers/${roomSeg}/`)) {
      return jsonResp({ ok: false, error: 'Forbidden: cross-tenant transfer media access denied' }, 403);
    }
    if (key.startsWith('review/thumbs/') || key.startsWith('review/sprites/') || key.startsWith('review/videos/') || key.startsWith('review/revisions/')) {
      const afterKind = key.slice(key.indexOf('/', 'review/'.length) + 1);
      const firstSeg = afterKind.split('/')[0] || '';
      if ((firstSeg === 'singleton' || /^room_[0-9a-f]{40}$/i.test(firstSeg)) && firstSeg !== roomSeg) {
        return jsonResp({ ok: false, error: 'Forbidden: cross-room review asset access denied' }, 403);
      }
      if ((key.startsWith('review/thumbs/') || key.startsWith('review/sprites/')) && firstSeg !== roomSeg) {
        return jsonResp({ ok: false, error: 'Forbidden: cross-room review asset prefix mismatch' }, 403);
      }
    }
    const sigValid = await verifyReviewMediaSig(u, key, room, secret);
    if (!sigValid) {
      if (!ctx.isAuthed) {
        return jsonResp({ ok: false, error: 'Forbidden: invalid or expired review media signature' }, 403);
      }
      const roomSeg = safeReviewSeg(room, 'singleton');
      if (isTransferKey(key)) {
        const roomPrefix = `${REVIEW_TRANSFER_PREFIX}${roomSeg}/`;
        if (!key.startsWith(roomPrefix)) {
          return jsonResp({ ok: false, error: 'Forbidden: cross-tenant transfer media access denied' }, 403);
        }
        if (scope && !scope.allowCrossGroup && scope.groupId) {
          const groupPrefix = `${REVIEW_TRANSFER_PREFIX}${roomSeg}/g_${safeReviewSeg(scope.groupId, 'group')}/`;
          if (!key.startsWith(groupPrefix)) {
            return jsonResp({ ok: false, error: 'Forbidden: cross-group transfer media access denied' }, 403);
          }
        }
      } else if (key.startsWith('review/videos/') || key.startsWith('review/thumbs/') || key.startsWith('review/sprites/')) {
        if (!sql) {
          return jsonResp({ ok: false, error: 'Forbidden: review media ownership cannot be verified' }, 403);
        }
        const ownerRow = [...sql.exec(
          `SELECT id, group_id FROM review_items WHERE room = ? AND (video_key = ? OR thumb_key = ? OR sprite_key = ?) LIMIT 1`,
          room, key, key, key
        )][0] || null;
        if (!ownerRow) {
          return jsonResp({ ok: false, error: 'Forbidden: review media does not belong to this room' }, 403);
        }
        if (scope && !scope.allowCrossGroup && scope.groupId) {
          const rowGroup = String(ownerRow.group_id || '').trim();
          if (!rowGroup || rowGroup !== scope.groupId) {
            return jsonResp({ ok: false, error: 'Forbidden: cross-group review media access denied' }, 403);
          }
        }
      } else if (key.startsWith('review/revisions/')) {
        if (!sql) {
          return jsonResp({ ok: false, error: 'Forbidden: revision media ownership cannot be verified' }, 403);
        }
        const revRows = [...sql.exec(`SELECT image_keys_json FROM review_revisions WHERE room = ?`, room)];
        let belongsToRoom = false;
        for (const rr of revRows) {
          try {
            const ks = JSON.parse(rr.image_keys_json || '[]');
            if (Array.isArray(ks) && ks.includes(key)) {
              belongsToRoom = true;
              break;
            }
          } catch (_) {}
        }
        if (!belongsToRoom) {
          return jsonResp({ ok: false, error: 'Forbidden: revision media does not belong to this room' }, 403);
        }
        if (scope && !scope.allowCrossGroup && scope.groupId) {
          return jsonResp({ ok: false, error: 'Forbidden: signed URL required for scoped revision media access' }, 403);
        }
      }
    }
    return serveReviewMedia(request, env, sql, key);
  }
  if (u.pathname === '/api/v1/review/sign-upload' && request.method === 'POST') {
    if (!ctx.isAuthed) return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
    const body = await request.json().catch(() => ({}));
    const signed = await createSignedReviewUpload(u.origin, room, body, secret, sql, env);
    return jsonResp(signed, signed?.ok === false ? (signed.status || 403) : 200);
  }
  if (u.pathname === '/api/v1/review/upload' && request.method === 'PUT') {
    const ok = ctx.isAuthed || (await verifyReviewUploadSig(u, secret, sql, true));
    if (!ok) return jsonResp({ ok: false, error: 'Invalid or expired upload signature' }, 401);
    const batch = safeReviewSeg(u.searchParams.get('batch'), new Date().toISOString().slice(0, 10));
    const slot = safeReviewSeg(u.searchParams.get('slot'), 'S01');
    const stageType = String(u.searchParams.get('stageType') || 'final').trim().toLowerCase() === 'raw' ? 'raw' : 'final';
    const slotKey = `${batch}::${slot}::${stageType}`;
    const consoleTaskId = String(u.searchParams.get('consoleTaskId') || '').slice(0, 120);
    const platform = String(u.searchParams.get('platform') || '').slice(0, 40);
    const groupId = scope?.groupId ? String(scope.groupId).trim() : String(u.searchParams.get('groupId') || '').trim().slice(0, 120);
    const prev = [...sql.exec(`SELECT COALESCE(MAX(version), 0) AS v FROM review_items WHERE room = ? AND (slot_key = ? OR (batch = ? AND slot = ? AND COALESCE(stage_type, 'final') = ?))`, room, slotKey, batch, slot, stageType)][0];
    const version = Number(prev?.v || 0) + 1;
    const ts = Date.now();
    const roomPrefix = room && room !== 'singleton' ? `${safeReviewSeg(room, 'singleton')}/` : '';
    const key = `review/videos/${roomPrefix}${batch}/${slot}_${stageType}_v${version}_${ts}.mp4`;
    const rawUploadCt = String(request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    const mimeType = /^video\/[a-z0-9.+-]+$/i.test(rawUploadCt) ? rawUploadCt : 'video/mp4';
    const expiresAt = ts + REVIEW_TTL_MS;
    let stored;
    try {
      stored = await storeReviewObject(env, sql, key, request, mimeType, { category: 'review', expiresAt });
    } catch (storeErr) {
      return jsonResp({ ok: false, error: sanitizePublicError(storeErr, 'storage_error') }, storeErr?.status === 413 ? 413 : 500);
    }
    const id = `${batch}_${slot}_${stageType}_v${version}_${ts}`;
    const title = u.searchParams.get('title') || '';
    sql.exec(
      `INSERT INTO review_items (id, room, batch, slot, version, title, account, prompt, video_key, mime_type, size, storage, stage_type, slot_key, console_task_id, local_path, platform, group_id, approved_at, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      id, room, batch, slot, version, title, u.searchParams.get('originAccountId') || u.searchParams.get('account') || '', u.searchParams.get('prompt') || '', key, mimeType, stored.size, stored.storage, stageType, slotKey, consoleTaskId, '', platform, groupId, ts, expiresAt
    );
    if (typeof ctx?.scheduleAlarm === 'function') await ctx.scheduleAlarm();
    if (typeof ctx?.dispatchToBridge === 'function') {
      const notifyP = ctx.dispatchToBridge('POST', '/api/v1/workbench/notify', {}, { reason: 'review_uploaded', batch, slot, stageType, id, title }, 3000).catch(() => {});
      if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(notifyP);
    }
    return jsonResp({ ok: true, id, batch, slot, stageType, slotKey, consoleTaskId, platform, groupId, version, cloudVideoUrl: await mediaUrl(key), expiresAt });
  }
  if (u.pathname === '/api/v1/review/approve' && request.method === 'POST') {
    if (!ctx.isAuthed) return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
    const body = await request.json().catch(() => ({}));
    const now = Date.now();
    const shortenedExp = now + REVIEW_APPROVED_TTL_MS;
    const ids = Array.isArray(body.ids) ? body.ids.map(x => String(x || '').trim()).filter(Boolean) : (body.id ? [String(body.id).trim()] : []);
    const slotIds = Array.isArray(body.slotIds) ? body.slotIds.map(x => String(x || '').trim()).filter(Boolean) : [];
    const batch = String(body.batch || '').trim();
    const allRows = [...sql.exec(`SELECT id, batch, slot, slot_key, video_key, thumb_key, sprite_key, expires_at FROM review_items WHERE room = ?`, room)];
    const matched = allRows.filter(r => (
      (ids.length && ids.includes(r.id)) ||
      (slotIds.length && (slotIds.includes(r.id) || slotIds.includes(r.slot) || (r.slot_key && slotIds.includes(r.slot_key)))) ||
      (batch && r.batch === batch)
    ));
    let updated = 0;
    for (const r of matched) {
      const newExp = Math.min(Number(r.expires_at || shortenedExp), shortenedExp);
      sql.exec(`UPDATE review_items SET approved_at = ?, expires_at = ? WHERE id = ?`, now, newExp, r.id);
      for (const k of [r.video_key, r.thumb_key, r.sprite_key]) {
        if (!isReviewKey(k)) continue;
        try {
          sql.exec(`UPDATE video_files SET approved_at = ?, expires_at = CASE WHEN expires_at > 0 AND expires_at < ? THEN expires_at ELSE ? END WHERE key = ?`, now, newExp, newExp, k);
        } catch (_) {}
      }
      updated++;
    }
    if (updated > 0 && typeof ctx?.scheduleAlarm === 'function') await ctx.scheduleAlarm();
    return jsonResp({ ok: true, approvedCount: updated, expiresAt: shortenedExp });
  }
  if (u.pathname === '/api/v1/review/asset' && request.method === 'PUT') {
    const ok = ctx.isAuthed || (await verifyReviewUploadSig(u, secret, sql, false));
    if (!ok) return jsonResp({ ok: false, error: 'Invalid or expired asset signature' }, 401);
    if (!isValidRoomName(room)) return jsonResp({ ok: false, error: 'Forbidden: invalid room' }, 403);
    const reqQueryRoom = u.searchParams.get('room');
    if (reqQueryRoom && reqQueryRoom !== room) {
      return jsonResp({ ok: false, error: 'Forbidden: cross-room review asset access denied' }, 403);
    }
    const reqRevisionId = String(u.searchParams.get('revisionId') || '').trim();
    const reqItemId = String(u.searchParams.get('itemId') || '').trim();
    if (sql && reqRevisionId) {
      const revOwner = [...sql.exec(`SELECT id, room FROM review_revisions WHERE id = ? LIMIT 1`, reqRevisionId)][0] || null;
      if (!revOwner || String(revOwner.room || '') !== room) {
        return jsonResp({ ok: false, error: 'Forbidden: revision does not belong to caller room' }, 403);
      }
    }
    if (sql && reqItemId) {
      const itemOwner = [...sql.exec(`SELECT id, room, group_id FROM review_items WHERE id = ? LIMIT 1`, reqItemId)][0] || null;
      if (!itemOwner || String(itemOwner.room || '') !== room) {
        return jsonResp({ ok: false, error: 'Forbidden: review item does not belong to caller room' }, 403);
      }
      if (scope && !scope.allowCrossGroup && scope.groupId && itemOwner.group_id && itemOwner.group_id !== scope.groupId) {
        return jsonResp({ ok: false, error: 'Forbidden: cross-group review asset access denied' }, 403);
      }
    }
    const batch = safeReviewSeg(u.searchParams.get('batch'));
    const slot = safeReviewSeg(u.searchParams.get('slot'));
    const kind = u.searchParams.get('kind') === 'sprite' ? 'sprite' : 'thumb';
    const latest = [...sql.exec(`SELECT id, version, group_id FROM review_items WHERE room = ? AND batch = ? AND slot = ? ORDER BY version DESC LIMIT 1`, room, batch, slot)][0];
    if (!latest) {
      const foreignItem = [...sql.exec(`SELECT id FROM review_items WHERE batch = ? AND slot = ? AND room != ? LIMIT 1`, batch, slot, room)][0];
      if (foreignItem) {
        return jsonResp({ ok: false, error: 'Forbidden: review item belongs to another room' }, 403);
      }
    } else if (scope && !scope.allowCrossGroup && scope.groupId && latest.group_id && latest.group_id !== scope.groupId) {
      return jsonResp({ ok: false, error: 'Forbidden: cross-group review asset access denied' }, 403);
    }
    const ver = Number(latest?.version || 1);
    const key = `review/${kind === 'sprite' ? 'sprites' : 'thumbs'}/${roomSeg}/${batch}/${slot}_v${ver}_${Date.now()}.webp`;
    const rawAssetCt = String(request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    const safeAssetCt = /^image\/(?:webp|png|jpeg|gif|avif)$/i.test(rawAssetCt) ? rawAssetCt : 'image/webp';
    await storeReviewObject(env, sql, key, request, safeAssetCt, { category: 'review', expiresAt: Date.now() + REVIEW_TTL_MS });
    if (latest) sql.exec(`UPDATE review_items SET ${kind === 'sprite' ? 'sprite_key' : 'thumb_key'} = ? WHERE id = ?`, key, latest.id);
    if (typeof ctx?.scheduleAlarm === 'function') await ctx.scheduleAlarm();
    return jsonResp({ ok: true, kind, key, url: await mediaUrl(key) });
  }
  if (u.pathname === '/api/v1/review/list' && request.method === 'GET') {
    if (!ctx.isAuthed) return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
    // Lazily purge expired review records so list stays clean even without cron
    await purgeExpiredReviewMedia(env, sql).catch(() => {});
    const cutoff = Date.now() - REVIEW_TTL_MS;
    const rows = [...sql.exec(`SELECT * FROM review_items WHERE room = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 500`, room, cutoff)];
    const items = await Promise.all(rows.map(async (r) => {
      const stageType = String(r.stage_type || 'final').trim().toLowerCase() === 'raw' ? 'raw' : 'final';
      const [cloudVideoUrl, thumbUrl, spriteUrl] = await Promise.all([
        mediaUrl(r.video_key),
        mediaUrl(r.thumb_key),
        mediaUrl(r.sprite_key)
      ]);
      return {
        id: r.id, batch: r.batch, slot: r.slot, stageType, slotKey: r.slot_key || `${r.batch}::${r.slot}::${stageType}`,
        consoleTaskId: r.console_task_id || '', platform: r.platform || '',
        version: r.version, title: r.title, account: r.account, prompt: r.prompt,
        size: r.size, storage: r.storage, createdAt: r.created_at, expiresAt: r.expires_at,
        cloudVideoUrl, thumbUrl, spriteUrl
      };
    }));
    if (u.searchParams.get('group') === 'batch') {
      const grouped = {};
      for (const it of items) (grouped[it.batch] ||= []).push(it);
      return jsonResp({ ok: true, grouped, total: items.length });
    }
    return jsonResp({ ok: true, items, total: items.length });
  }
  if (u.pathname === '/api/v1/review/revisions' && request.method === 'POST') {
    if (!ctx.isAuthed) return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
    const body = await request.json().catch(() => ({}));
    const batch = safeReviewSeg(body.batch, new Date().toISOString().slice(0, 10));
    const slot = safeReviewSeg(body.slot, 'S01');
    const version = Math.max(1, Number(body.version || 1) || 1);
    const comments = Array.isArray(body.comments) ? body.comments.slice(0, 200) : [];
    const annotations = Array.isArray(body.annotations) ? body.annotations.slice(0, 200).map((a, idx) => ({
      index: Number(a?.index) || (idx + 1),
      tool: String(a?.tool || 'box').slice(0, 24),
      color: String(a?.color || '').slice(0, 32),
      xPct: Number.isFinite(Number(a?.xPct)) ? Number(Number(a.xPct).toFixed(1)) : 0,
      yPct: Number.isFinite(Number(a?.yPct)) ? Number(Number(a.yPct).toFixed(1)) : 0,
      wPct: Number.isFinite(Number(a?.wPct)) ? Number(Number(a.wPct).toFixed(1)) : 0,
      hPct: Number.isFinite(Number(a?.hPct)) ? Number(Number(a.hPct).toFixed(1)) : 0,
      ...(a?.timecode ? { timecode: String(a.timecode).slice(0, 32) } : {}),
      ...(a?.timeSec != null && Number.isFinite(Number(a.timeSec)) ? { timeSec: Number(a.timeSec) } : {}),
      ...(a?.endSec != null && Number.isFinite(Number(a.endSec)) ? { endSec: Number(a.endSec) } : {})
    })) : [];
    const metaObj = {
      annotations,
      routeMode: String(body.routeMode || '').slice(0, 24),
      originAccountId: String(body.originAccountId || '').slice(0, 120),
      timecode: String(body.timecode || '').slice(0, 32),
      timeSec: body.timeSec != null && Number.isFinite(Number(body.timeSec)) ? Number(body.timeSec) : null,
      endSec: body.endSec != null && Number.isFinite(Number(body.endSec)) ? Number(body.endSec) : null
    };
    const tableText = String(body.tableText || '').slice(0, 50000);
    const rawImages = Array.isArray(body.images) ? body.images.slice(0, 16) : [];
    const ts = Date.now();
    const revisionId = `REV-${ts.toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const imageKeys = [];
    for (let i = 0; i < rawImages.length; i++) {
      const img = rawImages[i];
      const decoded = decodeReviewDataUrl(typeof img === 'string' ? img : img?.dataUrl);
      if (!decoded || !decoded.bytes.byteLength) continue;
      const ext = decoded.mime.includes('jpeg') || decoded.mime.includes('jpg') ? 'jpg' : (decoded.mime.includes('webp') ? 'webp' : 'png');
      const rawName = safeReviewSeg((typeof img === 'object' && img?.name) ? String(img.name).replace(/\.[^.]+$/, '') : `img${i + 1}`, `img${i + 1}`);
      const key = `review/revisions/${roomSeg}/${batch}/${revisionId}_${i + 1}_${rawName}.${ext}`;
      await storeReviewBytes(env, sql, key, decoded.bytes, decoded.mime || 'image/png');
      imageKeys.push(key);
    }
    const expiresAt = ts + REVIEW_TTL_MS;
    sql.exec(
      `INSERT INTO review_revisions (id, room, batch, slot, version, comments_json, image_keys_json, table_text, meta_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      revisionId, room, batch, slot, version, JSON.stringify(comments), JSON.stringify(imageKeys), tableText, JSON.stringify(metaObj), ts, expiresAt
    );
    if (typeof ctx?.scheduleAlarm === 'function') await ctx.scheduleAlarm();
    return jsonResp({
      ok: true,
      revisionId,
      batch,
      slot,
      version,
      annotations,
      routeMode: metaObj.routeMode,
      originAccountId: metaObj.originAccountId,
      timecode: metaObj.timecode,
      timeSec: metaObj.timeSec,
      endSec: metaObj.endSec,
      imageUrls: await Promise.all(imageKeys.map(mediaUrl)),
      expiresAt
    });
  }
  if ((u.pathname === '/api/v1/review/revisions' || u.pathname.startsWith('/api/v1/review/revisions/')) && request.method === 'GET') {
    if (!ctx.isAuthed) return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
    const idFromPath = u.pathname.startsWith('/api/v1/review/revisions/')
      ? decodeURIComponent(u.pathname.slice('/api/v1/review/revisions/'.length)).trim()
      : (u.searchParams.get('revisionId') || '').trim();
    const res = await queryReviewRevisions(u.origin, room, {
      revisionId: idFromPath,
      batch: u.searchParams.get('batch') || '',
      limit: u.searchParams.get('limit') || 10
    }, env, sql, secret);
    return jsonResp(res, res.ok ? 200 : 404);
  }
  if (u.pathname === '/api/v1/review/cleanup' && request.method === 'POST') {
    if (!ctx.isAuthed) return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
    const body = await request.json().catch(() => ({}));
    if (String(body.mode || '').toLowerCase() === 'all') {
      return jsonResp({ ok: false, error: '安全锁定：网络 MCP 已禁止清空全部审片库，请使用 approved / batch / slots / older_than 按需清理或在本机操作' }, 403);
    }
    let localRes = null;
    if (body.skipLocal !== true && typeof ctx.dispatchLocal === 'function') {
      localRes = await ctx.dispatchLocal(body).catch(() => null);
    }
    const cloudParams = (localRes && Array.isArray(localRes.deletedSlotIds) && String(body.mode || '').toLowerCase() === 'approved')
      ? { ...body, slotIds: localRes.deletedSlotIds }
      : body;
    const cloudRes = await cleanupReviewStore(env, sql, room, cloudParams);
    if (!cloudRes.ok) return jsonResp(cloudRes, 400);
    return jsonResp({
      ok: true,
      mode: cloudRes.mode,
      deletedVideos: Math.max(cloudRes.deletedVideos, Number(localRes?.deletedVideos || 0)),
      deletedRevisions: Math.max(cloudRes.deletedRevisions, Number(localRes?.deletedRevisions || 0)),
      deletedComments: Number(localRes?.deletedComments || 0),
      deletedR2Objects: cloudRes.deletedR2Objects,
      freedBytes: cloudRes.freedBytes
    });
  }
  return jsonResp({ ok: false, error: 'Not found' }, 404);
}

function inferAssetMimeType(name, provided = '') {
  const clean = String(provided || '').trim().split(';')[0].trim().toLowerCase();
  const unsafe = /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|(?:text|application)\/javascript)$/i;
  if (clean && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(clean) && !unsafe.test(clean)) return clean;
  const ext = String(name || '').toLowerCase().split('.').pop() || '';
  const map = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    mkv: 'video/x-matroska',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    srt: 'text/plain',
    vtt: 'text/vtt',
    txt: 'text/plain',
    json: 'application/json',
    pdf: 'application/pdf',
    zip: 'application/zip'
  };
  return map[ext] || 'application/octet-stream';
}

async function sha256BytesHex(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest('SHA-256', view);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function buildSignedAssetMediaUrl(origin, room, key, secret, ttlMs = TRANSFER_MEDIA_SIGN_TTL_MS) {
  if (!key) return '';
  const rn = room || 'singleton';
  const exp = Date.now() + ttlMs;
  const sig = await hmacHex(secret, `asset|${rn}|${key}|${exp}`);
  const encodedKey = key.split('/').map(encodeURIComponent).join('/');
  return `${origin}/api/v1/assets/media/${encodedKey}?room=${encodeURIComponent(rn)}&exp=${exp}&sig=${sig}`;
}

async function verifyAssetMediaSig(u, key, roomHeader, secret) {
  const roomParam = u.searchParams.get('room') || 'singleton';
  if (roomHeader && roomParam !== roomHeader) return false;
  if (!isValidRoomName(roomParam)) return false;
  const exp = Number(u.searchParams.get('exp') || 0);
  const sig = u.searchParams.get('sig') || '';
  if (!exp || Date.now() > exp || !sig || !secret) return false;
  const expected = await hmacHex(secret, `asset|${roomParam}|${key}|${exp}`);
  return timingSafeEq(sig, expected);
}

function clampTransferTtlMinutes(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return Math.round(TRANSFER_DEFAULT_TTL_MS / 60000);
  return Math.max(TRANSFER_MIN_TTL_MIN, Math.min(TRANSFER_MAX_TTL_MIN, Math.floor(n)));
}

async function verifyTransferUploadSig(u, secret, sql, consume = true) {
  const room = u.searchParams.get('room') || 'singleton';
  const key = u.searchParams.get('key') || '';
  const mimeType = u.searchParams.get('mimeType') || 'application/octet-stream';
  const sha256 = String(u.searchParams.get('sha256') || '').trim().toLowerCase();
  const exp = Number(u.searchParams.get('exp') || 0);
  const nonce = u.searchParams.get('nonce') || '';
  const ttlParam = u.searchParams.get('ttl') || '';
  const dadParam = u.searchParams.get('dad') || '';
  const sig = u.searchParams.get('sig') || '';
  if (!isValidRoomName(room) || !isTransferKey(key) || !exp || Date.now() > exp || !nonce || !sig || !secret) {
    return false;
  }
  const suffix = (ttlParam || dadParam) ? `|${ttlParam}|${dadParam}` : '';
  const expected = await hmacHex(secret, `transfer|${room}|${key}|${mimeType}|${sha256}|${exp}|${nonce}${suffix}`);
  if (!timingSafeEq(sig, expected)) return false;
  if (sql && consume) {
    if (![...sql.exec(`SELECT nonce FROM review_upload_tokens WHERE nonce = ?`, nonce)][0]) return false;
    sql.exec(`DELETE FROM review_upload_tokens WHERE nonce = ?`, nonce);
  }
  return true;
}

async function signAssetTransfers(origin, room, rawParams, secret, sql, env = null, scope = null) {
  const params = stripTransferLocalPaths(rawParams);
  if (sql) initReviewSchema(sql);
  const rn = room || 'singleton';
  const roomSeg = safeReviewSeg(rn, 'singleton');
  const scopeGroupId = scope?.groupId ? String(scope.groupId).trim() : '';
  if (scopeGroupId && !scope?.allowCrossGroup) {
    const reqGroup = String(params?.groupId || params?.targetGroup || '').trim();
    if (reqGroup && reqGroup !== scopeGroupId) {
      throw makeForbiddenError(`Forbidden: cross-group file transfer denied (${reqGroup} != ${scopeGroupId})`);
    }
  }
  const effectiveGroupId = scopeGroupId
    ? ((scope?.allowCrossGroup && String(params?.groupId || params?.targetGroup || '').trim()) || scopeGroupId)
    : '';
  const groupSeg = effectiveGroupId ? safeReviewSeg(effectiveGroupId, 'group') : '';
  const groupTransferPrefix = groupSeg ? `${REVIEW_TRANSFER_PREFIX}${roomSeg}/g_${groupSeg}/` : '';
  const rawFiles = Array.isArray(params?.files)
    ? params.files
    : ((params && typeof params === 'object' && (params.name || params.fileName || params.consoleTaskId || params.sha256)) ? [params] : []);
  if (!rawFiles.length || rawFiles.length > 50) {
    return { ok: false, error: 'files 必须为 1~50 个文件的数组' };
  }
  const topTtlMinutes = clampTransferTtlMinutes(params?.ttlMinutes);
  const topDeleteAfterDownload = params?.deleteAfterDownload === true;
  const now = Date.now();
  const dateStr = new Date(now).toISOString().slice(0, 10);
  const uploadExp = now + REVIEW_UPLOAD_SIGN_TTL_MS;
  const mediaExp = now + topTtlMinutes * 60 * 1000;
  const downloadUrlExp = now + TRANSFER_MEDIA_SIGN_TTL_MS;

  const signOne = async (item, idx) => {
    const it = (item && typeof item === 'object') ? item : { name: String(item || '') };
    const rawName = String(it.name || it.fileName || `asset_${idx + 1}.bin`).trim().slice(0, 160) || `asset_${idx + 1}.bin`;
    const safeName = safeReviewSeg(rawName, `asset_${idx + 1}.bin`);
    const mimeType = inferAssetMimeType(safeName, it.mimeType || it.contentType);
    const sha256 = isValidSha256Hex(it.sha256) ? String(it.sha256).trim().toLowerCase() : '';
    const consoleTaskId = String(it.consoleTaskId || it.taskId || '').trim().slice(0, 120);

    // 1) Content-addressed instant hit via DO SQLite cas_transfers (0ms zero-reupload)
    if (sql && sha256) {
      const casHit = [...sql.exec(
        `SELECT object_key, file_name, mime_type, size, storage, expires_at FROM cas_transfers WHERE room = ? AND sha256 = ? AND expires_at > ? LIMIT 1`,
        rn, sha256, now
      )][0] || null;
      const casGroupOk = !groupTransferPrefix || Boolean(casHit?.object_key && casHit.object_key.startsWith(groupTransferPrefix));
      if (casHit?.object_key && isTransferKey(casHit.object_key) && casGroupOk) {
        let stillPresent = false;
        if (env?.MUSE_FILES) {
          stillPresent = Boolean(await env.MUSE_FILES.head(casHit.object_key).catch(() => null));
        }
        if (!stillPresent) {
          const sqlRow = [...sql.exec(`SELECT key FROM video_files WHERE key = ? LIMIT 1`, casHit.object_key)][0];
          stillPresent = Boolean(sqlRow?.key);
        }
        if (stillPresent) {
          const downloadUrl = await buildSignedAssetMediaUrl(origin, rn, casHit.object_key, secret, TRANSFER_MEDIA_SIGN_TTL_MS);
          return {
            name: rawName,
            safeName,
            mimeType: casHit.mime_type || mimeType,
            sha256,
            ...(consoleTaskId ? { consoleTaskId } : {}),
            key: casHit.object_key,
            alreadyExists: true,
            uploadRequired: false,
            hitSource: 'cas_sha256',
            size: Number(casHit.size || 0),
            storage: casHit.storage || (env?.MUSE_FILES ? 'r2' : 'sqlite'),
            uploadUrl: '',
            downloadUrl,
            curlCommand: '',
            downloadUrlExpiresAt: downloadUrlExp,
            expiresAt: Number(casHit.expires_at || mediaExp)
          };
        }
        try { sql.exec(`DELETE FROM cas_transfers WHERE room = ? AND sha256 = ?`, rn, sha256); } catch (_) {}
      }
    }

    // 2) Zero-copy instant hit via consoleTaskId in review_items / video_files / R2
    if (consoleTaskId && !scopeGroupId) {
      let hitKey = '';
      let hitMime = mimeType;
      let hitSize = 0;
      let hitStorage = env?.MUSE_FILES ? 'r2' : 'sqlite';
      let hitExpiresAt = mediaExp;
      let hitSource = '';

      if (sql) {
        const revHit = [...sql.exec(
          `SELECT video_key, mime_type, size, storage, expires_at FROM review_items WHERE room = ? AND console_task_id = ? AND expires_at > ? ORDER BY version DESC, created_at DESC LIMIT 1`,
          rn, consoleTaskId, now
        )][0] || null;
        if (revHit?.video_key && !revHit.video_key.startsWith(REVIEW_PROTECTED_PREFIX)) {
          hitKey = revHit.video_key;
          hitMime = revHit.mime_type || mimeType;
          hitSize = Number(revHit.size || 0);
          hitStorage = revHit.storage || hitStorage;
          hitExpiresAt = Number(revHit.expires_at || mediaExp);
          hitSource = 'review_items';
        }
        if (!hitKey) {
          const vfHit = [...sql.exec(
            `SELECT key, mime_type, size, created_at FROM video_files WHERE key LIKE 'videos/' || ? || '/%' ORDER BY created_at DESC LIMIT 1`,
            consoleTaskId
          )][0] || null;
          if (vfHit?.key && !vfHit.key.startsWith(REVIEW_PROTECTED_PREFIX)) {
            hitKey = vfHit.key;
            hitMime = vfHit.mime_type || mimeType;
            hitSize = Number(vfHit.size || 0);
            hitStorage = 'sqlite';
            hitExpiresAt = Number(vfHit.created_at || now) + EPHEMERAL_MEDIA_TTL_MS;
            hitSource = 'video_files';
          }
        }
      }
      if (!hitKey && env?.MUSE_FILES && typeof env.MUSE_FILES.list === 'function') {
        const r2Prefix = rn === 'singleton' ? `videos/${consoleTaskId}/` : `${rn}/videos/${consoleTaskId}/`;
        const listed = await env.MUSE_FILES.list({ prefix: r2Prefix, limit: 1 }).catch(() => null);
        const firstObj = listed?.objects?.[0] || null;
        if (firstObj?.key && !firstObj.key.startsWith(REVIEW_PROTECTED_PREFIX)) {
          hitKey = (rn !== 'singleton' && firstObj.key.startsWith(`${rn}/`)) ? firstObj.key.slice(rn.length + 1) : firstObj.key;
          hitMime = firstObj.httpMetadata?.contentType || mimeType;
          hitSize = Number(firstObj.size || 0);
          hitStorage = 'r2';
          hitSource = 'r2_video_files';
        }
      }
      if (hitKey) {
        const downloadUrl = await buildSignedAssetMediaUrl(origin, rn, hitKey, secret, TRANSFER_MEDIA_SIGN_TTL_MS);
        return {
          name: rawName,
          safeName,
          mimeType: hitMime,
          ...(sha256 ? { sha256 } : {}),
          consoleTaskId,
          key: hitKey,
          alreadyExists: true,
          uploadRequired: false,
          hitSource,
          size: hitSize,
          storage: hitStorage,
          uploadUrl: '',
          downloadUrl,
          curlCommand: '',
          downloadUrlExpiresAt: downloadUrlExp,
          expiresAt: hitExpiresAt
        };
      }
    }

    // 3) Cache miss -> sign fresh one-time uploadUrl + signed downloadUrl under review/transfers/
    const itemTtlMinutes = it.ttlMinutes !== undefined ? clampTransferTtlMinutes(it.ttlMinutes) : topTtlMinutes;
    const itemDeleteAfterDownload = it.deleteAfterDownload !== undefined ? (it.deleteAfterDownload === true) : topDeleteAfterDownload;
    const itemMediaExp = now + itemTtlMinutes * 60 * 1000;
    const uid = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const key = groupSeg
      ? `${REVIEW_TRANSFER_PREFIX}${roomSeg}/g_${groupSeg}/${dateStr}/${uid}_${safeName}`
      : `${REVIEW_TRANSFER_PREFIX}${roomSeg}/${dateStr}/${uid}_${safeName}`;
    const nonce = crypto.randomUUID().replace(/-/g, '');
    if (sql) sql.exec(`INSERT OR REPLACE INTO review_upload_tokens (nonce, exp) VALUES (?, ?)`, nonce, uploadExp);
    const ttlStr = String(itemTtlMinutes);
    const dadStr = itemDeleteAfterDownload ? '1' : '0';
    const q = new URLSearchParams({
      room: rn,
      key,
      mimeType,
      name: rawName.slice(0, 120),
      exp: String(uploadExp),
      nonce,
      ttl: ttlStr,
      dad: dadStr
    });
    if (sha256) q.set('sha256', sha256);
    q.set('sig', await hmacHex(secret, `transfer|${rn}|${key}|${mimeType}|${sha256}|${uploadExp}|${nonce}|${ttlStr}|${dadStr}`));
    const uploadUrl = `${origin}/api/v1/assets/upload?${q.toString()}`;
    const downloadUrl = await buildSignedAssetMediaUrl(origin, rn, key, secret, TRANSFER_MEDIA_SIGN_TTL_MS);
    const curlCommand = `curl -fSL -T "${safeName}" -H "Content-Type: ${mimeType}" "${uploadUrl}"`;
    return {
      name: rawName,
      safeName,
      mimeType,
      ...(sha256 ? { sha256 } : {}),
      ...(consoleTaskId ? { consoleTaskId } : {}),
      key,
      ...(effectiveGroupId ? { groupId: effectiveGroupId } : {}),
      alreadyExists: false,
      uploadRequired: true,
      ttlMinutes: itemTtlMinutes,
      deleteAfterDownload: itemDeleteAfterDownload,
      uploadUrl,
      downloadUrl,
      curlCommand,
      uploadExpiresAt: uploadExp,
      downloadUrlExpiresAt: downloadUrlExp,
      expiresAt: itemMediaExp
    };
  };

  const results = await Promise.all(rawFiles.map(signOne));
  return {
    ok: true,
    storageBackend: env?.MUSE_FILES ? 'r2' : 'do-sqlite',
    ttlMinutes: topTtlMinutes,
    ttlHours: Number((topTtlMinutes / 60).toFixed(2)),
    deleteAfterDownload: topDeleteAfterDownload,
    downloadUrlTtlSec: Math.round(TRANSFER_MEDIA_SIGN_TTL_MS / 1000),
    ...(effectiveGroupId ? { groupId: effectiveGroupId } : {}),
    count: results.length,
    instantHits: results.filter(x => x.alreadyExists).length,
    files: results
  };
}

function applySafeMediaHeaders(headers, rawCt) {
  const cleanCt = String(rawCt || '').split(';')[0].trim().toLowerCase();
  const isSafeMedia = Boolean(
    cleanCt &&
    /^(?:video|image|audio)\/[a-z0-9.+-]+$/i.test(cleanCt) &&
    cleanCt !== 'image/svg+xml'
  );
  if (isSafeMedia) {
    headers.set('Content-Type', cleanCt);
  } else {
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Disposition', 'attachment');
  }
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
}

function sanitizeTaskIdSlug(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 120);
  return cleaned || String(Date.now());
}

async function serveAssetMedia(request, env, sql, key, room = 'singleton') {
  if (!key || key.startsWith(REVIEW_PROTECTED_PREFIX) || key.includes('..') || key.includes('\\')) {
    return jsonResp({ ok: false, error: 'Forbidden media key' }, 403);
  }
  if (isReviewKey(key)) {
    if (key.startsWith(REVIEW_TRANSFER_PREFIX)) {
      const expectedPrefix = `${REVIEW_TRANSFER_PREFIX}${safeReviewSeg(room, 'singleton')}/`;
      if (!key.startsWith(expectedPrefix)) {
        return jsonResp({ ok: false, error: 'Forbidden media key' }, 403);
      }
    }
    return serveReviewMedia(request, env, sql, key);
  }
  if (!key.startsWith('videos/')) {
    return jsonResp({ ok: false, error: 'Forbidden media key' }, 403);
  }
  const rangeHdr = request.headers.get('Range') || '';
  const rm = /^bytes=(\d+)-(\d*)$/i.exec(rangeHdr.trim());
  const rn = room || 'singleton';

  if (env?.MUSE_FILES) {
    const r2Key = rn === 'singleton' ? key : `${rn}/${key}`;
    const head = await env.MUSE_FILES.head(r2Key).catch(() => null);
    if (head) {
      const total = Number(head.size || 0);
      const start = rm ? Number(rm[1]) : 0;
      const end = rm && rm[2] ? Math.min(Number(rm[2]), total - 1) : Math.max(0, total - 1);
      if (rm && (start >= total || end < start)) {
        return new Response(null, { status: 416, headers: { ...corsHeaders(true), 'Content-Range': `bytes */${total}` } });
      }
      const length = total > 0 ? end - start + 1 : 0;
      const obj = request.method === 'HEAD' ? null : await env.MUSE_FILES.get(r2Key, rm ? { range: { offset: start, length } } : undefined);
      const h = new Headers({
        ...corsHeaders(true),
        'Accept-Ranges': 'bytes',
        'Content-Length': String(length),
        'Cache-Control': 'public, max-age=86400, immutable'
      });
      applySafeMediaHeaders(h, head.httpMetadata?.contentType || 'video/mp4');
      if (rm) h.set('Content-Range', `bytes ${start}-${end}/${total}`);
      return new Response(obj?.body || null, { status: rm ? 206 : 200, headers: h });
    }
  }
  if (!sql) return jsonResp({ ok: false, error: 'Media not found' }, 404);
  const meta = [...sql.exec(`SELECT mime_type, size, created_at FROM video_files WHERE key = ?`, key)][0];
  if (!meta) return jsonResp({ ok: false, error: 'Media not found' }, 404);
  const total = Number(meta.size || 0);
  const start = rm ? Number(rm[1]) : 0;
  const end = rm && rm[2] ? Math.min(Number(rm[2]), total - 1) : Math.max(0, total - 1);
  if (rm && (start >= total || end < start)) {
    return new Response(null, { status: 416, headers: { ...corsHeaders(true), 'Content-Range': `bytes */${total}` } });
  }
  const length = total > 0 ? end - start + 1 : 0;
  const h = new Headers({
    ...corsHeaders(true),
    'Accept-Ranges': 'bytes',
    'Content-Length': String(length),
    'Cache-Control': 'public, max-age=86400, immutable'
  });
  applySafeMediaHeaders(h, meta.mime_type || 'video/mp4');
  if (rm) h.set('Content-Range', `bytes ${start}-${end}/${total}`);
  if (request.method === 'HEAD' || length === 0) return new Response(null, { status: rm ? 206 : 200, headers: h });
  let idx = Math.floor(start / SQLITE_CHUNK_BYTES);
  const lastIdx = Math.floor(end / SQLITE_CHUNK_BYTES);
  const stream = new ReadableStream({
    pull(c) {
      if (idx > lastIdx) return c.close();
      const row = [...sql.exec(`SELECT data FROM video_chunks WHERE key = ? AND idx = ?`, key, idx)][0];
      if (!row?.data) return c.close();
      const chunk = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
      const base = idx * SQLITE_CHUNK_BYTES;
      c.enqueue(chunk.subarray(idx === Math.floor(start / SQLITE_CHUNK_BYTES) ? start - base : 0, idx === lastIdx ? end - base + 1 : chunk.byteLength));
      idx++;
    }
  });
  return new Response(stream, { status: rm ? 206 : 200, headers: h });
}

async function handleAssetsRequest(request, env, ctx) {
  const u = new URL(request.url);
  if (!u.pathname.startsWith('/api/v1/assets/')) return null;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(true) });

  const sql = ctx.sql;
  if (sql) initReviewSchema(sql);
  const room = request.headers.get('X-Flow-Room') || u.searchParams.get('room') || 'singleton';
  const secret = ctx.secret || env?.MUSE_API_TOKEN;
  if (!secret) return jsonResp({ ok: false, error: 'Asset signing secret unavailable' }, 500);

  const scope = ctx.scope || null;

  if (u.pathname === '/api/v1/assets/sign-transfer' && request.method === 'POST') {
    if (!ctx.isAuthed) return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
    const body = await request.json().catch(() => ({}));
    try {
      const res = await signAssetTransfers(u.origin, room, body, secret, sql, env, scope);
      return jsonResp(res, res.ok ? 200 : 400);
    } catch (err) {
      if (err && err.status === 403) return jsonResp({ ok: false, error: err.message }, 403);
      return jsonResp({ ok: false, error: String(err?.message || err) }, 400);
    }
  }

  if (u.pathname === '/api/v1/assets/upload' && request.method === 'PUT') {
    const ok = ctx.isAuthed || (await verifyTransferUploadSig(u, secret, sql, true));
    if (!ok) return jsonResp({ ok: false, error: 'Invalid or expired upload signature' }, 401);
    const key = u.searchParams.get('key') || '';
    const expectedPrefix = `${REVIEW_TRANSFER_PREFIX}${safeReviewSeg(room, 'singleton')}/`;
    if (!isTransferKey(key) || !key.startsWith(expectedPrefix)) {
      return jsonResp({ ok: false, error: 'Forbidden transfer key' }, 403);
    }
    if (scope && !scope.allowCrossGroup && scope.groupId) {
      const groupPrefix = `${REVIEW_TRANSFER_PREFIX}${safeReviewSeg(room, 'singleton')}/g_${safeReviewSeg(scope.groupId, 'group')}/`;
      if (!key.startsWith(groupPrefix)) {
        return jsonResp({ ok: false, error: 'Forbidden: cross-group file upload denied' }, 403);
      }
    }
    const contentLen = Number(request.headers.get('Content-Length') || 0);
    if (contentLen > MAX_TRANSFER_BYTES) {
      return jsonResp({ ok: false, error: `文件超出最大传输上限（${Math.round(MAX_TRANSFER_BYTES / 1048576)} MiB）` }, 413);
    }
    if (!env?.MUSE_FILES && contentLen > MAX_SQLITE_SINGLE_BYTES) {
      return jsonResp({ ok: false, error: `无 R2 兜底模式下单文件上限为 ${Math.round(MAX_SQLITE_SINGLE_BYTES / 1048576)} MiB` }, 413);
    }
    const fileName = String(u.searchParams.get('name') || key.split('/').pop() || 'asset.bin').slice(0, 160);
    const mimeType = inferAssetMimeType(fileName, request.headers.get('Content-Type') || u.searchParams.get('mimeType') || '');
    const declaredShaRaw = String(u.searchParams.get('sha256') || request.headers.get('X-Asset-Sha256') || '').trim().toLowerCase();
    const declaredSha = isValidSha256Hex(declaredShaRaw) ? declaredShaRaw : '';
    const ttlMinutes = clampTransferTtlMinutes(u.searchParams.get('ttl') || u.searchParams.get('ttlMinutes'));
    const deleteAfterDownload = u.searchParams.get('dad') === '1' || u.searchParams.get('deleteAfterDownload') === '1' || u.searchParams.get('deleteAfterDownload') === 'true';
    const ts = Date.now();
    const expiresAt = ts + ttlMinutes * 60 * 1000;
    const transferMetaOpts = { category: 'transfer', expiresAt, deleteAfterDownload };

    let stored;
    let finalSha = declaredSha;
    const SHA_INLINE_MAX_BYTES = 16 * 1024 * 1024; // Only buffer <= 16 MiB for inline SHA-256; stream larger bodies to prevent Worker OOM
    if (contentLen > SHA_INLINE_MAX_BYTES) {
      try {
        stored = await storeReviewObject(env, sql, key, request, mimeType, transferMetaOpts);
      } catch (storeErr) {
        return jsonResp({ ok: false, error: sanitizePublicError(storeErr, 'storage_error') }, storeErr?.status === 413 ? 413 : 500);
      }
    } else if (!env?.MUSE_FILES && !declaredSha && contentLen === 0) {
      // Unknown Content-Length without declared SHA: stream directly into 512 KiB SQLite chunks so chunked >50MiB never OOMs
      try {
        stored = await streamRequestBodyToSqlite(sql, key, request, mimeType, MAX_SQLITE_SINGLE_BYTES, transferMetaOpts);
      } catch (storeErr) {
        return jsonResp({ ok: false, error: sanitizePublicError(storeErr, 'storage_error') }, storeErr?.status === 413 ? 413 : 500);
      }
    } else {
      // Stream-read up to SHA_INLINE_MAX_BYTES; if body exceeds SHA_INLINE_MAX_BYTES mid-stream, enforce hard cap without OOM
      const maxAllowed = env?.MUSE_FILES ? MAX_TRANSFER_BYTES : MAX_SQLITE_SINGLE_BYTES;
      const reader = request.body && typeof request.body.getReader === 'function' ? request.body.getReader() : null;
      let buf = null;
      if (reader) {
        const parts = [];
        let total = 0;
        let overflowedInline = false;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          const view = value instanceof Uint8Array ? value : new Uint8Array(value);
          total += view.byteLength;
          if (total > maxAllowed) {
            try { await reader.cancel(); } catch (_) {}
            return jsonResp({ ok: false, error: `文件超出最大传输上限（${Math.round(maxAllowed / 1048576)} MiB）` }, 413);
          }
          if (!env?.MUSE_FILES && total > SHA_INLINE_MAX_BYTES) {
            overflowedInline = true;
            // Flush accumulated parts + remaining reader directly into 512 KiB SQLite chunks
            try {
              initReviewSchema(sql);
              enforceSqliteStorageBudget(sql, total);
              sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key);
              sql.exec(`DELETE FROM video_files WHERE key = ?`, key);
              const pending = new Uint8Array(SQLITE_CHUNK_BYTES);
              let pendingLen = 0;
              let chunkIdx = 0;
              const writeSlice = (arr) => {
                let off = 0;
                while (off < arr.byteLength) {
                  const take = Math.min(SQLITE_CHUNK_BYTES - pendingLen, arr.byteLength - off);
                  pending.set(arr.subarray(off, off + take), pendingLen);
                  pendingLen += take;
                  off += take;
                  if (pendingLen === SQLITE_CHUNK_BYTES) {
                    sql.exec(`INSERT INTO video_chunks (key, idx, data) VALUES (?, ?, ?)`, key, chunkIdx++, pending.slice(0));
                    pendingLen = 0;
                  }
                }
              };
              for (const p of parts) writeSlice(p);
              parts.length = 0;
              writeSlice(view);
              while (true) {
                const next = await reader.read();
                if (next.done) break;
                if (!next.value || !next.value.byteLength) continue;
                const nv = next.value instanceof Uint8Array ? next.value : new Uint8Array(next.value);
                total += nv.byteLength;
                if (total > maxAllowed) {
                  try { await reader.cancel(); } catch (_) {}
                  const err = new Error(`无 R2 兜底模式下单文件上限为 ${Math.round(MAX_SQLITE_SINGLE_BYTES / 1048576)} MiB`);
                  err.status = 413;
                  throw err;
                }
                writeSlice(nv);
              }
              if (pendingLen > 0) {
                sql.exec(`INSERT INTO video_chunks (key, idx, data) VALUES (?, ?, ?)`, key, chunkIdx++, pending.slice(0, pendingLen));
              }
              sql.exec(
                `INSERT INTO video_files (key, mime_type, size, created_at, expires_at, category, downloaded_at, delete_after_download, approved_at) VALUES (?, ?, ?, ?, ?, 'transfer', 0, ?, 0)`,
                key, mimeType, total, ts, expiresAt, deleteAfterDownload ? 1 : 0
              );
              enforceSqliteStorageBudget(sql, 0, { excludeKey: key });
              stored = { storage: 'sqlite', size: total };
            } catch (streamErr) {
              try { sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key); } catch (_) {}
              try { sql.exec(`DELETE FROM video_files WHERE key = ?`, key); } catch (_) {}
              return jsonResp({ ok: false, error: sanitizePublicError(streamErr, 'storage_error') }, streamErr?.status === 413 ? 413 : 500);
            }
            break;
          }
          parts.push(view);
        }
        if (!overflowedInline) {
          buf = new Uint8Array(total);
          let pos = 0;
          for (const p of parts) {
            buf.set(p, pos);
            pos += p.byteLength;
          }
        }
      } else {
        buf = new Uint8Array(await request.arrayBuffer());
      }
      if (buf !== null) {
        if (buf.byteLength > MAX_TRANSFER_BYTES) {
          return jsonResp({ ok: false, error: `文件超出最大传输上限（${Math.round(MAX_TRANSFER_BYTES / 1048576)} MiB）` }, 413);
        }
        if (!env?.MUSE_FILES && buf.byteLength > MAX_SQLITE_SINGLE_BYTES) {
          return jsonResp({ ok: false, error: `无 R2 兜底模式下单文件上限为 ${Math.round(MAX_SQLITE_SINGLE_BYTES / 1048576)} MiB` }, 413);
        }
        const actualSha = await sha256BytesHex(buf);
        if (declaredSha && declaredSha !== actualSha) {
          return jsonResp({ ok: false, error: 'SHA-256 校验不匹配，上传已拒绝' }, 400);
        }
        finalSha = actualSha;
        stored = await storeReviewBytes(env, sql, key, buf, mimeType, transferMetaOpts);
      }
    }

    if (sql && finalSha) {
      try {
        sql.exec(
          `INSERT OR REPLACE INTO cas_transfers (room, sha256, object_key, file_name, mime_type, size, storage, created_at, expires_at, delete_after_download, downloaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
          room, finalSha, key, fileName, mimeType, Number(stored.size || 0), stored.storage || (env?.MUSE_FILES ? 'r2' : 'sqlite'), ts, expiresAt, deleteAfterDownload ? 1 : 0
        );
      } catch (_) {}
    }
    if (typeof ctx?.scheduleAlarm === 'function') await ctx.scheduleAlarm();
    return jsonResp({
      ok: true,
      key,
      name: fileName,
      mimeType,
      size: stored.size,
      storage: stored.storage,
      sha256: finalSha,
      ttlMinutes,
      deleteAfterDownload,
      downloadUrl: await buildSignedAssetMediaUrl(u.origin, room, key, secret),
      expiresAt
    });
  }

  if (u.pathname.startsWith('/api/v1/assets/media/') && (request.method === 'GET' || request.method === 'HEAD')) {
    const key = u.pathname.slice('/api/v1/assets/media/'.length).split('/').map(safeDecodeUri).join('/');
    if (!key || key.startsWith(REVIEW_PROTECTED_PREFIX) || key.includes('..') || key.includes('\\')) {
      return jsonResp({ ok: false, error: 'Forbidden media key' }, 403);
    }
    if (scope && !scope.allowCrossGroup && scope.groupId && isTransferKey(key)) {
      const groupPrefix = `${REVIEW_TRANSFER_PREFIX}${safeReviewSeg(room, 'singleton')}/g_${safeReviewSeg(scope.groupId, 'group')}/`;
      if (!key.startsWith(groupPrefix)) {
        return jsonResp({ ok: false, error: 'Forbidden: cross-group file access denied' }, 403);
      }
    }
    const sigOk = ctx.isAuthed || (await verifyAssetMediaSig(u, key, room, secret));
    if (!sigOk) {
      return jsonResp({ ok: false, error: 'Forbidden: invalid or expired asset media signature' }, 403);
    }
    return serveAssetMedia(request, env, sql, key, room);
  }

  return jsonResp({ ok: false, error: 'Not found' }, 404);
}

function corsHeaders(allowCors = true) {
  const base = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  };
  if (!allowCors) return base;
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-BAM-Agent, X-Asset-Sha256',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
    ...base
  };
}

function jsonResp(data, status = 200, extraHeaders = {}, allowCors = true) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(allowCors),
      ...extraHeaders
    }
  });
}

async function timingSafeSecretEq(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(sa)),
    crypto.subtle.digest('SHA-256', enc.encode(sb))
  ]);
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(da, db);
  }
  const ua = new Uint8Array(da);
  const ub = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

function timingSafeEq(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const MUSE_FILES_PROXY_RE = /^https:\/\/muse\.ai\/files\/[A-Za-z0-9][A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]{4,}$/i;

function encodeBase64UrlUtf8(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64UrlUtf8(b64) {
  const raw = String(b64 || '').replace(/-/g, '+').replace(/_/g, '/');
  if (!raw || !/^[A-Za-z0-9+/=]+$/.test(raw)) return '';
  const pad = raw.length % 4 === 0 ? '' : '='.repeat(4 - (raw.length % 4));
  const bin = atob(raw + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function signMuseFileProxyUrl(origin, targetUrl, secret, ttlMs = 48 * 3600 * 1000, roomName = 'singleton') {
  const cleanUrl = String(targetUrl || '').trim();
  if (!origin || !secret || !MUSE_FILES_PROXY_RE.test(cleanUrl)) return '';
  const uParam = encodeBase64UrlUtf8(cleanUrl);
  const exp = Date.now() + Math.max(60000, Number(ttlMs) || 48 * 3600 * 1000);
  const sig = await hmacHex(secret, `muse-proxy|${uParam}|${exp}`);
  const roomSuffix = roomName && roomName !== 'singleton' ? `&room=${encodeURIComponent(roomName)}` : '';
  return `${String(origin).replace(/\/+$/, '')}/api/v1/proxy/muse-file?u=${uParam}&exp=${exp}&sig=${sig}${roomSuffix}`;
}

async function rewriteMuseTaskUrlsForProxy(data, origin, secret, roomName = 'singleton') {
  if (!data || typeof data !== 'object' || !origin || !secret) return data;
  const rewriteItem = async item => {
    if (!item || typeof item !== 'object') return;
    delete item.originVideoUrl;
    delete item.originImageUrl;
    const rawCandidate = [item.cloudVideoUrl, item.videoUrl].find(v => typeof v === 'string' && MUSE_FILES_PROXY_RE.test(v.trim()));
    if (rawCandidate) {
      const rawUrl = rawCandidate.trim();
      const proxyUrl = await signMuseFileProxyUrl(origin, rawUrl, secret, 48 * 3600 * 1000, roomName);
      if (proxyUrl) {
        item.proxyVideoUrl = proxyUrl;
        if (typeof item.videoUrl === 'string' && MUSE_FILES_PROXY_RE.test(item.videoUrl.trim())) {
          item.videoUrl = proxyUrl;
        }
        if (typeof item.cloudVideoUrl === 'string' && MUSE_FILES_PROXY_RE.test(item.cloudVideoUrl.trim())) {
          item.cloudVideoUrl = proxyUrl;
        }
      }
    }
    if (typeof item.imageUrl === 'string' && MUSE_FILES_PROXY_RE.test(item.imageUrl.trim())) {
      const rawImgUrl = item.imageUrl.trim();
      const proxyImgUrl = await signMuseFileProxyUrl(origin, rawImgUrl, secret, 48 * 3600 * 1000, roomName);
      if (proxyImgUrl) {
        item.proxyImageUrl = proxyImgUrl;
        item.imageUrl = proxyImgUrl;
      }
    }
  };
  if (Array.isArray(data.tasks)) {
    await Promise.all(data.tasks.map(rewriteItem));
  }
  await rewriteItem(data);
  return data;
}

async function handleMuseFileProxy(request, url, env) {
  let secret = String(env?.BRIDGE_SECRET || env?.OAUTH_SIGNING_SECRET || '').trim();
  if (!secret && env?.FLOW_HUB) {
    const roomParam = url.searchParams.get('room') || 'singleton';
    if (isValidRoomName(roomParam)) {
      try {
        const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName(roomParam));
        const r = await stub.fetch(new Request('https://internal/_internal/secret?name=fileSecret', {
          headers: { 'X-Flow-Internal': '1' }
        }));
        const j = await r.json().catch(() => null);
        if (j?.secret) secret = String(j.secret).trim();
      } catch (_) {}
    }
  }
  const uParam = String(url.searchParams.get('u') || '').trim();
  const exp = Number(url.searchParams.get('exp') || 0);
  const sig = String(url.searchParams.get('sig') || '').trim();
  if (!secret || !uParam || !exp || Date.now() > exp || !sig) {
    return jsonResp({ ok: false, error: 'Forbidden: invalid or expired muse proxy signature' }, 403);
  }
  const expected = await hmacHex(secret, `muse-proxy|${uParam}|${exp}`);
  if (!timingSafeEq(sig, expected)) {
    return jsonResp({ ok: false, error: 'Forbidden: invalid muse proxy signature' }, 403);
  }
  let targetUrl = '';
  try {
    targetUrl = decodeBase64UrlUtf8(uParam).trim();
  } catch (_) {
    targetUrl = '';
  }
  if (!MUSE_FILES_PROXY_RE.test(targetUrl)) {
    return jsonResp({ ok: false, error: 'Forbidden: proxy target must be https://muse.ai/files/*' }, 403);
  }
  const fwdHeaders = new Headers();
  for (const hName of ['range', 'if-none-match', 'if-modified-since']) {
    const val = request.headers.get(hName);
    if (val) fwdHeaders.set(hName, val);
  }
  fwdHeaders.set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36');

  let upstream = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let curUrl = targetUrl;
      let res = null;
      for (let hop = 0; hop <= 4; hop++) {
        let parsedCur;
        try { parsedCur = new URL(curUrl); } catch (_) {
          return jsonResp({ ok: false, error: 'Forbidden: invalid redirect target' }, 403);
        }
        if (parsedCur.protocol !== 'https:' || isBlockedWorkerHost(parsedCur.hostname, url.hostname)) {
          return jsonResp({ ok: false, error: `Forbidden: blocked proxy redirect target (${parsedCur.hostname})` }, 403);
        }
        res = await fetch(curUrl, {
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: fwdHeaders,
          redirect: 'manual'
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers?.get?.('location');
          if (res.body) { try { await res.body.cancel(); } catch (_) {} }
          if (!loc) break;
          curUrl = new URL(loc, curUrl).toString();
          if (hop === 4) {
            return jsonResp({ ok: false, error: 'Upstream muse.ai redirected too many times' }, 502);
          }
          continue;
        }
        break;
      }
      upstream = res;
      if (upstream && upstream.status !== 502 && upstream.status !== 503 && upstream.status !== 504) break;
    } catch (e) {
      lastErr = e;
    }
    if (attempt < 2) await new Promise(r => setTimeout(r, 600 * (attempt + 1)));
  }
  if (!upstream) {
    return jsonResp({ ok: false, error: 'Upstream muse.ai fetch failed' }, 502);
  }
  const respHeaders = new Headers();
  for (const hName of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'content-disposition']) {
    const val = upstream.headers.get(hName);
    if (val) respHeaders.set(hName, val);
  }
  if (!respHeaders.has('content-type')) respHeaders.set('content-type', 'video/mp4');
  respHeaders.set('cache-control', 'private, max-age=3600');
  respHeaders.set('x-bam-proxy', 'muse-file-stream');
  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: respHeaders
  });
}

async function sha256Base64Url(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function isSelfProvisionedKey(tok) {
  return /^fbk_[0-9a-f]{32,128}$/i.test(String(tok || '').trim());
}

async function deriveRoomName(tok) {
  const digest = await sha256Hex('flowbrowser-room-v1:' + String(tok || '').trim().toLowerCase());
  return 'room_' + digest.slice(0, 40);
}

function isValidRoomName(roomName) {
  return roomName === 'singleton' || /^room_[0-9a-f]{40}$/.test(String(roomName || ''));
}

const ALLOWED_DRIVE_UPLOAD_HOSTS = new Set([
  'googleapis.com',
  'www.googleapis.com',
  'script.google.com',
  'script.googleusercontent.com'
]);
const MAX_TRANSFER_BYTES = 300 * 1024 * 1024;
const AUTH_FAIL_WINDOW_MS = 60000;
const AUTH_FAIL_MAX = 12;
const AUTH_FAIL_5MIN_WINDOW_MS = 5 * 60 * 1000;
const AUTH_FAIL_5MIN_MAX = 20;
const AUTH_BLOCK_MS = 900000;
const OAUTH_TOKEN_TTL_MS = 7 * 86400000;
const SCOPED_TOKEN_PREFIX = 'bam_sc_';
const SCOPED_ROLES = new Set(['leader', 'member', 'file_only']);
const SCOPED_DEFAULT_TTL_SEC = 30 * 86400;
const SCOPED_MAX_TTL_SEC = 365 * 86400;
const blockedIpUntil = new Map();
const localIpFailState = new Map();

function getClientIp(request) {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp) return cfIp.trim().slice(0, 128);
  const xff = request.headers.get('X-Forwarded-For');
  if (xff) return xff.split(',')[0].trim().slice(0, 128);
  const internalIp = request.headers.get('X-Flow-Client-Ip');
  if (internalIp) return internalIp.trim().slice(0, 128);
  return 'unknown';
}

function getCookieValue(request, name) {
  const raw = request.headers.get('Cookie') || '';
  if (!raw || !name) return '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      const v = part.slice(idx + 1).trim();
      try { return decodeURIComponent(v); } catch (_) { return v; }
    }
  }
  return '';
}

function runWaitUntil(ctx, promise) {
  const p = Promise.resolve(promise).catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') {
    try { ctx.waitUntil(p); } catch (_) {}
  }
  return p;
}

function isIpBlockedFast(request) {
  const ip = getClientIp(request);
  const until = blockedIpUntil.get(ip) || 0;
  if (!until) return 0;
  const now = Date.now();
  if (until <= now) {
    blockedIpUntil.delete(ip);
    return 0;
  }
  return Math.max(1, Math.ceil((until - now) / 1000));
}

async function recordAuthFailure(request, env) {
  const ip = getClientIp(request);
  if (env?.FLOW_HUB) {
    try {
      const oauthStub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__sys_oauth__'));
      const res = await oauthStub.fetch(new Request('https://internal/_internal/oauth-guard', {
        method: 'POST',
        headers: { 'X-Flow-Internal': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip, op: 'fail' })
      })).then(r => r.json());
      if (res && res.blocked) {
        const sec = Math.max(1, Number(res.retryAfterSec) || Math.ceil(AUTH_BLOCK_MS / 1000));
        blockedIpUntil.set(ip, Date.now() + sec * 1000);
        return { blocked: true, retryAfterSec: sec };
      }
      return res || { blocked: false, retryAfterSec: 0 };
    } catch (_) {}
  }
  const now = Date.now();
  const prev = localIpFailState.get(ip) || { count1m: 0, reset1m: now + AUTH_FAIL_WINDOW_MS, count5m: 0, reset5m: now + AUTH_FAIL_5MIN_WINDOW_MS };
  if (prev.reset1m <= now) { prev.count1m = 0; prev.reset1m = now + AUTH_FAIL_WINDOW_MS; }
  if (prev.reset5m <= now) { prev.count5m = 0; prev.reset5m = now + AUTH_FAIL_5MIN_WINDOW_MS; }
  prev.count1m += 1;
  prev.count5m += 1;
  localIpFailState.set(ip, prev);
  if (prev.count1m >= AUTH_FAIL_MAX || prev.count5m >= AUTH_FAIL_5MIN_MAX) {
    const sec = Math.ceil(AUTH_BLOCK_MS / 1000);
    blockedIpUntil.set(ip, now + AUTH_BLOCK_MS);
    return { blocked: true, retryAfterSec: sec };
  }
  return { blocked: false, retryAfterSec: 0 };
}

async function querySysAuthPolicy(env, payload) {
  if (!env?.FLOW_HUB) return null;
  try {
    const oauthStub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__sys_oauth__'));
    const r = await oauthStub.fetch(new Request('https://internal/_internal/auth-policy', {
      method: 'POST',
      headers: { 'X-Flow-Internal': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {})
    }));
    return await r.json().catch(() => null);
  } catch (_) {
    return null;
  }
}

function sanitizeJsonPayload(val, depth = 0) {
  if (depth > 20 || val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(v => sanitizeJsonPayload(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = sanitizeJsonPayload(v, depth + 1);
  }
  return out;
}

const MAX_RPC_JSON_BYTES = 10 * 1024 * 1024;
async function readBoundedJson(request, maxBytes = MAX_RPC_JSON_BYTES) {
  const cl = Number(request.headers.get('Content-Length') || 0);
  if (cl > maxBytes) {
    const e = new Error('Payload Too Large');
    e.status = 413;
    throw e;
  }
  const raw = await request.text();
  if (raw.length > maxBytes || new TextEncoder().encode(raw).byteLength > maxBytes) {
    const e = new Error('Payload Too Large');
    e.status = 413;
    throw e;
  }
  if (!raw.trim()) return {};
  return sanitizeJsonPayload(JSON.parse(raw));
}

function isBlockedWorkerHost(hostname, selfHost = '') {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return true;
  if (selfHost && h === String(selfHost).trim().toLowerCase().replace(/\.+$/, '')) return true;
  if (
    h === 'localhost'
    || h.endsWith('.localhost')
    || h.endsWith('.local')
    || h.endsWith('.internal')
    || h.endsWith('.lan')
    || h.endsWith('.home')
    || h.endsWith('.corp')
    || h.endsWith('.localdomain')
  ) return true;
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true;
  if (
    h === '::'
    || h === '::1'
    || /^(?:0+:){7}0+$/.test(h)
    || h === '0:0:0:0:0:0:0:1'
    || /^::ffff:/i.test(h)
    || /^(?:[0:]+:)?ffff:/i.test(h)
    || /^f[cd][0-9a-f]{0,2}:/i.test(h)
    || /^fe[89ab][0-9a-f]:/i.test(h)
  ) return true;
  const parts4 = h.split('.');
  if (parts4.length === 4 && parts4.every(p => /^(?:0[0-7]*|0x[0-9a-f]+|\d+)$/i.test(p))) {
    const nums = parts4.map(p => (/^0x/i.test(p) ? parseInt(p, 16) : /^0\d+$/.test(p) ? parseInt(p, 8) : parseInt(p, 10)));
    if (nums.some(n => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    const [a, b] = nums;
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
  }
  return false;
}

function isAllowedDriveUploadUrl(rawUrl) {
  if (!rawUrl) return true;
  let u;
  try { u = new URL(String(rawUrl)); } catch (_) { return false; }
  return u.protocol === 'https:' && ALLOWED_DRIVE_UPLOAD_HOSTS.has(u.hostname.toLowerCase());
}

const ALLOWED_OAUTH_REDIRECT_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  'chatgpt.com',
  'chat.openai.com',
  'claude.ai',
  'cursor.sh',
  'cursor.com',
  'vscode.dev',
  'github.dev'
]);
const ALLOWED_OAUTH_REDIRECT_SUFFIXES = [
  '.openai.com',
  '.anthropic.com',
  '.meta.com',
  '.fb.com',
  '.facebook.com',
  '.google.com',
  '.cloudflare.com'
];

function isValidOAuthRedirectUri(rawUri, selfHost = '') {
  if (!rawUri) return false;
  let u;
  try { u = new URL(String(rawUri)); } catch (_) { return false; }
  const host = u.hostname.toLowerCase();
  if (u.protocol === 'http:') {
    return host === '127.0.0.1' || host === 'localhost';
  }
  if (u.protocol === 'https:') {
    if (isBlockedWorkerHost(host, selfHost)) return false;
    if (ALLOWED_OAUTH_REDIRECT_HOSTS.has(host)) return true;
    return ALLOWED_OAUTH_REDIRECT_SUFFIXES.some(sfx => host.endsWith(sfx));
  }
  return false;
}

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function safeDecodeUri(s) {
  try { return decodeURIComponent(String(s || '')); } catch (_) { return String(s || ''); }
}

async function putDriveChunkWithRetry(driveUploadUrl, chunkBuf, offset, end, totalBytes, selfHost = '') {
  const byteLen = chunkBuf.byteLength;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      let curUrl = String(driveUploadUrl || '');
      let putRes = null;
      for (let hop = 0; hop <= 4; hop++) {
        const parsed = new URL(curUrl);
        if (parsed.protocol !== 'https:' || isBlockedWorkerHost(parsed.hostname, selfHost) || !isAllowedDriveUploadUrl(curUrl)) {
          throw new Error(`安全拦截：Google Drive 上传目标非法 (${parsed.hostname})`);
        }
        putRes = await fetch(curUrl, {
          method: 'PUT',
          headers: {
            'Content-Length': String(byteLen),
            'Content-Range': `bytes ${offset}-${end}/${totalBytes}`
          },
          body: chunkBuf,
          redirect: 'manual'
        });
        if (putRes.status === 200 || putRes.status === 201 || putRes.status === 308) {
          return putRes;
        }
        if (putRes.status === 301 || putRes.status === 302 || putRes.status === 303 || putRes.status === 307) {
          const loc = putRes.headers?.get?.('location');
          if (putRes.body) { try { await putRes.body.cancel(); } catch (_) {} }
          if (!loc) break;
          curUrl = new URL(loc, curUrl).toString();
          if (hop === 4) {
            throw new Error('安全拦截：Google Drive 重定向次数过多');
          }
          continue;
        }
        break;
      }
      const errTxt = await putRes.text().catch(() => '');
      lastErr = new Error(`Google Drive 分片直传失败 HTTP ${putRes.status}: ${errTxt.slice(0, 140)}`);
      if (putRes.status !== 429 && putRes.status < 500) {
        throw lastErr;
      }
    } catch (e) {
      lastErr = e;
      if (/安全拦截|HTTP 4(?:00|01|03|04|10)\b/.test(String(e && e.message || ''))) {
        throw e;
      }
    }
    if (attempt < 3) {
      await new Promise(r => setTimeout(r, 800 * attempt));
    }
  }
  throw lastErr || new Error('Google Drive 分片直传失败');
}

async function safeWorkerFetch(targetUrl, init = {}, selfHost = '', maxHops = 4) {
  let cur = String(targetUrl || '');
  for (let hop = 0; hop <= maxHops; hop++) {
    const u = new URL(cur);
    if (u.protocol !== 'https:' || isBlockedWorkerHost(u.hostname, selfHost)) {
      throw new Error(`安全拦截：禁止访问非 HTTPS 或内网地址 (${u.hostname})`);
    }
    const res = await fetch(cur, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers?.get?.('location');
      if (res.body) { try { await res.body.cancel(); } catch (_) {} }
      if (!loc) return res;
      cur = new URL(loc, cur).toString();
      continue;
    }
    return res;
  }
  throw new Error('上游重定向次数过多');
}

async function resolveOAuthSecret(env) {
  const configured = String(env.OAUTH_SIGNING_SECRET || env.MUSE_API_TOKEN || env.BRIDGE_SECRET || '').trim();
  if (configured) return await sha256Hex('flowbrowser-oauth-v2:' + configured);
  if (env.FLOW_HUB) {
    try {
      const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__sys_oauth__'));
      const r = await stub.fetch(new Request('https://internal/_internal/secret?name=oauthSecret', {
        headers: { 'X-Flow-Internal': '1' }
      }));
      const j = await r.json().catch(() => null);
      if (j?.secret) return j.secret;
    } catch (_) {}
  }
  throw new Error('OAUTH_SIGNING_SECRET or FLOW_HUB is required for OAuth signing');
}

async function signJwtLike(secret, payload) {
  const body = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sig = await hmacHex(secret, body);
  return `fbm.${body}.${sig}`;
}

async function verifyJwtLike(secret, token) {
  if (!token || !token.startsWith('fbm.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = await hmacHex(secret, parts[1]);
  if (!timingSafeEq(expected, parts[2])) return null;
  try {
    const pad = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const data = JSON.parse(atob(pad));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch (_) {
    return null;
  }
}

async function verifySignedOAuthContainer(request, env) {
  const containerId = String(request?.headers?.get('X-BAM-OAuth-Container') || '').trim();
  const tsStr = String(request?.headers?.get('X-BAM-OAuth-Ts') || '').trim();
  const keyHash = String(request?.headers?.get('X-BAM-OAuth-KeyHash') || '').trim().toLowerCase();
  const sig = String(request?.headers?.get('X-BAM-OAuth-Sig') || '').trim().toLowerCase();
  if (!/^firefox-container-\d+$/.test(containerId)) return { verified: false, accountId: '', roomName: '' };
  if (!/^\d{10,16}$/.test(tsStr)) return { verified: false, accountId: '', roomName: '' };
  if (!/^[0-9a-f]{64}$/.test(sig)) return { verified: false, accountId: '', roomName: '' };
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60 * 1000) {
    return { verified: false, accountId: '', roomName: '' };
  }
  const msg = `${containerId}:${tsStr}`;
  const singleTenantOnly = String(env?.SINGLE_TENANT_ONLY || '').trim() === '1';

  // 1) Self-provisioned fbk_* private cloud: verify against Durable Object activeClientKeyHash
  if (/^[0-9a-f]{64}$/.test(keyHash)) {
    const expectedByHash = await hmacHex(keyHash, msg);
    if (timingSafeEq(expectedByHash, sig)) {
      const pol = await querySysAuthPolicy(env, { op: 'lookup', roomName: 'singleton', tokenHash: keyHash });
      if (pol && !pol.isRevoked) {
        if (!singleTenantOnly && pol.clientKeyRoom && isValidRoomName(pol.clientKeyRoom)) {
          const cPol = await querySysAuthPolicy(env, { op: 'lookup', roomName: pol.clientKeyRoom, tokenHash: keyHash });
          if (cPol && !cPol.isRevoked && cPol.activeClientKeyHash === keyHash) {
            return { verified: true, accountId: containerId, roomName: pol.clientKeyRoom };
          }
        }
        if (pol.activeClientKeyHash === keyHash) {
          return { verified: true, accountId: containerId, roomName: 'singleton' };
        }
      }
    }
  }

  // 2) Env secret fallback (MUSE_API_TOKEN / BRIDGE_SECRET): accept both sha256(sec) and raw sec HMAC keys
  const secrets = [env?.MUSE_API_TOKEN, env?.BRIDGE_SECRET]
    .map(s => String(s || '').trim())
    .filter(Boolean);
  for (const sec of secrets) {
    const secHash = await sha256Hex(sec);
    const expectedHashed = await hmacHex(secHash, msg);
    const expectedRaw = await hmacHex(sec, msg);
    if ((keyHash === secHash && timingSafeEq(expectedHashed, sig)) || timingSafeEq(expectedRaw, sig)) {
      const roomName = (!singleTenantOnly && isSelfProvisionedKey(sec)) ? await deriveRoomName(sec) : 'singleton';
      return { verified: true, accountId: containerId, roomName };
    }
  }
  return { verified: false, accountId: '', roomName: '' };
}

function base64UrlEncodeUtf8(str) {
  const bytes = new TextEncoder().encode(String(str));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecodeUtf8(b64u) {
  const pad = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function resolveScopedSigningSecret(env) {
  const base = await resolveOAuthSecret(env);
  return sha256Hex('flowbrowser-scoped-v1:' + base);
}

async function signScopedToken(env, claims) {
  const secret = await resolveScopedSigningSecret(env);
  const payloadB64 = base64UrlEncodeUtf8(JSON.stringify(claims));
  const sig = await hmacHex(secret, payloadB64);
  return `${SCOPED_TOKEN_PREFIX}${payloadB64}.${sig}`;
}

async function verifyScopedToken(env, token) {
  if (!token || !token.startsWith(SCOPED_TOKEN_PREFIX)) return null;
  const rest = token.slice(SCOPED_TOKEN_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || rest.indexOf('.', dot + 1) !== -1) return null;
  const payloadB64 = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  if (!payloadB64 || !/^[0-9a-f]{64}$/i.test(sig)) return null;
  let secret = '';
  try { secret = await resolveScopedSigningSecret(env); } catch (_) { return null; }
  const expected = await hmacHex(secret, payloadB64);
  if (!timingSafeEq(expected, sig.toLowerCase())) return null;
  try {
    const data = JSON.parse(base64UrlDecodeUtf8(payloadB64));
    if (!data || typeof data !== 'object') return null;
    if (!data.jti || !data.accountId) return null;
    if (Number(data.v) !== 2) {
      if (!data.groupId || !SCOPED_ROLES.has(data.role)) return null;
    }
    if (!data.exp || Date.now() > Number(data.exp)) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function makeForbiddenError(message) {
  const err = new Error(message || 'Forbidden');
  err.status = 403;
  return err;
}

function stripInternalFlowHeaders(headers) {
  if (!headers || typeof headers.keys !== 'function') return headers;
  const toDelete = [];
  for (const k of headers.keys()) {
    if (String(k).toLowerCase().startsWith('x-flow-')) toDelete.push(k);
  }
  for (const k of toDelete) headers.delete(k);
  return headers;
}

function applyScopeHeaders(headers, auth) {
  headers.delete('X-Flow-Scope-Role');
  headers.delete('X-Flow-Scope-Account');
  headers.delete('X-Flow-Scope-Group');
  headers.delete('X-Flow-Scope-Label');
  headers.delete('X-Flow-Scope-CrossGroup');
  headers.delete('X-Flow-Scope-Jti');
  headers.delete('X-Flow-Scope-V');
  if (!auth?.isScoped || !auth?.scope) return headers;
  const sc = auth.scope;
  headers.set('X-Flow-Scope-Role', String(sc.role || ''));
  headers.set('X-Flow-Scope-Account', String(sc.accountId || ''));
  headers.set('X-Flow-Scope-Group', String(sc.groupId || ''));
  headers.set('X-Flow-Scope-Label', encodeURIComponent(String(sc.label || sc.accountId || '')));
  headers.set('X-Flow-Scope-CrossGroup', sc.allowCrossGroup ? '1' : '0');
  headers.set('X-Flow-Scope-Jti', String(sc.jti || ''));
  headers.set('X-Flow-Scope-V', String(sc.v || 1));
  return headers;
}

function readScopeFromRequest(request) {
  const role = String(request.headers.get('X-Flow-Scope-Role') || '').trim();
  const accountId = String(request.headers.get('X-Flow-Scope-Account') || '').trim();
  const jti = String(request.headers.get('X-Flow-Scope-Jti') || '').trim();
  if (!accountId && (!role || !SCOPED_ROLES.has(role))) return null;
  if (role && !SCOPED_ROLES.has(role)) return null;
  if (!role && !jti) return null;
  const groupId = String(request.headers.get('X-Flow-Scope-Group') || '').trim();
  const label = safeDecodeUri(request.headers.get('X-Flow-Scope-Label') || '').trim() || accountId;
  const allowCrossGroup = role === 'leader' && request.headers.get('X-Flow-Scope-CrossGroup') === '1';
  const v = Number(request.headers.get('X-Flow-Scope-V') || 1) || 1;
  return { role: role || '', accountId, groupId, groupName: '', label, allowCrossGroup, jti, v };
}

function resolveLiveScopeFromWorkGroups(sql, room, scope) {
  if (!scope) return null;
  const accountId = String(scope.accountId || '').trim();
  if (!accountId || !sql) {
    return {
      ...scope,
      role: scope.role || 'member',
      groupId: scope.groupId || '',
      groupName: scope.groupName || '',
      label: scope.label || accountId
    };
  }
  const cache = readWorkGroupsCache(sql, room || 'singleton');
  const groups = Array.isArray(cache?.workGroups) ? cache.workGroups : [];
  for (const wg of groups) {
    if (!wg || typeof wg !== 'object') continue;
    const wgId = String(wg.id || wg.groupId || '').trim();
    const wgName = String(wg.name || wg.groupName || wgId || '').trim();
    const leaderId = String(wg.leaderId || '').trim();
    const memberIds = Array.isArray(wg.memberIds) ? wg.memberIds.map(x => String(x || '').trim()) : [];
    const memberLabels = (wg.memberLabels && typeof wg.memberLabels === 'object') ? wg.memberLabels : {};
    if (leaderId && leaderId === accountId) {
      return {
        ...scope,
        role: 'leader',
        groupId: wgId,
        groupName: wgName,
        label: String(wg.leaderLabel || memberLabels[accountId] || scope.label || accountId).trim(),
        allowCrossGroup: true
      };
    }
    if (memberIds.includes(accountId)) {
      return {
        ...scope,
        role: 'member',
        groupId: wgId,
        groupName: wgName,
        label: String(memberLabels[accountId] || scope.label || accountId).trim(),
        allowCrossGroup: false
      };
    }
  }
  return {
    ...scope,
    role: scope.role || 'member',
    groupId: scope.groupId || '',
    groupName: scope.groupName || '',
    label: scope.label || accountId
  };
}

function buildScopeSelfEnvelope(scope) {
  if (!scope) return null;
  const accountId = String(scope.accountId || '').trim();
  return {
    accountId,
    label: String(scope.label || accountId).trim(),
    role: String(scope.role || 'member').trim(),
    groupId: String(scope.groupId || '').trim(),
    groupName: String(scope.groupName || '').trim()
  };
}

function assertGroupMatch(scope, targetGroup, actionLabel = 'operation') {
  if (!scope) return;
  const tg = String(targetGroup || '').trim();
  if (!tg || tg === scope.groupId) return;
  if (scope.role === 'leader' && scope.allowCrossGroup) return;
  throw makeForbiddenError(`Forbidden: cross-group ${actionLabel} denied (${tg} != ${scope.groupId})`);
}

function assertScopedDispatchPayload(scope, args, actionLabel = 'dispatch') {
  if (!scope) return;
  const p = (args && typeof args === 'object') ? args : {};
  if (p.targetGroup) assertGroupMatch(scope, p.targetGroup, actionLabel);
  if (p.groupId) assertGroupMatch(scope, p.groupId, actionLabel);
  if (p.groupName && !p.groupId) assertGroupMatch(scope, p.groupName, actionLabel);
  if (Array.isArray(p.items)) {
    for (const item of p.items) {
      if (item && typeof item === 'object') {
        if (item.targetGroup) assertGroupMatch(scope, item.targetGroup, actionLabel);
        if (item.groupId) assertGroupMatch(scope, item.groupId, actionLabel);
        if (item.groupName && !item.groupId) assertGroupMatch(scope, item.groupName, actionLabel);
      }
    }
  }
}

const FILE_ONLY_ALLOWED_TOOLS = new Set(REVIEW_API_ENABLED ? ['bam_transfer_files', 'bam_get_review_upload_url'] : ['bam_transfer_files']);
const MEMBER_BLOCKED_TOOLS = new Set(['bam_dispatch_to_group', 'bam_set_group_rules']);

function assertScopedMcpToolAccess(scope, toolName, args = {}) {
  if (!scope) return;
  const role = scope.role;
  if (role === 'file_only') {
    if (!FILE_ONLY_ALLOWED_TOOLS.has(toolName)) {
      throw makeForbiddenError(`Forbidden: file_only token cannot invoke ${toolName}`);
    }
    if (toolName === 'bam_transfer_files') {
      assertScopedDispatchPayload(scope, args, 'file transfer');
    }
    return;
  }
  if (role === 'member') {
    if (MEMBER_BLOCKED_TOOLS.has(toolName)) {
      throw makeForbiddenError(`Forbidden: role=member cannot invoke admin tool ${toolName}`);
    }
  }
  if (toolName === 'bam_dispatch_to_group' || toolName === 'bam_talk_to_agent') {
    assertScopedDispatchPayload(scope, args, 'dispatch');
  } else if (toolName === 'bam_get_group_rules' || toolName === 'bam_set_group_rules') {
    assertScopedDispatchPayload(scope, args, 'group-rules');
  } else if (toolName === 'bam_transfer_files') {
    assertScopedDispatchPayload(scope, args, 'file transfer');
  }
}

function assertScopedRestAccess(scope, path, method, body = {}, query = {}) {
  if (!scope) return;
  const role = scope.role;
  const m = String(method || 'GET').toUpperCase();
  if (path === '/api/v1/software-update' || path.startsWith('/api/v1/software-update/')) {
    throw makeForbiddenError(`Forbidden: role=${role} cannot access software-update`);
  }
  if (path === '/api/v1/admin/feedback' || path.startsWith('/api/v1/admin/feedback/')) {
    throw makeForbiddenError(`Forbidden: role=${role} cannot access admin feedback`);
  }
  if (path.startsWith('/api/v1/auth/')) {
    if (role !== 'leader' || path !== '/api/v1/auth/revoke-token') {
      throw makeForbiddenError(`Forbidden: role=${role} cannot access ${path}`);
    }
  }
  if (role === 'file_only') {
    const allowedReview =
      path === '/api/v1/review/sign-upload' ||
      path === '/api/v1/review/upload' ||
      path === '/api/v1/review/asset' ||
      path.startsWith('/api/v1/review/media/');
    const allowed = path.startsWith('/api/v1/assets/') || allowedReview;
    if (!allowed) {
      throw makeForbiddenError(`Forbidden: file_only token cannot access ${path}`);
    }
    return;
  }
  if (role === 'member') {
    if (path === '/api/v1/accounts/action' || path === '/api/v1/accounts/manage') {
      throw makeForbiddenError(`Forbidden: role=member cannot access ${path}`);
    }
    if (path === '/api/v1/review/cleanup') {
      throw makeForbiddenError('Forbidden: role=member cannot access /api/v1/review/cleanup');
    }
    if (path === '/api/v1/team/dispatch' && m === 'POST') {
      throw makeForbiddenError('Forbidden: role=member cannot invoke /api/v1/team/dispatch');
    }
    if ((path === '/api/v1/team/group-rules' || path === '/api/v1/workbench/group-rules' || path === '/api/v1/workbench/work-groups') && m === 'POST') {
      throw makeForbiddenError(`Forbidden: role=member cannot modify ${path}`);
    }
  }
  if (path === '/api/v1/team/dispatch' && m === 'POST') {
    assertScopedDispatchPayload(scope, body, 'dispatch');
  } else if (path === '/api/v1/team/talk' && m === 'POST') {
    assertScopedDispatchPayload(scope, body, 'talk');
  } else if (path === '/api/v1/team/group-rules' || path === '/api/v1/workbench/group-rules') {
    assertScopedDispatchPayload(scope, m === 'POST' ? body : query, 'group-rules');
  }
}

const STATUS_STRIP_KEYS = new Set([
  'totalAccounts', 'enabledAccounts', 'healthyAccounts', 'readyAccounts', 'busyAccounts',
  'working', 'busyWorkers', 'poolSummary', 'totalKeys', 'okKeys', 'downloadDir',
  'googleDrive', 'museBridge', 'geminiOptimizer', 'softwareUpdate', 'version',
  'clientVersion', 'aiDocsSyncedAt', 'availableTools', 'aiNotes', 'tasksSummary',
  'activeSessions', 'cachedStatus', 'lastSnapshot', 'bridgeOnline', 'offlineQueuedBatches',
  'lastSeenAt', 'estimatedMinutes', 'ownerKeyId', 'ownerLabel', 'ownerMask', 'keys'
]);

const TTS_STRIP_KEYS = new Set([
  'usedKeyId', 'usedKeyMask', 'keyMask', 'ownerMask', 'ownerKeyId', 'ownerLabel',
  'savedAudioPath', 'savedSrtPath', 'savedTimestampsPath', 'localPath', 'outputPath'
]);

const BLOCKED_TASK_ACTIONS = new Set([
  'setrunning', 'setconcurrency', 'setautosendtoreview', 'start', 'stop', 'cleardone', 'clearall'
]);

const BLOCKED_LONG_TASK_ACTIONS = new Set(['setautoheal', 'saveconfig', 'runnow', 'logincheck']);

function sanitizeStatusPayload(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  if (raw.online === false && !raw.platforms) {
    return { ok: true, online: false, ready: false };
  }
  const stripObj = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (STATUS_STRIP_KEYS.has(k)) continue;
      out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? stripObj(v) : v;
    }
    return out;
  };
  return stripObj(raw);
}

function sanitizeVoicesPayload(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  const customVoicesRaw = Array.isArray(raw.customVoices) ? raw.customVoices : [];
  const customVoices = customVoicesRaw
    .filter(v => v && typeof v === 'object')
    .map(v => ({
      voice_id: v.voice_id || v.voiceId || v.id || '',
      name: v.name || ''
    }))
    .filter(v => v.voice_id || v.name);
  const premadeVoices = Array.isArray(raw.premadeVoices) ? raw.premadeVoices : [];
  const available = typeof raw.available === 'boolean'
    ? raw.available
    : (Number(raw.okKeys || 0) > 0 || Number(raw.availableQuota || 0) > 0 || premadeVoices.length > 0 || customVoices.length > 0);
  return {
    ok: raw.ok !== false,
    available,
    availableQuota: Number(raw.availableQuota || 0),
    quotaUnit: 'chars',
    premadeVoices,
    customVoices,
    ttsModels: Array.isArray(raw.ttsModels) ? raw.ttsModels : [],
    stsModels: Array.isArray(raw.stsModels) ? raw.stsModels : []
  };
}

function sanitizeTtsPayload(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(item => sanitizeTtsPayload(item));
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (TTS_STRIP_KEYS.has(k)) continue;
    if ((k === 'items' || k === 'results') && Array.isArray(v)) {
      out[k] = v.map(item => sanitizeTtsPayload(item));
    } else {
      out[k] = v;
    }
  }
  return out;
}

function sanitizePublicError(err, fallback = 'request_failed') {
  if (!err) return fallback;
  if (err.status === 403 || err.status === 400) {
    return String(err.message || fallback);
  }
  const msg = String(err?.message || err || '').trim();
  if (!msg) return fallback;
  if (
    err instanceof TypeError ||
    err instanceof ReferenceError ||
    err instanceof SyntaxError ||
    err instanceof RangeError ||
    /(?:SQLITE|ECONNREFUSED|ENOENT|ETIMEDOUT|at\s+\S+\s*\(|[A-Za-z]:\\|\/Users\/|\/home\/)/i.test(msg)
  ) {
    return fallback;
  }
  return msg.slice(0, 300);
}

function stripTransferLocalPaths(params) {
  if (!params || typeof params !== 'object') return params;
  const clean = { ...params };
  delete clean.localPath;
  if (Array.isArray(clean.files)) {
    clean.files = clean.files.map(f => {
      if (!f || typeof f !== 'object') return f;
      const copy = { ...f };
      delete copy.localPath;
      return copy;
    });
  }
  return clean;
}

async function resolveMuseAuth(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!m) return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false, isScoped: false, scope: null };
  const token = m[1].trim();
  const apiToken = String(env.MUSE_API_TOKEN || '').trim();
  const bridgeSecret = String(env.BRIDGE_SECRET || '').trim();
  const releasePubToken = String(env.RELEASE_PUBLISH_TOKEN || '').trim();
  const singleTenantOnly = String(env.SINGLE_TENANT_ONLY || '').trim() === '1';

  if (token.startsWith(SCOPED_TOKEN_PREFIX)) {
    const claims = await verifyScopedToken(env, token);
    if (!claims) {
      return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false, isScoped: false, scope: null };
    }
    const rm = isValidRoomName(claims.room) ? claims.room : 'singleton';
    const check = await querySysAuthPolicy(env, {
      op: 'check_scoped',
      roomName: rm,
      jti: claims.jti,
      accountId: claims.accountId,
      iat: Number(claims.iat || 0)
    });
    if (check?.revoked) {
      return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false, isScoped: false, scope: null };
    }
    const isV2 = Number(claims.v) === 2;
    return {
      ok: true,
      roomName: rm,
      isOwner: false,
      isReleasePublisher: false,
      isScoped: true,
      scope: {
        v: isV2 ? 2 : 1,
        jti: String(claims.jti),
        accountId: String(claims.accountId),
        groupId: isV2 ? '' : String(claims.groupId || ''),
        role: isV2 ? '' : String(claims.role || ''),
        label: isV2 ? String(claims.accountId) : String(claims.label || claims.accountId),
        allowCrossGroup: !isV2 && claims.role === 'leader' && Boolean(claims.allowCrossGroup)
      }
    };
  }

  const isReleasePublisher = Boolean(releasePubToken && await timingSafeSecretEq(token, releasePubToken));
  const isApiToken = Boolean(apiToken && await timingSafeSecretEq(token, apiToken));
  const isBridgeSecret = Boolean(bridgeSecret && await timingSafeSecretEq(token, bridgeSecret));
  const isJwt = token.startsWith('fbm.');
  const isTokenFbk = isSelfProvisionedKey(token);
  const isFbk = !singleTenantOnly && isTokenFbk;

  if (!isReleasePublisher && !isApiToken && !isBridgeSecret && !isJwt && !isTokenFbk) {
    return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false, isScoped: false, scope: null };
  }

  const tokenHash = await sha256Hex(token);

  if (isReleasePublisher) {
    return {
      ok: true,
      roomName: (!singleTenantOnly && isSelfProvisionedKey(token)) ? await deriveRoomName(token) : 'singleton',
      isOwner: true,
      isReleasePublisher: true
    };
  }

  if (isJwt) {
    const oauthSecret = await resolveOAuthSecret(env);
    const claims = await verifyJwtLike(oauthSecret, token);
    if (!claims || claims.scope !== 'mcp') {
      return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
    }
    if (claims.aud) {
      try {
        const reqOrigin = new URL(request.url).origin;
        if (String(claims.aud) !== `${reqOrigin}/mcp`) {
          return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
        }
      } catch (_) {
        return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
      }
    }
    const rm = isValidRoomName(claims.room) ? claims.room : 'singleton';
    const pol = await querySysAuthPolicy(env, { op: 'lookup', roomName: rm, tokenHash });
    if (pol && (Number(claims.gen) || 0) < (Number(pol.tokenGen) || 0)) {
      return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
    }
    if (claims.accountId) {
      const check = await querySysAuthPolicy(env, {
        op: 'check_scoped',
        roomName: rm,
        jti: String(claims.jti || 'oauth'),
        accountId: String(claims.accountId),
        iat: Number(claims.iat || 0)
      });
      if (check?.revoked) {
        return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false, isScoped: false, scope: null };
      }
      return {
        ok: true,
        roomName: rm,
        isOwner: false,
        isReleasePublisher: false,
        isScoped: true,
        scope: {
          v: 2,
          jti: String(claims.jti || 'oauth'),
          accountId: String(claims.accountId),
          groupId: '',
          role: '',
          label: String(claims.accountId),
          allowCrossGroup: false,
          exp: Number(claims.exp || 0)
        }
      };
    }
    return { ok: true, roomName: rm, isOwner: false, isReleasePublisher: false };
  }

  const candidateRoom = (!singleTenantOnly && isSelfProvisionedKey(token)) ? await deriveRoomName(token) : 'singleton';
  const pol = await querySysAuthPolicy(env, { op: 'lookup', roomName: candidateRoom, tokenHash });

  if (pol?.isRevoked) {
    return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
  }
  if (pol?.clientKeyRoom && isValidRoomName(pol.clientKeyRoom)) {
    const clientPol = pol.clientKeyRoom === candidateRoom
      ? pol
      : await querySysAuthPolicy(env, { op: 'lookup', roomName: pol.clientKeyRoom, tokenHash });
    if (clientPol?.isRevoked) {
      return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
    }
    if (clientPol?.activeClientKeyHash === tokenHash) {
      return { ok: true, roomName: pol.clientKeyRoom, isOwner: true, isReleasePublisher: false };
    }
    return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
  }

  if (isApiToken && !isBridgeSecret) {
    if (pol?.activeClientKeyHash && pol.activeClientKeyHash !== tokenHash) {
      return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
    }
    return { ok: true, roomName: candidateRoom, isOwner: true, isReleasePublisher: false };
  }

  if (isBridgeSecret) {
    return { ok: true, roomName: candidateRoom, isOwner: true, isReleasePublisher: false };
  }

  if (isFbk) {
    return { ok: true, roomName: candidateRoom, isOwner: true, isReleasePublisher: false };
  }

  return { ok: false, roomName: '', isOwner: false, isReleasePublisher: false };
}

async function resolveBridgeTokenAuth(rawToken, env) {
  const token = String(rawToken || '').trim();
  if (!token) return { ok: false, roomName: '', tokenHash: '', envBridgeAuthed: false };
  const singleTenantOnly = String(env.SINGLE_TENANT_ONLY || '').trim() === '1';
  const bridgeSecret = String(env.BRIDGE_SECRET || '').trim();
  const apiToken = String(env.MUSE_API_TOKEN || '').trim();
  const distinctOwnerSecrets = Boolean(bridgeSecret && apiToken && bridgeSecret !== apiToken);

  const isBridgeSecret = Boolean(bridgeSecret && await timingSafeSecretEq(token, bridgeSecret));
  const isApiToken = Boolean(apiToken && await timingSafeSecretEq(token, apiToken));

  // If distinct secrets exist, external MUSE_API_TOKEN (and OAuth fbm.*) MUST NEVER access /bridge/*
  if (distinctOwnerSecrets && isApiToken && !isBridgeSecret) {
    return { ok: false, roomName: '', tokenHash: '', envBridgeAuthed: false };
  }

  const isFbk = !singleTenantOnly && isSelfProvisionedKey(token);
  if (!isBridgeSecret && !(!distinctOwnerSecrets && isApiToken) && !isFbk) {
    return { ok: false, roomName: '', tokenHash: '', envBridgeAuthed: false };
  }

  const tokenHash = await sha256Hex(token);

  if (isBridgeSecret) {
    const rn = isFbk ? await deriveRoomName(token) : 'singleton';
    return { ok: true, roomName: rn, tokenHash, envBridgeAuthed: true };
  }

  // Reject any known derived client-only key or revoked key from calling /bridge/*
  const candidateRoom = isFbk ? await deriveRoomName(token) : 'singleton';
  const pol = await querySysAuthPolicy(env, { op: 'lookup', roomName: candidateRoom, tokenHash });
  if (pol?.isRevoked || pol?.isKnownClientKey) {
    return { ok: false, roomName: '', tokenHash: '', envBridgeAuthed: false };
  }

  if (!distinctOwnerSecrets && isApiToken) {
    return { ok: true, roomName: candidateRoom, tokenHash, envBridgeAuthed: false };
  }

  if (isFbk) {
    return { ok: true, roomName: candidateRoom, tokenHash, envBridgeAuthed: false };
  }
  return { ok: false, roomName: '', tokenHash: '', envBridgeAuthed: false };
}

async function resolveBridgeAuth(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!m) return { ok: false, roomName: '', tokenHash: '', envBridgeAuthed: false };
  return resolveBridgeTokenAuth(m[1].trim(), env);
}

async function resolveBridgeWsPreAuth(request, env) {
  const u = new URL(request.url);
  const authHdr = request.headers.get('Authorization') || '';
  const bearerM = /^Bearer\s+(.+)$/i.exec(authHdr.trim());
  const protoHdr = String(request.headers.get('Sec-WebSocket-Protocol') || '');
  const protos = protoHdr ? protoHdr.split(',').map(s => s.trim()).filter(Boolean) : [];
  let protoToken = '';
  let selectedProtocol = '';
  for (const p of protos) {
    if (/^(?:bearer|bam-auth|token)\.(.+)$/i.test(p)) {
      protoToken = RegExp.$1.trim();
      if (!selectedProtocol) selectedProtocol = p;
    } else if (!selectedProtocol) {
      selectedProtocol = p;
    }
  }
  const hasQuerySecret = Boolean(
    (u.searchParams.get('token') || '').trim() ||
    (u.searchParams.get('bridgeSecret') || '').trim()
  );
  if (hasQuerySecret) {
    return { ok: false, attempted: true, rejectedQuerySecret: true, roomName: '', tokenHash: '', envBridgeAuthed: false, selectedProtocol };
  }
  const rawToken = (bearerM ? bearerM[1].trim() : '') || protoToken;
  if (!rawToken) {
    return { ok: false, attempted: false, roomName: '', tokenHash: '', envBridgeAuthed: false, selectedProtocol };
  }
  const res = await resolveBridgeTokenAuth(rawToken, env);
  return { ...res, attempted: true, selectedProtocol };
}

function withRoomHeader(request, roomName) {
  const headers = new Headers(request.headers);
  headers.set('X-Flow-Room', roomName || 'singleton');
  return new Request(request, { headers });
}

// Stream sourceUrl -> Google Drive resumable uploadUrl in 8 MiB chunks AND Cloudflare R2 / Built-in SQLite Cloud Store
async function performCloudTransfer(body, env, originUrl, sqlMediaStore = null, roomName = 'singleton', signFileUrlFn = null, selfHost = '') {
  const { taskId, sourceUrl = '', base64Data = '', fileName, mimeType = 'video/mp4', driveUploadUrl = '', storeInMuseServer = true } = body || {};
  const hasDirectBase64 = typeof base64Data === 'string' && base64Data.trim().length > 0;
  if (!hasDirectBase64 && (!sourceUrl || !/^https:\/\//i.test(sourceUrl))) {
    throw new Error('sourceUrl 必须是有效的 HTTPS 媒体地址（或提供 base64Data）');
  }
  if (!hasDirectBase64) {
    const srcHost = new URL(sourceUrl).hostname.toLowerCase();
    if (isBlockedWorkerHost(srcHost, selfHost)) {
      throw new Error('sourceUrl 不允许指向本机或内网地址');
    }
  }
  if (driveUploadUrl && !isAllowedDriveUploadUrl(driveUploadUrl)) {
    throw new Error('安全拦截：driveUploadUrl 仅允许指向 Google 官方域名');
  }
  const assertValidMediaResponse = (res, bufSample = null) => {
    const finalUrl = String(res?.url || '');
    if (/accounts\.google\.com|\/ServiceLogin\b/i.test(finalUrl)) {
      throw new Error('上游媒体链接需要 Google 登录态（已重定向至谷歌登录页），拒绝保存为云端文件');
    }
    const ct = String(res?.headers?.get?.('content-type') || '').toLowerCase();
    if (ct && /^(text\/html|application\/xhtml)/i.test(ct) && /^(image|video|audio)\//i.test(String(mimeType || ''))) {
      throw new Error(`上游返回了 HTML 网页（${ct.split(';')[0]}）而非媒体文件，拒绝保存`);
    }
    if (bufSample && bufSample.byteLength >= 12) {
      const head = new TextDecoder('ascii', { fatal: false }).decode(new Uint8Array(bufSample, 0, Math.min(96, bufSample.byteLength))).trimStart().toLowerCase();
      if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
        throw new Error('上游返回内容为 HTML 网页（疑似登录页），拒绝保存为媒体文件');
      }
    }
  };

  const safeLeaf = String(fileName || 'video.mp4').replace(/[^A-Za-z0-9._-\u4e00-\u9fa5]/g, '_');
  const safeTaskId = sanitizeTaskIdSlug(taskId);
  const key = `videos/${safeTaskId}/${safeLeaf}`;
  const r2Key = roomName && roomName !== 'singleton' ? `${roomName}/${key}` : key;
  const useR2 = !!(storeInMuseServer && env.MUSE_FILES);
  const useSql = !!(storeInMuseServer && !useR2 && sqlMediaStore);
  const signUrl = async () => (typeof signFileUrlFn === 'function' ? await signFileUrlFn(key) : '');

  let cloudVideoUrl = '';
  let storageBackend = '';
  let driveUploaded = false;
  let driveMeta = null;
  let totalBytes = 0;

  if (hasDirectBase64) {
    const rawB64 = base64Data.includes(',') ? base64Data.slice(base64Data.indexOf(',') + 1) : base64Data;
    const bin = atob(rawB64.replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const fullBuf = bytes.buffer;
    totalBytes = fullBuf.byteLength;
    if (!(totalBytes > 0)) throw new Error('直传媒体数据大小为 0');
    if (totalBytes > MAX_TRANSFER_BYTES) {
      throw new Error(`媒体大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）`);
    }
    assertValidMediaResponse(null, fullBuf);
    if (useR2) {
      await env.MUSE_FILES.put(r2Key, fullBuf, { httpMetadata: { contentType: mimeType } });
      cloudVideoUrl = await signUrl();
      storageBackend = 'r2';
    } else if (useSql && totalBytes <= MAX_SQLITE_SINGLE_BYTES) {
      let sqlCommitted = false;
      try {
        sqlMediaStore.beginWrite(key, totalBytes);
        sqlMediaStore.appendBuffer(key, fullBuf, 0);
        sqlMediaStore.commitWrite(key, mimeType, totalBytes);
        sqlCommitted = true;
        cloudVideoUrl = await signUrl();
        storageBackend = 'do-sqlite';
      } finally {
        if (!sqlCommitted && sqlMediaStore?.abortWrite) sqlMediaStore.abortWrite(key);
      }
    }
    if (driveUploadUrl) {
      let offset = 0;
      while (offset < totalBytes) {
        const end = Math.min(offset + CHUNK_8MB, totalBytes) - 1;
        const slice = fullBuf.slice(offset, end + 1);
        const putRes = await putDriveChunkWithRetry(driveUploadUrl, slice, offset, end, totalBytes, selfHost);
        if (putRes.status === 200 || putRes.status === 201) {
          driveMeta = await putRes.json().catch(() => ({}));
          driveUploaded = true;
        }
        offset = end + 1;
      }
    }
    return { ok: true, key, cloudVideoUrl, bytes: totalBytes, storageBackend, driveUploaded, driveMeta };
  }

  // Probe upstream size via Range request first for large MP4 streaming
  const probe = await safeWorkerFetch(sourceUrl, { headers: { Range: 'bytes=0-0' } }, selfHost).catch(err => {
    if (/安全拦截|重定向/.test(String(err && err.message || ''))) throw err;
    return null;
  });
  if (probe) assertValidMediaResponse(probe);
  const cr = probe?.headers?.get('content-range') || '';
  const totalMatch = /\/(\d+)$/.exec(cr);
  const supportsRange = probe?.status === 206 && totalMatch && Number(totalMatch[1]) > 0;
  if (probe?.body) { try { await probe.body.cancel(); } catch (_) {} }

  const probeTotalBytes = supportsRange ? Number(totalMatch[1]) : 0;
  const canRangeMultipartR2 = Boolean(useR2 && probeTotalBytes > CHUNK_8MB && typeof env.MUSE_FILES.createMultipartUpload === 'function');
  const canRangeMemR2 = Boolean(useR2 && !canRangeMultipartR2 && probeTotalBytes <= 16 * 1024 * 1024);
  const useRangeBranch = supportsRange && (
    driveUploadUrl
    || useSql
    || (useR2 && probeTotalBytes > CHUNK_8MB && canRangeMultipartR2)
  );

  if (useRangeBranch) {
    totalBytes = probeTotalBytes;
    if (totalBytes > MAX_TRANSFER_BYTES) {
      throw new Error(`视频大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）`);
    }
    const canMultipartR2 = canRangeMultipartR2;
    const r2Chunks = canRangeMemR2 ? [] : null;
    const canSaveSql = Boolean((useSql || (useR2 && !canMultipartR2 && !r2Chunks && sqlMediaStore)) && totalBytes <= MAX_SQLITE_SINGLE_BYTES);
    let sqlChunkIdx = 0;
    let sqlStarted = false;
    let r2Multipart = null;
    const r2Parts = [];

    try {
      if (canMultipartR2) {
        r2Multipart = await env.MUSE_FILES.createMultipartUpload(r2Key, { httpMetadata: { contentType: mimeType } });
      } else if (canSaveSql) {
        sqlMediaStore.beginWrite(key, totalBytes);
        sqlStarted = true;
      }

      let offset = 0;
      let partNo = 1;
      while (offset < totalBytes) {
        const end = Math.min(offset + CHUNK_8MB, totalBytes) - 1;
        const expectedLen = end - offset + 1;
        const partRes = await safeWorkerFetch(sourceUrl, { headers: { Range: `bytes=${offset}-${end}` } }, selfHost);
        if (partRes.status !== 206 && !partRes.ok) {
          throw new Error(`拉取上游视频分片失败 HTTP ${partRes.status}`);
        }
        const buf = await partRes.arrayBuffer();
        if (buf.byteLength !== expectedLen) {
          throw new Error(`上游分片长度不符（期望 ${expectedLen}，实际 ${buf.byteLength}）`);
        }
        if (offset === 0) {
          assertValidMediaResponse(partRes, buf);
        }
        if (r2Multipart) {
          const uploadedPart = await r2Multipart.uploadPart(partNo++, buf);
          r2Parts.push(uploadedPart);
        } else if (r2Chunks) {
          r2Chunks.push(buf);
        } else if (canSaveSql) {
          sqlChunkIdx = sqlMediaStore.appendBuffer(key, buf, sqlChunkIdx);
        }

        if (driveUploadUrl) {
          const putRes = await putDriveChunkWithRetry(driveUploadUrl, buf, offset, end, totalBytes, selfHost);
          if (putRes.status === 200 || putRes.status === 201) {
            driveMeta = await putRes.json().catch(() => ({}));
            driveUploaded = true;
          }
        }
        offset = end + 1;
      }

      if (r2Multipart) {
        await r2Multipart.complete(r2Parts);
        r2Multipart = null;
        cloudVideoUrl = await signUrl();
        storageBackend = 'r2';
      } else if (r2Chunks && env.MUSE_FILES) {
        const merged = new Blob(r2Chunks, { type: mimeType });
        await env.MUSE_FILES.put(r2Key, merged, { httpMetadata: { contentType: mimeType } });
        cloudVideoUrl = await signUrl();
        storageBackend = 'r2';
      } else if (canSaveSql) {
        sqlMediaStore.commitWrite(key, mimeType, totalBytes);
        sqlStarted = false;
        cloudVideoUrl = await signUrl();
        storageBackend = 'do-sqlite';
      }
    } catch (streamErr) {
      if (sqlStarted && sqlMediaStore?.abortWrite) {
        sqlMediaStore.abortWrite(key);
      }
      if (r2Multipart && typeof r2Multipart.abort === 'function') {
        try { await r2Multipart.abort(); } catch (_) {}
      }
      throw streamErr;
    }
  } else {
    // Non-Range upstream or direct zero-RAM R2 streaming
    const fullRes = await safeWorkerFetch(sourceUrl, {}, selfHost);
    if (!fullRes.ok) throw new Error(`拉取上游视频失败 HTTP ${fullRes.status}`);
    assertValidMediaResponse(fullRes);
    const declaredLen = Number(fullRes.headers?.get?.('content-length') || 0);
    if (declaredLen > MAX_TRANSFER_BYTES) {
      try { await fullRes.body?.cancel?.(); } catch (_) {}
      throw new Error(`视频大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）`);
    }

    if (useR2 && !driveUploadUrl && fullRes.body && declaredLen > 0) {
      // Zero-RAM edge stream directly into R2 when Content-Length is known
      const putObj = await env.MUSE_FILES.put(r2Key, fullRes.body, { httpMetadata: { contentType: mimeType } });
      totalBytes = Number(putObj?.size || declaredLen);
      if (!(totalBytes > 0)) throw new Error('上游视频大小为 0');
      cloudVideoUrl = await signUrl();
      storageBackend = 'r2';
    } else if (useR2 && fullRes.body && typeof fullRes.body.getReader === 'function' && typeof env.MUSE_FILES.createMultipartUpload === 'function' && (declaredLen === 0 || declaredLen > CHUNK_8MB)) {
      // Streaming chunked reader -> R2 multipart upload (constant ~8 MiB RAM even when Content-Length is unknown or Drive upload is also active)
      const reader = fullRes.body.getReader();
      let r2Multipart = null;
      const r2Parts = [];
      let partNo = 1;
      let acc = new Uint8Array(CHUNK_8MB);
      let accLen = 0;
      let streamedTotal = 0;
      let driveOffset = 0;
      let checkedHead = false;

      const flushChunk = async (chunkView, isFinal) => {
        if (!chunkView.byteLength) return;
        const copyBuf = chunkView.buffer.slice(chunkView.byteOffset, chunkView.byteOffset + chunkView.byteLength);
        if (!checkedHead) {
          checkedHead = true;
          assertValidMediaResponse(fullRes, copyBuf);
        }
        if (isFinal && !r2Multipart) {
          await env.MUSE_FILES.put(r2Key, copyBuf, { httpMetadata: { contentType: mimeType } });
        } else {
          if (!r2Multipart) {
            r2Multipart = await env.MUSE_FILES.createMultipartUpload(r2Key, { httpMetadata: { contentType: mimeType } });
          }
          const uploadedPart = await r2Multipart.uploadPart(partNo++, copyBuf);
          r2Parts.push(uploadedPart);
        }
        if (driveUploadUrl && declaredLen > 0) {
          const end = driveOffset + copyBuf.byteLength - 1;
          const putRes = await putDriveChunkWithRetry(driveUploadUrl, copyBuf, driveOffset, end, declaredLen, selfHost);
          if (putRes.status === 200 || putRes.status === 201) {
            driveMeta = await putRes.json().catch(() => ({}));
            driveUploaded = true;
          }
          driveOffset = end + 1;
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          const view = value instanceof Uint8Array ? value : new Uint8Array(value);
          streamedTotal += view.byteLength;
          if (streamedTotal > MAX_TRANSFER_BYTES) {
            try { await reader.cancel(); } catch (_) {}
            throw new Error(`视频大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）`);
          }
          let pos = 0;
          while (pos < view.byteLength) {
            const take = Math.min(CHUNK_8MB - accLen, view.byteLength - pos);
            acc.set(view.subarray(pos, pos + take), accLen);
            accLen += take;
            pos += take;
            if (accLen === CHUNK_8MB) {
              await flushChunk(acc.subarray(0, accLen), false);
              accLen = 0;
            }
          }
        }
        if (!(streamedTotal > 0)) throw new Error('上游视频大小为 0');
        if (accLen > 0) {
          await flushChunk(acc.subarray(0, accLen), true);
          accLen = 0;
        }
        if (r2Multipart) {
          await r2Multipart.complete(r2Parts);
          r2Multipart = null;
        }
        totalBytes = streamedTotal;
        cloudVideoUrl = await signUrl();
        storageBackend = 'r2';
      } catch (streamErr) {
        if (r2Multipart && typeof r2Multipart.abort === 'function') {
          try { await r2Multipart.abort(); } catch (_) {}
        }
        throw streamErr;
      }
    } else {
      // Small files or non-streaming mocks
      if (declaredLen > 64 * 1024 * 1024) {
        try { await fullRes.body?.cancel?.(); } catch (_) {}
        throw new Error(`文件体积 ${Math.round(declaredLen / (1024 * 1024))} MiB 超过单次内存缓冲上限，需要 R2 存储桶支持流式传输`);
      }
      const fullBuf = await fullRes.arrayBuffer();
      totalBytes = fullBuf.byteLength;
      if (!(totalBytes > 0)) throw new Error('上游视频大小为 0');
      assertValidMediaResponse(fullRes, fullBuf);
      if (totalBytes > MAX_TRANSFER_BYTES) {
        throw new Error(`视频大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）`);
      }

      if (useR2) {
        await env.MUSE_FILES.put(r2Key, fullBuf, { httpMetadata: { contentType: mimeType } });
        cloudVideoUrl = await signUrl();
        storageBackend = 'r2';
      } else if (useSql && totalBytes <= MAX_SQLITE_SINGLE_BYTES) {
        let sqlCommitted = false;
        try {
          sqlMediaStore.beginWrite(key, totalBytes);
          sqlMediaStore.appendBuffer(key, fullBuf, 0);
          sqlMediaStore.commitWrite(key, mimeType, totalBytes);
          sqlCommitted = true;
          cloudVideoUrl = await signUrl();
          storageBackend = 'do-sqlite';
        } finally {
          if (!sqlCommitted && sqlMediaStore?.abortWrite) {
            sqlMediaStore.abortWrite(key);
          }
        }
      }

      if (driveUploadUrl) {
        let offset = 0;
        while (offset < totalBytes) {
          const end = Math.min(offset + CHUNK_8MB, totalBytes) - 1;
          const slice = fullBuf.slice(offset, end + 1);
          const putRes = await putDriveChunkWithRetry(driveUploadUrl, slice, offset, end, totalBytes, selfHost);
          if (putRes.status === 200 || putRes.status === 201) {
            driveMeta = await putRes.json().catch(() => ({}));
            driveUploaded = true;
          }
          offset = end + 1;
        }
      }
    }
  }

  return {
    ok: true,
    key,
    bytes: totalBytes,
    cloudVideoUrl,
    storageBackend,
    driveUploaded,
    driveMeta
  };
}

export class FlowBrowserHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.pendingRpc = new Map(); // id -> { req, resolve, timer }
    this.bridgeWaiters = new Set(); // resolve(requests)
    this.bridgeSockets = new Set(); // { ws, authed, lastSeenAt, roomName }
    this.lastBridgeSeenAt = 0;
    this.lastSnapshot = null;
    this._memSecrets = {};
    this._memKv = new Map();
    this._memAuthPolicies = new Map();
    this._memScopedRevocations = new Map();
    this._memClientKeyMap = new Map();
    this._csrfHandles = new Map();
    this._oauthFailures = new Map();
    this._oauthFailures5m = new Map();
    this._lastBoundClientKeyHash = '';
    this._multipartSessions = new Map();
    this._feedbackRateLimits = new Map();

    const initHub = () => {
      if (!ctx.storage?.sql) return;
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS kv_state (k TEXT PRIMARY KEY, v TEXT);
        CREATE TABLE IF NOT EXISTS offline_queue (id TEXT PRIMARY KEY, payload TEXT, created_at INTEGER);
        CREATE TABLE IF NOT EXISTS video_files (key TEXT PRIMARY KEY, mime_type TEXT, size INTEGER, created_at INTEGER);
        CREATE TABLE IF NOT EXISTS video_chunks (key TEXT, idx INTEGER, data BLOB, PRIMARY KEY (key, idx));
        CREATE TABLE IF NOT EXISTS oauth_failures (ip TEXT PRIMARY KEY, count INTEGER, reset_at INTEGER);
        CREATE TABLE IF NOT EXISTS oauth_csrf (handle TEXT PRIMARY KEY, exp INTEGER);
        CREATE TABLE IF NOT EXISTS used_jti (jti TEXT PRIMARY KEY, exp INTEGER);
        CREATE TABLE IF NOT EXISTS software_update_blobs (slot TEXT, idx INTEGER, data BLOB, PRIMARY KEY (slot, idx));
        CREATE TABLE IF NOT EXISTS user_feedback_reports (
          id TEXT PRIMARY KEY,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          version TEXT,
          os TEXT,
          note TEXT,
          top_category TEXT,
          error_count INTEGER DEFAULT 0,
          payload_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS feedback_rate_limits (
          ip TEXT PRIMARY KEY,
          timestamps_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      try {
        const rows = [...ctx.storage.sql.exec(`SELECT k, v FROM kv_state`)];
        for (const r of rows) {
          if (!r || !r.k) continue;
          this._memKv.set(r.k, r.v);
          if (r.k === 'lastSnapshot' && r.v) {
            try { this.lastSnapshot = JSON.parse(r.v); } catch (_) {}
          }
          if (r.k === 'lastBridgeSeenAt' && r.v) {
            this.lastBridgeSeenAt = Number(r.v) || 0;
          }
          if (r.k === 'fileSecret' && typeof r.v === 'string' && /^[0-9a-f]{64}$/i.test(r.v)) {
            this._memSecrets.fileSecret = r.v;
          }
          if (r.k.startsWith('auth_policy_') && typeof r.v === 'string') {
            try { this._memAuthPolicies.set(r.k.slice('auth_policy_'.length), JSON.parse(r.v)); } catch (_) {}
          }
          if (r.k.startsWith('scoped_revocations_') && typeof r.v === 'string') {
            try { this._memScopedRevocations.set(r.k.slice('scoped_revocations_'.length), JSON.parse(r.v)); } catch (_) {}
          }
          if (r.k.startsWith('client_key_room_') && typeof r.v === 'string') {
            this._memClientKeyMap.set(r.k.slice('client_key_room_'.length), r.v);
          }
        }
      } catch (_) {}
    };

    if (typeof ctx?.blockConcurrencyWhile === 'function') {
      ctx.blockConcurrencyWhile(initHub);
    } else {
      initHub();
    }
  }

  rotateSecret(name) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const fresh = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
    this._memSecrets[name] = fresh;
    this.saveKv(name, fresh);
    return fresh;
  }

  async scheduleCleanupAlarm(delayMs = EPHEMERAL_MEDIA_TTL_MS) {
    if (typeof this.ctx?.storage?.setAlarm !== 'function') return;
    try {
      const targetAt = Date.now() + Math.max(60000, Number(delayMs) || EPHEMERAL_MEDIA_TTL_MS);
      const existing = typeof this.ctx.storage.getAlarm === 'function'
        ? await this.ctx.storage.getAlarm().catch(() => null)
        : null;
      if (!existing || targetAt < Number(existing)) {
        await this.ctx.storage.setAlarm(targetAt);
      }
    } catch (_) {}
  }

  async cleanupExpiredMultipartSessions(now = Date.now()) {
    const expiredIds = new Map();
    for (const [id, sess] of this._multipartSessions.entries()) {
      if (!sess) continue;
      const exp = Number(sess.expiresAt || 0) || (Number(sess.createdAt || 0) + MULTIPART_UPLOAD_TTL_MS);
      if (exp <= now) expiredIds.set(id, sess);
    }
    const sql = this.ctx?.storage?.sql;
    let activeMinExpiresAt = 0;
    if (sql) {
      try {
        const rows = [...sql.exec(`SELECT k, v FROM kv_state WHERE k LIKE 'mp_upload_%'`)];
        for (const row of rows) {
          const id = String(row.k || '').slice('mp_upload_'.length);
          if (!id) continue;
          let sess = this._multipartSessions.get(id) || null;
          if (!sess && row.v) {
            try { sess = JSON.parse(row.v); } catch (_) { sess = null; }
          }
          if (!sess) {
            this.deleteKv(row.k);
            continue;
          }
          const exp = Number(sess.expiresAt || 0) || (Number(sess.createdAt || 0) + MULTIPART_UPLOAD_TTL_MS);
          if (exp <= now) {
            expiredIds.set(id, sess);
          } else if (!activeMinExpiresAt || exp < activeMinExpiresAt) {
            activeMinExpiresAt = exp;
          }
        }
      } catch (_) {}
    }
    for (const [, sess] of this._multipartSessions.entries()) {
      if (!sess || expiredIds.has(sess.uploadId)) continue;
      const exp = Number(sess.expiresAt || 0) || (Number(sess.createdAt || 0) + MULTIPART_UPLOAD_TTL_MS);
      if (exp > now && (!activeMinExpiresAt || exp < activeMinExpiresAt)) {
        activeMinExpiresAt = exp;
      }
    }
    let cleaned = 0;
    for (const [id, sess] of expiredIds.entries()) {
      try {
        if (sess.storageBackend === 'r2') {
          const handle = sess._r2Handle || (typeof this.env?.MUSE_FILES?.resumeMultipartUpload === 'function'
            ? this.env.MUSE_FILES.resumeMultipartUpload(sess.r2Key, sess.r2UploadId)
            : null);
          if (handle && typeof handle.abort === 'function') {
            await handle.abort().catch(() => {});
          }
        } else if (sess.storageBackend === 'do-sqlite') {
          this.getSqlMediaStore()?.abortWrite?.(sess.key);
        }
      } catch (_) {}
      this._multipartSessions.delete(id);
      this.deleteKv(`mp_upload_${id}`);
      cleaned++;
    }
    return { cleaned, activeMinExpiresAt };
  }

  async alarm() {
    const sql = this.ctx?.storage?.sql || null;
    await purgeExpiredReviewMedia(this.env, sql).catch(() => {});
    const mpCleanup = await this.cleanupExpiredMultipartSessions(Date.now()).catch(() => ({ cleaned: 0, activeMinExpiresAt: 0 }));
    if (sql) {
      try {
        sql.exec(`DELETE FROM video_chunks WHERE key NOT IN (SELECT key FROM video_files)`);
      } catch (_) {}
      try {
        const nowFb = Date.now();
        sql.exec(`DELETE FROM user_feedback_reports WHERE expires_at <= ?`, nowFb);
        sql.exec(`DELETE FROM feedback_rate_limits WHERE updated_at <= ?`, nowFb - FEEDBACK_RATE_WINDOW_MS);
      } catch (_) {}
    }
    if (sql && typeof this.ctx?.storage?.setAlarm === 'function') {
      try {
        const now = Date.now();
        const minEph = [...sql.exec(`SELECT MIN(created_at) AS m FROM video_files WHERE key NOT LIKE 'review/%'`)][0]?.m;
        const minVfExp = [...sql.exec(`SELECT MIN(expires_at) AS m FROM video_files WHERE expires_at > 0`)][0]?.m;
        const minVfRev = [...sql.exec(`SELECT MIN(created_at) AS m FROM video_files WHERE key LIKE 'review/%' AND COALESCE(expires_at, 0) = 0`)][0]?.m;
        const minRev = [...sql.exec(`SELECT MIN(expires_at) AS m FROM review_items`)][0]?.m;
        const minRevs = [...sql.exec(`SELECT MIN(expires_at) AS m FROM review_revisions`)][0]?.m;
        const minCas = [...sql.exec(`SELECT MIN(expires_at) AS m FROM cas_transfers`)][0]?.m;
        const minDisp = [...sql.exec(`SELECT MIN(expires_at) AS m FROM team_dispatches`)][0]?.m;
        const minFb = [...sql.exec(`SELECT MIN(expires_at) AS m FROM user_feedback_reports`)][0]?.m;
        const nextTimes = [];
        if (minEph) nextTimes.push(Number(minEph) + EPHEMERAL_MEDIA_TTL_MS);
        if (minVfExp) nextTimes.push(Number(minVfExp));
        if (minVfRev) nextTimes.push(Number(minVfRev) + REVIEW_TTL_MS);
        if (minRev) nextTimes.push(Number(minRev));
        if (minRevs) nextTimes.push(Number(minRevs));
        if (minCas) nextTimes.push(Number(minCas));
        if (minDisp) nextTimes.push(Number(minDisp));
        if (minFb) nextTimes.push(Number(minFb));
        if (mpCleanup?.activeMinExpiresAt) nextTimes.push(Number(mpCleanup.activeMinExpiresAt));
        if (nextTimes.length) {
          await this.ctx.storage.setAlarm(Math.max(now + 60000, Math.min(...nextTimes)));
        }
      } catch (_) {}
    }
  }

  getOrCreateSecret(name) {
    if (this._memSecrets[name]) return this._memSecrets[name];
    const sql = this.ctx.storage?.sql;
    if (sql) {
      try {
        const row = [...sql.exec(`SELECT v FROM kv_state WHERE k = ?`, name)][0];
        if (row && typeof row.v === 'string' && /^[0-9a-f]{64}$/i.test(row.v)) {
          this._memSecrets[name] = row.v;
          return row.v;
        }
      } catch (_) {}
    }
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const fresh = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
    this._memSecrets[name] = fresh;
    if (sql) {
      try {
        sql.exec(`INSERT OR REPLACE INTO kv_state (k, v) VALUES (?, ?)`, name, fresh);
      } catch (_) {}
    }
    return fresh;
  }

  async buildRoomSignedFileUrl(originUrl, key, roomName = 'singleton') {
    const exp = Date.now() + EPHEMERAL_MEDIA_TTL_MS;
    const rn = roomName || 'singleton';
    const secret = this.getOrCreateSecret('fileSecret');
    const sig = await hmacHex(secret, `${rn}|${key}|${exp}`);
    const encodedKey = key.split('/').map(encodeURIComponent).join('/');
    return rn === 'singleton'
      ? `${originUrl}/files/${encodedKey}?exp=${exp}&sig=${sig}`
      : `${originUrl}/files/${encodedKey}?room=${encodeURIComponent(rn)}&exp=${exp}&sig=${sig}`;
  }

  async verifyRoomFileRequest(request, key, roomParam = 'singleton') {
    const u = new URL(request.url);
    const headerRoom = request.headers.get('X-Flow-Room') || 'singleton';
    if (roomParam !== headerRoom || !isValidRoomName(roomParam)) return false;
    const exp = Number(u.searchParams.get('exp') || 0);
    const sig = u.searchParams.get('sig') || '';
    if (!exp || Date.now() > exp || !sig) return false;
    const secret = this.getOrCreateSecret('fileSecret');
    const expected = await hmacHex(secret, `${roomParam}|${key}|${exp}`);
    return timingSafeEq(sig, expected);
  }

  getSqlMediaStore() {
    const sql = this.ctx.storage?.sql;
    if (!sql) return null;
    return {
      beginWrite: (key, incomingBytes) => {
        sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key);
        sql.exec(`DELETE FROM video_files WHERE key = ?`, key);
        enforceSqliteStorageBudget(sql, incomingBytes);
      },
      appendBuffer: (key, arrayBuf, startIdx = 0) => {
        const bytes = new Uint8Array(arrayBuf);
        let idx = startIdx;
        for (let off = 0; off < bytes.byteLength; off += SQLITE_CHUNK_BYTES) {
          const slice = bytes.subarray(off, Math.min(off + SQLITE_CHUNK_BYTES, bytes.byteLength));
          sql.exec(`INSERT OR REPLACE INTO video_chunks (key, idx, data) VALUES (?, ?, ?)`, key, idx, slice);
          idx++;
        }
        return idx;
      },
      commitWrite: (key, mimeType, totalBytes) => {
        sql.exec(
          `INSERT OR REPLACE INTO video_files (key, mime_type, size, created_at) VALUES (?, ?, ?, ?)`,
          key,
          mimeType || 'video/mp4',
          totalBytes,
          Date.now()
        );
        void this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS);
      },
      abortWrite: (key) => {
        try {
          sql.exec(`DELETE FROM video_chunks WHERE key = ?`, key);
          sql.exec(`DELETE FROM video_files WHERE key = ?`, key);
        } catch (_) {}
      }
    };
  }

  async persistEphemeralTtsAudio(res, originUrl, roomName = 'singleton', keepBase64 = false) {
    if (!res || typeof res !== 'object') return res;
    let working = sanitizeTtsPayload(res);
    if (Array.isArray(working.items)) {
      working.items = await Promise.all(working.items.map(it => this.persistEphemeralTtsAudio(it, originUrl, roomName, keepBase64)));
    }
    if (Array.isArray(working.results)) {
      working.results = await Promise.all(working.results.map(it => this.persistEphemeralTtsAudio(it, originUrl, roomName, keepBase64)));
    }
    if (!working.ok && !working.base64 && !working.audioBase64 && !working.dataUrl && !working.audioDataUrl) {
      return working;
    }
    const rawSource = working.base64 || working.audioBase64 || working.dataUrl || working.audioDataUrl || '';
    if (typeof rawSource !== 'string' || !rawSource) return working;
    const cleanB64 = rawSource.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    if (!cleanB64) return working;

    const mime = String(working.mimeType || (/^data:([^;]+);base64,/i.exec(rawSource)?.[1]) || 'audio/wav');
    const ext = /mpeg|mp3/i.test(mime) ? 'mp3' : 'wav';
    const safeVoice = String(working.voice || 'tts').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24) || 'tts';
    const key = `tts/tts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}/${safeVoice}.${ext}`;

    try {
      const pad = cleanB64.endsWith('==') ? 2 : (cleanB64.endsWith('=') ? 1 : 0);
      const totalBytes = Math.max(0, Math.floor((cleanB64.length * 3) / 4) - pad);
      if (totalBytes > 0) {
        const bytes = new Uint8Array(totalBytes);
        const step = 65536; // multiple of 4 base64 chars = 49152 bytes
        let writePos = 0;
        for (let off = 0; off < cleanB64.length; off += step) {
          const bin = atob(cleanB64.slice(off, off + step));
          for (let i = 0; i < bin.length; i++) bytes[writePos++] = bin.charCodeAt(i);
        }
        const finalBytes = writePos === totalBytes ? bytes : bytes.subarray(0, writePos);
        const rn = roomName || 'singleton';
        let stored = false;
        if (this.env.MUSE_FILES) {
          const r2Key = rn === 'singleton' ? key : `${rn}/${key}`;
          await this.env.MUSE_FILES.put(r2Key, finalBytes, { httpMetadata: { contentType: mime } });
          stored = true;
        } else {
          const store = this.getSqlMediaStore();
          if (store && finalBytes.byteLength <= MAX_SQLITE_SINGLE_BYTES) {
            store.beginWrite(key, finalBytes.byteLength);
            store.appendBuffer(key, finalBytes.buffer.slice(finalBytes.byteOffset, finalBytes.byteOffset + finalBytes.byteLength), 0);
            store.commitWrite(key, mime, finalBytes.byteLength);
            stored = true;
          }
        }
        if (stored && originUrl) {
          const signedUrl = await this.buildRoomSignedFileUrl(originUrl, key, rn);
          const out = { ...working, audioUrl: signedUrl };
          if (!keepBase64) {
            delete out.base64;
            delete out.audioBase64;
            delete out.dataUrl;
            delete out.audioDataUrl;
          }
          return sanitizeTtsPayload(out);
        }
      }
    } catch (_) {}
    return working;
  }

  serveSqlFile(request, key) {
    const sql = this.ctx.storage?.sql;
    if (!sql) return jsonResp({ ok: false, error: 'SQLite storage unavailable' }, 404);
    const meta = [...sql.exec(`SELECT mime_type, size FROM video_files WHERE key = ?`, key)][0];
    if (!meta) return jsonResp({ ok: false, error: 'File not found' }, 404);

    const totalSize = Number(meta.size || 0);
    const mimeType = String(meta.mime_type || 'video/mp4');
    const rangeHdr = request.headers.get('Range') || '';
    const rm = /^bytes=(\d+)-(\d*)$/i.exec(rangeHdr.trim());

    let rangeStart = 0;
    let rangeEnd = Math.max(0, totalSize - 1);
    let isPartial = false;
    if (rm && totalSize > 0) {
      const reqStart = Number(rm[1]);
      const reqEnd = rm[2] ? Number(rm[2]) : totalSize - 1;
      if (reqStart >= totalSize || (rm[2] && reqEnd < reqStart)) {
        const unsatHeaders = new Headers(corsHeaders());
        unsatHeaders.set('Content-Range', `bytes */${totalSize}`);
        return new Response(null, { status: 416, headers: unsatHeaders });
      }
      rangeStart = reqStart;
      rangeEnd = Math.min(reqEnd, totalSize - 1);
      isPartial = true;
    }

    const contentLen = totalSize > 0 ? (rangeEnd - rangeStart + 1) : 0;
    const headers = new Headers(corsHeaders());
    applySafeMediaHeaders(headers, mimeType);
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Length', String(contentLen));
    if (isPartial) {
      headers.set('Content-Range', `bytes ${rangeStart}-${rangeEnd}/${totalSize}`);
    }
    if (request.method === 'HEAD' || contentLen === 0) {
      return new Response(null, { status: isPartial ? 206 : 200, headers });
    }

    const firstIdx = Math.floor(rangeStart / SQLITE_CHUNK_BYTES);
    const lastIdx = Math.floor(rangeEnd / SQLITE_CHUNK_BYTES);
    let curIdx = firstIdx;
    const stream = new ReadableStream({
      pull(controller) {
        if (curIdx > lastIdx) {
          controller.close();
          return;
        }
        const row = [...sql.exec(`SELECT data FROM video_chunks WHERE key = ? AND idx = ?`, key, curIdx)][0];
        if (!row || !row.data) {
          controller.close();
          return;
        }
        const chunk = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
        const globalChunkStart = curIdx * SQLITE_CHUNK_BYTES;
        const s = curIdx === firstIdx ? (rangeStart - globalChunkStart) : 0;
        const e = curIdx === lastIdx ? (rangeEnd - globalChunkStart + 1) : chunk.byteLength;
        controller.enqueue((s > 0 || e < chunk.byteLength) ? chunk.subarray(s, e) : chunk);
        curIdx++;
      }
    });
    return new Response(stream, { status: isPartial ? 206 : 200, headers });
  }

  loadKv(k, fallback = '') {
    if (this._memKv && this._memKv.has(k)) return this._memKv.get(k);
    if (!this.ctx.storage?.sql) return fallback;
    try {
      const row = [...this.ctx.storage.sql.exec(`SELECT v FROM kv_state WHERE k = ?`, k)][0];
      if (row && row.v !== undefined) {
        this._memKv?.set(k, row.v);
        return row.v;
      }
      return fallback;
    } catch (_) {
      return fallback;
    }
  }

  saveKv(k, val) {
    const strVal = typeof val === 'string' ? val : JSON.stringify(val);
    this._memKv?.set(k, strVal);
    if (!this.ctx.storage?.sql) return;
    try {
      this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO kv_state (k, v) VALUES (?, ?)`, k, strVal);
    } catch (_) {}
  }

  deleteKv(k) {
    this._memKv?.delete(k);
    if (!this.ctx.storage?.sql) return;
    try {
      this.ctx.storage.sql.exec(`DELETE FROM kv_state WHERE k = ?`, k);
    } catch (_) {}
  }

  enqueueOffline(id, reqObj) {
    if (!this.ctx.storage?.sql) return false;
    const expireBefore = Date.now() - EPHEMERAL_MEDIA_TTL_MS;
    this.ctx.storage.sql.exec(`DELETE FROM offline_queue WHERE created_at < ?`, expireBefore);
    this.ctx.storage.sql.exec(`INSERT INTO offline_queue (id, payload, created_at) VALUES (?, ?, ?)`, id, JSON.stringify(reqObj), Date.now());
    return true;
  }

  drainOfflineQueue() {
    if (!this.ctx.storage?.sql) return [];
    const expireBefore = Date.now() - EPHEMERAL_MEDIA_TTL_MS;
    this.ctx.storage.sql.exec(`DELETE FROM offline_queue WHERE created_at < ?`, expireBefore);
    const rows = [...this.ctx.storage.sql.exec(`SELECT id, payload FROM offline_queue ORDER BY created_at ASC LIMIT 20`)];
    if (rows.length) {
      for (const r of rows) {
        this.ctx.storage.sql.exec(`DELETE FROM offline_queue WHERE id = ?`, r.id);
      }
    }
    return rows.map(r => JSON.parse(r.payload));
  }

  offlineQueueCount() {
    if (!this.ctx.storage?.sql) return 0;
    const rows = [...this.ctx.storage.sql.exec(`SELECT COUNT(*) AS c FROM offline_queue`)];
    return Number(rows[0]?.c || 0);
  }

  getActiveBridgeSocket() {
    let best = null;
    for (const sock of [...this.bridgeSockets]) {
      if (!sock || !sock.ws || (sock.ws.readyState !== undefined && sock.ws.readyState !== 1)) {
        this.bridgeSockets.delete(sock);
        continue;
      }
      if (!sock.authed) continue;
      if (!best || Number(sock.lastSeenAt || 0) >= Number(best.lastSeenAt || 0)) {
        best = sock;
      }
    }
    return best;
  }

  hasActiveBridgeSocket() {
    return Boolean(this.getActiveBridgeSocket());
  }

  isBridgeOnline() {
    return this.hasActiveBridgeSocket() || this.bridgeWaiters.size > 0 || (Date.now() - this.lastBridgeSeenAt < 40000);
  }

  pushRequestsToBridge() {
    const sock = this.getActiveBridgeSocket();
    if (sock) {
      const batch = this.collectUndispatched();
      if (batch.length > 0) {
        try {
          sock.ws.send(JSON.stringify({ type: 'requests', requests: batch }));
          return true;
        } catch (_) {
          this.bridgeSockets.delete(sock);
          for (const req of batch) {
            const pending = this.pendingRpc.get(req.id);
            if (pending) pending.dispatched = false;
            else this.enqueueOffline(req.id, req);
          }
        }
      } else {
        return false;
      }
    }
    if (this.bridgeWaiters.size > 0) {
      const waiter = this.bridgeWaiters.values().next().value;
      this.bridgeWaiters.delete(waiter);
      const batch = this.collectUndispatched();
      waiter(batch);
      return batch.length > 0;
    }
    return false;
  }

  dispatchToBridge(method, path, query = {}, body = {}, timeoutMs = 25000, callerAgent = '') {
    const id = `rpc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const cleanAgent = String(callerAgent || '').trim().slice(0, 80);
    const reqObj = {
      id,
      method,
      path,
      query,
      body,
      source: 'muse',
      ...(cleanAgent ? { callerAgent: cleanAgent, headers: { 'X-BAM-Agent': cleanAgent } } : {})
    };

    // If home PC is currently offline and this is a batch/long-task submission, persist in offline queue!
    if (!this.isBridgeOnline() && method === 'POST' && ['/api/v1/batches', '/api/v1/tasks', '/api/v1/long-tasks'].includes(path)) {
      if (path === '/api/v1/long-tasks' && body && typeof body === 'object') {
        const hasBlockedSched =
          String(body.mode || '').trim().toLowerCase() === 'schedule' ||
          (body.everyMinutes !== undefined && body.everyMinutes !== null && String(body.everyMinutes).trim() !== '') ||
          Boolean(body.dailyAt) ||
          Boolean(body.routineOp);
        if (hasBlockedSched) {
          return Promise.reject(makeForbiddenError('Forbidden: schedule / routine long-task options are disabled'));
        }
      }
      if (this.enqueueOffline(id, reqObj)) {
        return Promise.resolve({
          ok: true,
          queuedOffline: true,
          offlineQueueId: id,
          message: '本机「火狐多账户管理」当前离线，已将任务安全存入云端待执行队列；您打开本机浏览器后将自动拉取并开始生成。'
        });
      }
    }

    if (!this.isBridgeOnline() && method === 'GET' && path === '/api/v1/status') {
      return Promise.resolve({
        ok: true,
        online: false,
        ready: false
      });
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(this.isBridgeOnline() ? '等待本机「火狐多账户管理」响应超时' : '本机「火狐多账户管理」未在线（请确认电脑上已打开火狐多账户管理并连上私人云）'));
      }, timeoutMs);

      this.pendingRpc.set(id, { req: reqObj, dispatched: false, resolve, reject, timer });
      this.pushRequestsToBridge();
    });
  }

  collectUndispatched() {
    const out = this.drainOfflineQueue();
    for (const entry of this.pendingRpc.values()) {
      if (!entry.dispatched) {
        entry.dispatched = true;
        out.push(entry.req);
      }
    }
    return out;
  }

  getLiveAiDocs() {
    if (this._memKv?.has('liveAiDocs')) this.deleteKv('liveAiDocs');
    if (this.cachedAiDocs !== undefined) return this.cachedAiDocs;
    if (!this.ctx || !this.ctx.storage) return null;
    const raw = this.loadKv('liveAiDocs_v2', '');
    if (!raw) {
      this.cachedAiDocs = null;
      return null;
    }
    try {
      this.cachedAiDocs = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_) {
      this.cachedAiDocs = null;
    }
    return this.cachedAiDocs;
  }

  saveLiveAiDocs(aiDocs, fallbackVersion = '') {
    if (this._memKv?.has('liveAiDocs')) this.deleteKv('liveAiDocs');
    if (!aiDocs || typeof aiDocs !== 'object' || typeof aiDocs.manual !== 'string' || !aiDocs.manual.trim()) return;
    const clean = {
      version: String(aiDocs.version || fallbackVersion || '1.14.0').slice(0, 32),
      updatedAt: Number(aiDocs.updatedAt) || Date.now(),
      syncedAt: Date.now(),
      quickDigest: String(aiDocs.quickDigest || '').slice(0, 2000),
      aiNotes: aiDocs.aiNotes && typeof aiDocs.aiNotes === 'object' ? aiDocs.aiNotes : {},
      manual: String(aiDocs.manual).slice(0, 128 * 1024),
      h3SkillGuide: String(aiDocs.h3SkillGuide || '').slice(0, 128 * 1024)
    };
    this.cachedAiDocs = clean;
    this.saveKv('liveAiDocs_v2', JSON.stringify(clean));
  }

  assertPlatformEnabledAndNormalizeBatchSpec(spec) {
    if (!spec || typeof spec !== 'object') return spec;
    const out = { ...spec };
    delete out.autoSendToReview;
    delete out.schedule;
    delete out.loginCheck;
    if (Array.isArray(out.segments)) {
      out.segments = out.segments.map(seg => {
        if (!seg || typeof seg !== 'object') return seg;
        const copy = { ...seg };
        delete copy.autoSendToReview;
        return copy;
      });
    }
    if (Array.isArray(out.items)) {
      out.items = out.items.map(it => {
        if (!it || typeof it !== 'object') return it;
        const copy = { ...it };
        delete copy.autoSendToReview;
        return copy;
      });
    }
    const plat = String(out.platform || '').trim().toLowerCase();
    const tier = String(out.tier || '').trim().toLowerCase();
    if (plat === 'flow' && tier === 'paid') {
      out.platform = 'flow_paid';
    } else if (plat === 'muse') {
      out.platform = 'muses';
    } else if (plat === 'muse_image') {
      out.platform = 'muses_image';
    }
    if (plat === 'higgsfield' || plat === 'dola') {
      throw new Error(`${plat === 'dola' ? 'Dola' : 'Higgsfield'} 已下架`);
    }
    if (plat === 'runninghub') {
      const rawMod = out.module === undefined || out.module === null ? '' : String(out.module).trim().toLowerCase();
      if (rawMod === 'qc_h3' || rawMod === 'h3' || rawMod === 'native_h3') {
        throw new Error('RunningHub 免费 H3 通道已下架，请改用 RunningHub 积分通道 (multi / mv / inf)、Dreamina (seedance_20_fast) 或 Colab H3');
      }
      if (!rawMod) {
        out.module = 'multi';
      }
    }
    return out;
  }

  assertAndNormalizeSubmissionArgs(args) {
    if (!args || typeof args !== 'object') return args;
    const isBlockedScheduleOpt =
      String(args.mode || '').trim().toLowerCase() === 'schedule' ||
      (args.everyMinutes !== undefined && args.everyMinutes !== null && String(args.everyMinutes).trim() !== '') ||
      Boolean(args.dailyAt) ||
      Boolean(args.routineOp);
    if (isBlockedScheduleOpt) {
      throw makeForbiddenError('Forbidden: schedule / routine long-task options are disabled');
    }
    const out = this.assertPlatformEnabledAndNormalizeBatchSpec(args);
    if (Array.isArray(out.batches)) {
      out.batches = out.batches.map(b => this.assertPlatformEnabledAndNormalizeBatchSpec(b));
    }
    if (out.batchTemplate && typeof out.batchTemplate === 'object') {
      out.batchTemplate = this.assertPlatformEnabledAndNormalizeBatchSpec(out.batchTemplate);
    }
    return out;
  }

  async handleTeamTalk(args = {}, roomName = 'singleton', callerAgent = '', scope = null) {
    const p = (args && typeof args === 'object') ? args : {};
    if (scope) assertScopedDispatchPayload(scope, p, 'talk');
    const target = String(p.target || '').trim();
    const message = String(p.message || '').trim();
    if (!target) throw new Error('bam_talk_to_agent 缺少必填参数 target');
    if (!message) throw new Error('bam_talk_to_agent 缺少必填参数 message');
    const enforcedAgent = scope ? String(scope.label || scope.accountId || '').trim().slice(0, 80) : '';
    const cleanAgent = enforcedAgent || String(callerAgent || p.fromAgent || '').trim().slice(0, 80);
    const payload = {
      ...p,
      target,
      message,
      ...(scope ? { fromAgent: enforcedAgent, callerAgent: enforcedAgent, callerAccountId: scope.accountId, callerGroupId: scope.groupId } : {}),
      ...(!scope && cleanAgent && !p.fromAgent ? { fromAgent: cleanAgent } : {}),
      ...(!scope && cleanAgent ? { callerAgent: cleanAgent } : {})
    };
    const out = await this.dispatchToBridge('POST', '/api/v1/team/talk', {}, payload, 50000, cleanAgent);
    const did = String(out?.dispatchId || p.dispatchId || '').trim();
    if (did && this.ctx.storage?.sql) {
      upsertTeamDispatch(this.ctx.storage.sql, roomName, {
        ...payload,
        ...(out && typeof out === 'object' ? out : {}),
        dispatchId: did,
        fromAgent: cleanAgent || payload.fromAgent || '',
        status: out?.status || (p.mode === 'async_task' ? 'running' : 'done'),
        replyText: out?.replyText || '',
        receipt: out?.receipt || null,
        receiptStatus: out?.receipt ? 'structured' : (out?.replyText ? 'text_reply' : '')
      });
      void this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS);
    }
    if (scope && out && typeof out === 'object' && !Array.isArray(out)) {
      return { ...out, _self: buildScopeSelfEnvelope(scope) };
    }
    return out;
  }

  async handleTeamDispatch(args = {}, roomName = 'singleton', callerAgent = '', scope = null) {
    const p = (args && typeof args === 'object') ? args : {};
    if (scope) assertScopedDispatchPayload(scope, p, 'dispatch');
    const enforcedAgent = scope ? String(scope.label || scope.accountId || '').trim().slice(0, 80) : '';
    const cleanAgent = enforcedAgent || String(callerAgent || p.fromAgent || '').trim().slice(0, 80);
    const payload = {
      ...p,
      ...(scope && !p.targetGroup && !p.groupId ? { targetGroup: scope.groupId } : {}),
      ...(scope ? { fromAgent: enforcedAgent, callerAgent: enforcedAgent, callerAccountId: scope.accountId, callerGroupId: scope.groupId } : {}),
      ...(!scope && cleanAgent && !p.fromAgent ? { fromAgent: cleanAgent } : {}),
      ...(!scope && cleanAgent ? { callerAgent: cleanAgent } : {})
    };
    const out = await this.dispatchToBridge('POST', '/api/v1/team/dispatch', {}, payload, 25000, cleanAgent);
    const sql = this.ctx.storage?.sql || null;
    let cachedAny = false;
    if (sql && Array.isArray(out?.dispatches) && out.dispatches.length > 0) {
      for (const item of out.dispatches.slice(0, 50)) {
        const itemDid = String(item?.dispatchId || item?.id || '').trim();
        if (!itemDid) continue;
        upsertTeamDispatch(sql, roomName, {
          ...payload,
          ...(item && typeof item === 'object' ? item : {}),
          dispatchId: itemDid,
          fromAgent: cleanAgent || payload.fromAgent || '',
          status: item?.status || 'running'
        });
        cachedAny = true;
      }
    }
    const did = String(out?.dispatchId || out?.dispatch?.dispatchId || out?.dispatch?.id || out?.id || '').trim();
    if (sql && did) {
      const nested = (out?.dispatch && typeof out.dispatch === 'object') ? out.dispatch : {};
      upsertTeamDispatch(sql, roomName, {
        ...payload,
        ...nested,
        ...(out && typeof out === 'object' ? out : {}),
        dispatchId: did,
        fromAgent: cleanAgent || payload.fromAgent || '',
        status: out?.status || nested.status || 'running'
      });
      cachedAny = true;
    }
    if (cachedAny) {
      void this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS);
    }
    if (scope && out && typeof out === 'object' && !Array.isArray(out)) {
      return { ...out, _self: buildScopeSelfEnvelope(scope) };
    }
    return out;
  }

  async handleTeamDispatchStatus(args = {}, roomName = 'singleton', callerAgent = '', scope = null) {
    const q = {};
    if (args?.dispatchId) q.dispatchId = String(args.dispatchId).trim();
    if (args?.batch) q.batch = String(args.batch).trim();
    if (args?.limit) q.limit = String(args.limit);
    if (scope?.accountId) q.callerAccountId = String(scope.accountId);
    const limit = Math.max(1, Math.min(50, Number(q.limit) || 20));
    const sql = this.ctx.storage?.sql || null;
    const cloudList = readTeamDispatches(sql, roomName, { ...q, limit });
    try {
      const localRes = await this.dispatchToBridge('GET', '/api/v1/team/dispatch', q, {}, 15000, callerAgent);
      const localList = Array.isArray(localRes?.dispatches)
        ? localRes.dispatches
        : (Array.isArray(localRes?.items)
          ? localRes.items
          : (localRes?.dispatch && typeof localRes.dispatch === 'object' ? [localRes.dispatch] : []));
      if (sql && localList.length) {
        for (const item of localList.slice(0, 50)) {
          upsertTeamDispatch(sql, roomName, item);
        }
      }
      const merged = mergeDispatchRecords(localList, cloudList, { dispatchId: q.dispatchId, batch: q.batch, limit });
      return {
        ...(localRes && typeof localRes === 'object' ? localRes : {}),
        ok: true,
        ...(q.dispatchId ? { dispatch: merged[0] || localRes?.dispatch || null } : {}),
        dispatches: merged,
        total: merged.length,
        sources: ['bridge', 'cloud_do']
      };
    } catch (bridgeErr) {
      return {
        ok: true,
        offlineFallback: true,
        bridgeError: 'bridge_unavailable',
        ...(q.dispatchId ? { dispatch: cloudList[0] || null } : {}),
        dispatches: cloudList,
        total: cloudList.length,
        sources: ['cloud_do']
      };
    }
  }

  async handleTeamReceipt(args = {}, roomName = 'singleton', callerAgent = '', scope = null) {
    const enforcedAgent = scope ? String(scope.label || scope.accountId || '').trim().slice(0, 80) : '';
    const cleanAgent = enforcedAgent || String(callerAgent || args?.executor || '').trim().slice(0, 80);
    const receipt = {
      ...(args && typeof args === 'object' ? args : {}),
      ...(!REVIEW_API_ENABLED ? { reviewApiDisabled: true } : {}),
      ...(enforcedAgent ? { executor: enforcedAgent, callerAgent: enforcedAgent, callerAccountId: scope.accountId, callerGroupId: scope.groupId } : {}),
      ...(!enforcedAgent && cleanAgent && !args?.executor ? { executor: cleanAgent } : {}),
      ...(!enforcedAgent && cleanAgent ? { callerAgent: cleanAgent } : {})
    };
    const rawDispId = String(receipt.dispatchId || '').trim();
    const rawRevId = String(receipt.revisionId || '').trim();
    if (!REVIEW_API_ENABLED && (/^REV-/i.test(rawDispId) || (!rawDispId && /^REV-/i.test(rawRevId)))) {
      return {
        ok: false,
        error: 'review_api_disabled',
        message: '当前版本已暂时关闭审片台接口，拒绝 REV- 审片修改单回执'
      };
    }
    if (!receipt.revisionId && receipt.dispatchId) {
      receipt.revisionId = String(receipt.dispatchId).trim();
    } else if (!receipt.dispatchId && receipt.revisionId && !/^REV-/i.test(rawRevId)) {
      receipt.dispatchId = rawRevId;
    }
    const sql = this.ctx.storage?.sql || null;
    const cached = REVIEW_API_ENABLED ? saveRevisionReceipt(sql, roomName, receipt) : null;
    const cloudDispatch = applyReceiptToTeamDispatch(sql, roomName, {
      ...receipt,
      cloudReceiptId: cached?.receiptId || ''
    });
    if (sql) void this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS);

    const queueReceiptForSync = () => {
      const qId = `rcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      this.enqueueOffline(qId, {
        id: qId,
        method: 'POST',
        path: '/api/v1/team/receipt',
        query: {},
        body: receipt,
        source: 'muse',
        ...(cleanAgent ? { callerAgent: cleanAgent, headers: { 'X-BAM-Agent': cleanAgent } } : {})
      });
      return qId;
    };

    const recordedFallback = (bridgeError = '') => {
      const offlineQueueId = queueReceiptForSync();
      return {
        ok: true,
        status: 'recorded',
        receiptStatus: receipt.status || 'done',
        cloudSynced: true,
        offlineCached: true,
        queuedForBridgeSync: true,
        offlineQueueId,
        cloudReceiptId: cached?.receiptId || null,
        revisionId: receipt.revisionId || '',
        dispatchId: cloudDispatch?.dispatchId || receipt.dispatchId || receipt.revisionId || null,
        cloudDispatchStatus: cloudDispatch?.status || receipt.status || 'done',
        ...(bridgeError ? { bridgeError } : {}),
        note: '回执已落盘云端 DO SQLite 并加入离线补同步队列，本机空闲/重连后将自动补同步，组长可即时查询'
      };
    };

    if (!this.isBridgeOnline()) {
      return recordedFallback('bridge_offline');
    }

    try {
      const out = await this.dispatchToBridge('POST', '/api/v1/team/receipt', {}, receipt, 3500, cleanAgent);
      return {
        ...(out && typeof out === 'object' ? out : {}),
        ok: true,
        cloudSynced: true,
        cloudReceiptId: cached?.receiptId || null,
        revisionId: receipt.revisionId || '',
        dispatchId: out?.dispatchId || cloudDispatch?.dispatchId || receipt.dispatchId || receipt.revisionId || null,
        cloudDispatchStatus: cloudDispatch?.status || receipt.status || null
      };
    } catch (_) {
      return recordedFallback('bridge_unavailable');
    }
  }

  async callMcpTool(name, args = {}, originUrl = 'https://internal', roomName = 'singleton', callerAgent = '', scope = null) {
    if (scope) {
      assertScopedMcpToolAccess(scope, name, args || {});
    }
    const effectiveAgent = scope ? String(scope.label || scope.accountId || '').trim().slice(0, 80) : callerAgent;
    const hasRetiredBatch = Array.isArray(args?.batches) && args.batches.some(b => ['higgsfield', 'dola'].includes(String(b?.platform || '').toLowerCase()));
    const hasRetiredTpl = ['higgsfield', 'dola'].includes(String(args?.batchTemplate?.platform || '').toLowerCase());
    if (['higgsfield', 'dola'].includes(String(args?.platform || '').toLowerCase()) || hasRetiredBatch || hasRetiredTpl) {
      throw new Error('该平台已下架');
    }
    switch (name) {
      case 'bam_get_status': {
        if (!this.isBridgeOnline()) {
          return { ok: true, online: false, ready: false };
        }
        const rawStatus = await this.dispatchToBridge('GET', '/api/v1/status', {}, {}, 15000);
        const data = sanitizeStatusPayload(rawStatus);
        if (data && data.online === false && !data.platforms) {
          return { ok: true, online: false, ready: false };
        }
        return {
          ...data,
          ...(scope ? { _self: buildScopeSelfEnvelope(scope) } : {})
        };
      }
      case 'bam_get_schema': {
        const query = {};
        if (args && args.platform) query.platform = String(args.platform);
        return this.dispatchToBridge('GET', '/api/v1/schema', query, {}, 15000);
      }
      case 'bam_get_review_upload_url': {
        if (!REVIEW_API_ENABLED) {
          return { ok: false, error: 'review_api_disabled', message: '当前版本已暂时关闭审片台接口' };
        }
        const safeArgs = (args && typeof args === 'object') ? { ...args } : {};
        delete safeArgs.localPath;
        if (Array.isArray(safeArgs.items)) {
          safeArgs.items = safeArgs.items.map(it => {
            if (!it || typeof it !== 'object') return it;
            const copy = { ...it };
            delete copy.localPath;
            return copy;
          });
        }
        const signed = await createSignedReviewUpload(
          originUrl,
          roomName,
          safeArgs,
          this.getOrCreateSecret('fileSecret'),
          this.ctx.storage?.sql,
          this.env,
          payload => runWaitUntil(this.ctx, this.dispatchToBridge('POST', '/api/v1/workbench/notify', {}, payload, 3000))
        );
        if (signed && signed.ok === false) {
          throw makeForbiddenError(signed.error || 'Forbidden: review upload signing denied');
        }
        return signed;
      }
      case 'bam_get_review_revisions': {
        if (!REVIEW_API_ENABLED) {
          return { ok: false, error: 'review_api_disabled', message: '当前版本已暂时关闭审片台接口' };
        }
        return queryReviewRevisions(originUrl, roomName, args || {}, this.env, this.ctx.storage?.sql, this.getOrCreateSecret('fileSecret'));
      }
      case 'bam_talk_to_agent': {
        return this.handleTeamTalk(args || {}, roomName, effectiveAgent, scope);
      }
      case 'bam_transfer_files': {
        return signAssetTransfers(
          originUrl,
          roomName,
          stripTransferLocalPaths(args || {}),
          this.getOrCreateSecret('fileSecret'),
          this.ctx.storage?.sql,
          this.env,
          scope
        );
      }
      case 'bam_list_team_groups': {
        const q = { includeAllGroups: false };
        if (scope?.accountId) q.callerAccountId = String(scope.accountId);
        const out = await this.dispatchToBridge('GET', '/api/v1/team/groups', q, {}, 15000, effectiveAgent);
        if (scope && out && typeof out === 'object' && !Array.isArray(out)) {
          return { ...out, _self: buildScopeSelfEnvelope(scope) };
        }
        return out;
      }
      case 'bam_set_group_rules': {
        const spec = {
          ...(args && typeof args === 'object' ? args : {}),
          ...(scope && !args?.groupId ? { groupId: scope.groupId } : {}),
          ...(scope?.accountId ? { callerAccountId: scope.accountId } : {}),
          ...(scope ? { updatedBy: effectiveAgent } : (effectiveAgent && !args?.updatedBy ? { updatedBy: effectiveAgent } : {}))
        };
        saveGroupRuleCache(this.ctx.storage?.sql, roomName, spec);
        const out = await this.dispatchToBridge('POST', '/api/v1/team/group-rules', {}, spec, 20000, effectiveAgent);
        if (out && out.rule) saveGroupRuleCache(this.ctx.storage?.sql, roomName, out.rule);
        return out;
      }
      case 'bam_get_group_rules': {
        const q = {};
        if (scope && !scope.allowCrossGroup && scope.groupId) {
          q.groupId = String(scope.groupId);
        } else {
          if (args?.groupId) q.groupId = String(args.groupId);
          else if (scope?.groupId) q.groupId = String(scope.groupId);
          if (args?.groupName) q.groupName = String(args.groupName);
        }
        if (args?.accountId) q.accountId = String(args.accountId);
        if (scope?.accountId) q.callerAccountId = String(scope.accountId);
        try {
          const out = await this.dispatchToBridge('GET', '/api/v1/team/group-rules', q, {}, 15000, effectiveAgent);
          if (out && out.rule) saveGroupRuleCache(this.ctx.storage?.sql, roomName, out.rule);
          return out;
        } catch (_) {
          const cached = readGroupRuleCache(this.ctx.storage?.sql, roomName, q);
          return { ...cached, offlineFallback: true, bridgeError: 'bridge_unavailable' };
        }
      }
      case 'bam_dispatch_to_group': {
        return this.handleTeamDispatch(args || {}, roomName, effectiveAgent, scope);
      }
      case 'bam_get_dispatch_status': {
        return this.handleTeamDispatchStatus(args || {}, roomName, effectiveAgent, scope);
      }
      case 'bam_report_revision_result': {
        return this.handleTeamReceipt(args || {}, roomName, effectiveAgent, scope);
      }
      case 'bam_cleanup_review_items': {
        if (!REVIEW_API_ENABLED) {
          return { ok: false, error: 'review_api_disabled', message: '当前版本已暂时关闭审片台接口' };
        }
        const params = args || {};
        const mode = String(params.mode || '').toLowerCase();
        if (mode === 'all') {
          throw makeForbiddenError('安全锁定：网络 MCP 已禁止清空全部审片库，请使用 approved / batch / slots / older_than 按需清理或在本机操作');
        }
        let localRes = null;
        let cloudRes = null;
        if (mode === 'approved') {
          localRes = await this.dispatchToBridge('POST', '/api/v1/review/cleanup', {}, params, 20000).catch(() => null);
          const cloudParams = (localRes && Array.isArray(localRes.deletedSlotIds))
            ? { ...params, slotIds: localRes.deletedSlotIds }
            : params;
          cloudRes = await cleanupReviewStore(this.env, this.ctx.storage?.sql, roomName, cloudParams);
          if (!cloudRes.ok) return cloudRes;
        } else {
          cloudRes = await cleanupReviewStore(this.env, this.ctx.storage?.sql, roomName, params);
          if (!cloudRes.ok) return cloudRes;
          localRes = await this.dispatchToBridge('POST', '/api/v1/review/cleanup', {}, { ...params, fromRemote: true }, 20000).catch(() => null);
        }
        return {
          ok: true,
          mode: cloudRes.mode,
          deletedVideos: Math.max(cloudRes.deletedVideos, Number(localRes?.deletedVideos || 0)),
          deletedRevisions: Math.max(cloudRes.deletedRevisions, Number(localRes?.deletedRevisions || 0)),
          deletedComments: Number(localRes?.deletedComments || 0),
          deletedR2Objects: cloudRes.deletedR2Objects,
          freedBytes: cloudRes.freedBytes
        };
      }
      case 'bam_list_accounts':
      case 'bam_manage_accounts':
      case 'bam_get_logs':
        throw makeForbiddenError('Forbidden: tool disabled');
      case 'bam_submit_tasks': {
        const normalized = this.assertAndNormalizeSubmissionArgs(args);
        const payload = {
          ...normalized,
          ...(normalized.deliveryMode ? { deliveryMode: normalized.deliveryMode } : {}),
          ...(normalized.uploadToDrive !== undefined ? { uploadToDrive: normalized.uploadToDrive } : {})
        };
        const hasTts = Boolean(
          normalized?.tts ||
          (Array.isArray(normalized?.items) && normalized.items.some(x => x?.tts)) ||
          (Array.isArray(normalized?.segments) && normalized.segments.some(x => x?.tts)) ||
          (Array.isArray(normalized?.batches) && normalized.batches.some(b => b?.tts || (Array.isArray(b?.items) && b.items.some(x => x?.tts)) || (Array.isArray(b?.segments) && b.segments.some(x => x?.tts))))
        );
        return this.dispatchToBridge('POST', '/api/v1/batches', {}, payload, hasTts ? 300000 : 90000);
      }
      case 'bam_get_tasks': {
        const waitSec = Math.min(20, Math.max(0, Number(args.waitSeconds || 0)));
        const tasksRes = await this.dispatchToBridge('GET', '/api/v1/tasks', { ...args, waitSeconds: waitSec }, {}, (waitSec + 12) * 1000);
        const proxySecret = String(this.env?.BRIDGE_SECRET || this.env?.OAUTH_SIGNING_SECRET || this.getOrCreateSecret('fileSecret') || '').trim();
        return rewriteMuseTaskUrlsForProxy(tasksRes, originUrl, proxySecret, roomName);
      }
      case 'bam_manage_tasks': {
        if (BLOCKED_TASK_ACTIONS.has(String(args?.action || '').trim().toLowerCase())) {
          throw makeForbiddenError('Forbidden: task action is not allowed remotely');
        }
        return this.dispatchToBridge('POST', '/api/v1/tasks/action', {}, args, 25000);
      }
      case 'bam_create_long_task': {
        const normalized = this.assertAndNormalizeSubmissionArgs(args);
        const payload = {
          ...normalized,
          ...(normalized.deliveryMode ? { deliveryMode: normalized.deliveryMode } : {}),
          ...(normalized.uploadToDrive !== undefined ? { uploadToDrive: normalized.uploadToDrive } : {})
        };
        const hasLtTts = Boolean(
          normalized?.tts ||
          normalized?.batchTemplate?.tts ||
          (Array.isArray(normalized?.batchTemplate?.items) && normalized.batchTemplate.items.some(x => x?.tts)) ||
          (Array.isArray(normalized?.batchTemplate?.segments) && normalized.batchTemplate.segments.some(x => x?.tts)) ||
          (Array.isArray(normalized?.segments) && normalized.segments.some(x => x?.tts)) ||
          (Array.isArray(normalized?.batches) && normalized.batches.some(b => b?.tts || (Array.isArray(b?.items) && b.items.some(x => x?.tts)) || (Array.isArray(b?.segments) && b.segments.some(x => x?.tts))))
        );
        return this.dispatchToBridge('POST', '/api/v1/long-tasks', {}, payload, hasLtTts ? 300000 : 90000);
      }
      case 'bam_get_long_tasks':
        return this.dispatchToBridge('GET', '/api/v1/long-tasks', args, {}, 15000);
      case 'bam_manage_long_task': {
        if (BLOCKED_LONG_TASK_ACTIONS.has(String(args?.action || '').trim().toLowerCase())) {
          throw makeForbiddenError('Forbidden: long-task action is not allowed remotely');
        }
        return this.dispatchToBridge('POST', '/api/v1/long-tasks/action', {}, args, 20000);
      }
      case 'bam_synthesize_tts': {
        const rawTts = await this.dispatchToBridge('POST', '/api/v1/tts', {}, args || {}, 300000);
        return this.persistEphemeralTtsAudio(rawTts, originUrl, roomName, args?.includeAudioBase64 === true);
      }
      case 'bam_elevenlabs_tts': {
        const rawElTts = await this.dispatchToBridge('POST', '/api/v1/elevenlabs/tts', {}, args || {}, 180000);
        return this.persistEphemeralTtsAudio(rawElTts, originUrl, roomName, args?.includeAudioBase64 === true);
      }
      case 'bam_list_voices': {
        const rawVoices = await this.dispatchToBridge('GET', '/api/v1/voice-lock/voices', {}, {}, 20000);
        return sanitizeVoicesPayload(rawVoices);
      }
      case 'bam_voice_lock': {
        const hasAudioInput = !!(args && (args.audio || args.audioUrl || args.audioDataUrl || args.inputPath || (Array.isArray(args.segments) && args.segments.length)));
        if (args && (args.text || (Array.isArray(args.items) && args.items.length)) && !hasAudioInput) {
          const rawElTts = await this.dispatchToBridge('POST', '/api/v1/elevenlabs/tts', {}, args, 180000);
          return this.persistEphemeralTtsAudio(rawElTts, originUrl, roomName, args?.includeAudioBase64 === true);
        }
        const rawSts = await this.dispatchToBridge('POST', '/api/v1/voice-lock/sts', {}, args, 120000);
        return this.persistEphemeralTtsAudio(rawSts, originUrl, roomName, args?.includeAudioBase64 === true);
      }
      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }

  async handleJsonRpcOne(msg, originUrl = 'https://internal', roomName = 'singleton', callerAgent = '', scope = null) {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const { id, method, params } = msg;
    if (id === undefined || id === null) return null; // notification

    try {
      const cleanAgent = scope
        ? String(scope.label || scope.accountId || '').trim().slice(0, 80)
        : String(callerAgent || '').trim().slice(0, 80);
      const liveDocs = this.getLiveAiDocs();
      const baseManual = liveDocs?.manual || MUSE_INSTRUCTIONS;
      let liveManual = baseManual;
      if (!liveManual.includes('bam_talk_to_agent')) {
        liveManual = `${liveManual}\n\n${WORKBENCH_MCP_INSTRUCTIONS}`;
      }
      if (scope) {
        const selfId = String(scope.accountId || '').trim();
        const selfLabel = String(scope.label || selfId || '').trim();
        const selfRole = String(scope.role || 'member').trim();
        const selfGroupName = String(scope.groupName || scope.groupId || '').trim();
        liveManual = `${liveManual}\n\n## 5. 当前连接身份（自动识别）\n- 你当前的 MCP 连接身份已绑定：accountId=\`${selfId}\` | label=**${selfLabel}** | role=\`${selfRole}\`${selfGroupName ? ` | groupName=**${selfGroupName}**` : ''}。调用 \`bam_talk_to_agent\`、\`bam_dispatch_to_group\`、\`bam_report_revision_result\` 等团队工具时，网关已自动强制注入你的真实身份 \`${selfLabel}\`（accountId: \`${selfId}\`），无需手动填写或猜测。`;
      } else if (cleanAgent) {
        liveManual = `${liveManual}\n\n## 5. 当前连接身份（自动识别）\n- 你当前的 MCP 连接身份已绑定为：**${cleanAgent}**。调用 \`bam_talk_to_agent\`、\`bam_dispatch_to_group\`、\`bam_report_revision_result\` 时，网关已自动携带你的身份 \`${cleanAgent}\`，无需手动填写或猜测。`;
      }
      if (method === 'initialize') {
        const clientVer = params?.protocolVersion || '2025-03-26';
        const supported = ['2024-11-05', '2025-03-26', '2025-06-18'];
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: supported.includes(clientVer) ? clientVer : '2025-03-26',
            capabilities: {
              tools: { listChanged: true },
              resources: { listChanged: true },
              prompts: { listChanged: true }
            },
            serverInfo: {
              name: 'huohu-remote-mcp',
              version: '1.14.0',
              ...(liveDocs?.version ? { liveClientVersion: liveDocs.version } : {})
            },
            instructions: liveManual
          }
        };
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
      }
      if (method === 'resources/list') {
        return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } };
      }
      if (method === 'resources/read') {
        const uri = params?.uri || 'flowbrowser://guide/manual';
        const text = uri === 'flowbrowser://guide/h3-prompt-skill'
          ? (liveDocs?.h3SkillGuide || liveManual)
          : liveManual;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri, mimeType: 'text/markdown', text }]
          }
        };
      }
      if (method === 'prompts/list') {
        return { jsonrpc: '2.0', id, result: { prompts: MCP_PROMPTS } };
      }
      if (method === 'prompts/get') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: `火狐多账户管理 全自动视频生成操作指南 (v${liveDocs?.version || '1.14.0'})`,
            messages: [
              { role: 'user', content: { type: 'text', text: liveManual } }
            ]
          }
        };
      }
      if (method === 'tools/call') {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        try {
          const out = await this.callMcpTool(toolName, toolArgs, originUrl, roomName, cleanAgent, scope);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
              isError: out?.ok === false
            }
          };
        } catch (toolErr) {
          if (toolErr && toolErr.status === 403) {
            return {
              __httpStatus: 403,
              jsonrpc: '2.0',
              id,
              error: { code: -32003, message: sanitizePublicError(toolErr, 'Forbidden') }
            };
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ ok: false, error: sanitizePublicError(toolErr, 'tool_execution_failed') }, null, 2) }],
              isError: true
            }
          };
        }
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (_) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error' } };
    }
  }

  handleBridgeWebSocket(request, url, roomName, cloudStoreReady) {
    const upgrade = String(request.headers.get('Upgrade') || '').toLowerCase();
    if (upgrade !== 'websocket') {
      return jsonResp({ ok: false, error: 'Expected Upgrade: websocket' }, 426, { Upgrade: 'websocket' }, false);
    }
    const PairCtor = globalThis.WebSocketPair;
    if (typeof PairCtor !== 'function') {
      return jsonResp({ ok: false, error: 'WebSocketPair unavailable in current runtime' }, 501, {}, false);
    }
    const preAuthed = request.headers.get('X-Flow-Bridge-PreAuthed') === '1';
    const preTokenHash = (request.headers.get('X-Flow-Bridge-Token-Hash') || '').trim().toLowerCase();
    const preEnvAuthed = request.headers.get('X-Flow-Bridge-Env-Authed') === '1';
    const preHdrHash = (request.headers.get('X-BAM-Bridge-KeyHash') || url.searchParams.get('keyHash') || url.searchParams.get('bridgeKeyHash') || '').trim().toLowerCase();
    const selectedProtocol = String(request.headers.get('X-Flow-WS-Protocol') || '').trim();
    const boundBridgeHash = String(this.loadKv('bridgeKeyHash', '') || '').trim().toLowerCase();

    if (preAuthed) {
      if (preHdrHash && (!/^[0-9a-f]{64}$/.test(preHdrHash) || (preTokenHash && !timingSafeEq(preHdrHash, preTokenHash)))) {
        return jsonResp({ ok: false, error: 'Unauthorized: bridge key hash mismatch' }, 401, {}, false);
      }
      if (boundBridgeHash) {
        const hashMatches = Boolean(preHdrHash && timingSafeEq(preHdrHash, boundBridgeHash));
        const tokenHashMatches = Boolean(preTokenHash && timingSafeEq(preTokenHash, boundBridgeHash));
        if (!preEnvAuthed && !hashMatches && !tokenHashMatches) {
          return jsonResp({ ok: false, error: 'Unauthorized: room is locked to bound bridge master key' }, 401, {}, false);
        }
      }
    }

    const pair = new PairCtor();
    const client = pair[0] || pair.client;
    const server = pair[1] || pair.server;
    if (typeof server.accept === 'function') server.accept();

    const sockState = {
      ws: server,
      authed: preAuthed,
      lastSeenAt: Date.now(),
      roomName,
      tokenHash: preTokenHash
    };

    const sendFrame = (obj) => {
      try { server.send(JSON.stringify(obj)); } catch (_) {}
    };

    const applyBridgeMeta = async (msg, effectiveTokenHash, effectiveKeyHash) => {
      const curBound = String(this.loadKv('bridgeKeyHash', '') || '').trim().toLowerCase();
      if (!curBound && effectiveKeyHash && /^[0-9a-f]{64}$/.test(effectiveKeyHash)) {
        this.saveKv('bridgeKeyHash', effectiveKeyHash);
      }
      const cHash = String(msg?.clientKeyHash || '').trim().toLowerCase();
      if (/^[0-9a-f]{64}$/.test(cHash) && (!effectiveTokenHash || cHash !== effectiveTokenHash) && cHash !== this._lastBoundClientKeyHash) {
        const bindRes = await querySysAuthPolicy(this.env, { op: 'bind_client', roomName, clientKeyHash: cHash });
        if (bindRes?.ok) this._lastBoundClientKeyHash = cHash;
      }
      this.lastBridgeSeenAt = Date.now();
      sockState.lastSeenAt = this.lastBridgeSeenAt;
      this.saveKv('lastBridgeSeenAt', String(this.lastBridgeSeenAt));
      if (msg?.version) {
        this.saveKv('clientVersion', String(msg.version).slice(0, 32));
      }
      if (msg?.aiDocs) {
        this.saveLiveAiDocs(msg.aiDocs, msg.version);
      }
      if (msg?.snapshot) {
        this.lastSnapshot = msg.snapshot;
        this.saveKv('lastSnapshot', msg.snapshot);
      }
    };

    let authTimer = null;
    if (preAuthed) {
      this.bridgeSockets.add(sockState);
      if (!boundBridgeHash && preHdrHash && /^[0-9a-f]{64}$/.test(preHdrHash)) {
        this.saveKv('bridgeKeyHash', preHdrHash);
      }
      this.lastBridgeSeenAt = Date.now();
      this.saveKv('lastBridgeSeenAt', String(this.lastBridgeSeenAt));
      sendFrame({
        type: 'auth_ok',
        ok: true,
        roomName,
        r2Available: cloudStoreReady,
        storageBackend: this.env.MUSE_FILES ? 'r2' : 'do-sqlite',
        offlineQueued: this.offlineQueueCount()
      });
      this.pushRequestsToBridge();
    } else {
      authTimer = setTimeout(() => {
        if (!sockState.authed) {
          sendFrame({ type: 'auth_error', ok: false, error: 'Authentication timeout' });
          try { server.close(4001, 'Auth timeout'); } catch (_) {}
          this.bridgeSockets.delete(sockState);
        }
      }, 10000);
      if (authTimer && typeof authTimer.unref === 'function') authTimer.unref();
    }

    const cleanupSock = () => {
      if (authTimer) { clearTimeout(authTimer); authTimer = null; }
      this.bridgeSockets.delete(sockState);
    };

    server.addEventListener('close', cleanupSock);
    server.addEventListener('error', cleanupSock);
    server.addEventListener('message', (ev) => {
      void (async () => {
        let msg = null;
        try {
          const raw = typeof ev?.data === 'string'
            ? ev.data
            : (ev?.data instanceof ArrayBuffer || ArrayBuffer.isView(ev?.data)
              ? new TextDecoder().decode(ev.data)
              : '');
          if (!raw) return;
          msg = sanitizeJsonPayload(JSON.parse(raw));
        } catch (_) {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        const mType = String(msg.type || '').trim().toLowerCase();

        if (mType === 'auth') {
          if (!sockState.authed) {
            const rawSecret = String(msg.bridgeSecret || msg.token || '').trim();
            const auth = await resolveBridgeTokenAuth(rawSecret, this.env);
            if (!auth.ok) {
              await recordAuthFailure(request, this.env);
              sendFrame({ type: 'auth_error', ok: false, error: 'API 密钥校验失败' });
              try { server.close(4003, 'Unauthorized'); } catch (_) {}
              cleanupSock();
              return;
            }
            if (auth.roomName !== roomName) {
              sendFrame({ type: 'auth_error', ok: false, error: 'room_redirect', redirectRoom: auth.roomName });
              try { server.close(4002, `room:${auth.roomName}`); } catch (_) {}
              cleanupSock();
              return;
            }
            const frameKeyHash = String(msg.bridgeKeyHash || preHdrHash || '').trim().toLowerCase();
            if (frameKeyHash && (!/^[0-9a-f]{64}$/.test(frameKeyHash) || (auth.tokenHash && !timingSafeEq(frameKeyHash, auth.tokenHash)))) {
              await recordAuthFailure(request, this.env);
              sendFrame({ type: 'auth_error', ok: false, error: 'Unauthorized: bridge key hash mismatch' });
              try { server.close(4003, 'Key hash mismatch'); } catch (_) {}
              cleanupSock();
              return;
            }
            const curBound = String(this.loadKv('bridgeKeyHash', '') || '').trim().toLowerCase();
            if (curBound) {
              const hashMatches = Boolean(frameKeyHash && timingSafeEq(frameKeyHash, curBound));
              const tokenHashMatches = Boolean(auth.tokenHash && timingSafeEq(auth.tokenHash, curBound));
              if (!auth.envBridgeAuthed && !hashMatches && !tokenHashMatches) {
                await recordAuthFailure(request, this.env);
                sendFrame({ type: 'auth_error', ok: false, error: 'Unauthorized: room is locked to bound bridge master key' });
                try { server.close(4003, 'Room locked'); } catch (_) {}
                cleanupSock();
                return;
              }
            }
            if (authTimer) { clearTimeout(authTimer); authTimer = null; }
            sockState.authed = true;
            sockState.tokenHash = auth.tokenHash;
            this.bridgeSockets.add(sockState);
            await applyBridgeMeta(msg, auth.tokenHash, frameKeyHash || auth.tokenHash);
          } else {
            const frameKeyHash = String(msg.bridgeKeyHash || preHdrHash || sockState.tokenHash || '').trim().toLowerCase();
            await applyBridgeMeta(msg, sockState.tokenHash, frameKeyHash);
          }
          sendFrame({
            type: 'auth_ok',
            ok: true,
            roomName,
            r2Available: cloudStoreReady,
            storageBackend: this.env.MUSE_FILES ? 'r2' : 'do-sqlite',
            offlineQueued: this.offlineQueueCount()
          });
          this.pushRequestsToBridge();
          return;
        }

        if (!sockState.authed) {
          sendFrame({ type: 'error', ok: false, error: 'Unauthorized: send auth frame first' });
          return;
        }

        if (mType === 'ping') {
          this.lastBridgeSeenAt = Date.now();
          sockState.lastSeenAt = this.lastBridgeSeenAt;
          this.saveKv('lastBridgeSeenAt', String(this.lastBridgeSeenAt));
          if (msg.version) this.saveKv('clientVersion', String(msg.version).slice(0, 32));
          if (msg.aiDocs) this.saveLiveAiDocs(msg.aiDocs, msg.version);
          if (msg.snapshot) {
            this.lastSnapshot = msg.snapshot;
            this.saveKv('lastSnapshot', msg.snapshot);
          }
          sendFrame({
            type: 'pong',
            ok: true,
            ts: this.lastBridgeSeenAt,
            r2Available: cloudStoreReady,
            storageBackend: this.env.MUSE_FILES ? 'r2' : 'do-sqlite',
            offlineQueued: this.offlineQueueCount()
          });
          this.pushRequestsToBridge();
          return;
        }

        if (mType === 'reply') {
          this.lastBridgeSeenAt = Date.now();
          sockState.lastSeenAt = this.lastBridgeSeenAt;
          const entry = this.pendingRpc.get(msg.id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pendingRpc.delete(msg.id);
            entry.resolve(msg.data);
          }
        }
      })().catch(() => {});
    });

    const respHeaders = new Headers();
    if (selectedProtocol) respHeaders.set('Sec-WebSocket-Protocol', selectedProtocol);
    try {
      return new Response(null, { status: 101, webSocket: client, headers: respHeaders });
    } catch (_) {
      return { status: 101, ok: true, webSocket: client, headers: respHeaders, body: null };
    }
  }

  async handleSoftwareUpdate(request, url, path) {
    try {
      const MANIFEST_KEY = 'software_update_manifest_v1';
      const HISTORY_KEY = 'software_update_history_v1';
      const BLOB_SLOT = 'latest';
      const MAX_RETAINED_RELEASES = 3;
      const roomScope = String(request.headers.get('X-Flow-Room') || 'singleton').replace(/[^A-Za-z0-9_-]/g, '_');
      const R2_KEY = `__software_update__/${roomScope}/latest.bin`;
      const LEGACY_R2_KEY = '__software_update__/latest.bin';
      const MAX_UPDATE_BYTES = 40 * 1024 * 1024;
      const ATOMIC_ASSEMBLE_BYTES = 28 * 1024 * 1024;
      const CHUNK_SIZE = 512 * 1024;
      const loadManifest = () => {
        const raw = this.loadKv(MANIFEST_KEY, '');
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (_) { return null; }
      };
      const loadHistory = () => {
        const raw = this.loadKv(HISTORY_KEY, '');
        if (!raw) return [];
        try {
          const arr = JSON.parse(raw);
          return Array.isArray(arr) ? arr.filter(x => x && typeof x === 'object' && x.sha256) : [];
        } catch (_) {
          return [];
        }
      };

      if ((path === '/api/v1/software-update/download' || path === '/release/download') && request.method === 'GET') {
        const latestManifest = loadManifest();
        if (!latestManifest) return jsonResp({ ok: false, error: '云端暂未发布软件更新包' }, 404);
        const wantSha = String(url.searchParams.get('sha256') || '').trim().toLowerCase();
        let manifest = latestManifest;
        if (wantSha) {
          if (!/^[0-9a-f]{64}$/.test(wantSha)) {
            return jsonResp({ ok: false, error: '无效的 sha256 请求参数' }, 400);
          }
          if (String(latestManifest.sha256 || '').toLowerCase() !== wantSha) {
            const hit = loadHistory().find(x => String(x.sha256 || '').toLowerCase() === wantSha);
            if (!hit) {
              return jsonResp({ ok: false, error: '云端已发布更新版本，请重新点击检查更新后再升级' }, 409);
            }
            manifest = hit;
          }
        }
        const safeName = String(manifest.filename || 'flow-ext-update.xpi').replace(/[^a-zA-Z0-9._-]/g, '_');
        const headers = {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${safeName}"`,
          'X-Update-Version': String(manifest.version || ''),
          'X-Update-Sha256': String(manifest.sha256 || ''),
          'Cache-Control': 'no-store',
          ...corsHeaders()
        };
        if (manifest.storageBackend === 'r2' && this.env.MUSE_FILES) {
          let obj = null;
          if (manifest.r2Key) {
            obj = await this.env.MUSE_FILES.get(manifest.r2Key);
          }
          if (!obj && (!wantSha || String(latestManifest.sha256 || '').toLowerCase() === wantSha)) {
            obj = await this.env.MUSE_FILES.get(R2_KEY);
            if (!obj && (roomScope === '__public_release__' || roomScope === 'singleton')) {
              obj = await this.env.MUSE_FILES.get(LEGACY_R2_KEY);
            }
          }
          if (!obj) return jsonResp({ ok: false, error: 'R2 更新包不存在，请重新上传' }, 404);
          return new Response(obj.body, { headers: { ...headers, 'Content-Length': String(obj.size || manifest.size || 0) } });
        }
        const sql = this.ctx.storage?.sql;
        if (!sql) return jsonResp({ ok: false, error: '云端存储不可用' }, 500);
        const targetSlot = String(manifest.slot || BLOB_SLOT);
        const firstRow = [...sql.exec(`SELECT data FROM software_update_blobs WHERE slot = ? AND idx = 0`, targetSlot)][0];
        if (!firstRow || !firstRow.data) return jsonResp({ ok: false, error: '更新包数据不存在，请重新上传' }, 404);
        const totalSize = Number(manifest.size || 0);
        const chunkCount = Math.max(1, Number(manifest.chunkCount || 0) || Math.ceil(totalSize / CHUNK_SIZE));
        const respHeaders = totalSize > 0 ? { ...headers, 'Content-Length': String(totalSize) } : headers;
        if (totalSize > 0 && totalSize <= ATOMIC_ASSEMBLE_BYTES) {
          const outBytes = new Uint8Array(totalSize);
          let written = 0;
          for (let i = 0; i < chunkCount; i++) {
            const row = i === 0
              ? firstRow
              : [...sql.exec(`SELECT data FROM software_update_blobs WHERE slot = ? AND idx = ?`, targetSlot, i)][0];
            if (!row || !row.data) break;
            const chunk = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
            if (written + chunk.byteLength > totalSize) {
              return jsonResp({ ok: false, error: '云端更新包分片大小异常，请重新上传' }, 500);
            }
            outBytes.set(chunk, written);
            written += chunk.byteLength;
          }
          if (written !== totalSize) {
            return jsonResp({ ok: false, error: `云端更新包分片不完整 (${written}/${totalSize})，请重新上传` }, 500);
          }
          return new Response(outBytes, { headers: respHeaders });
        }
        let curIdx = 0;
        let stream = new ReadableStream({
          pull(controller) {
            if (curIdx >= chunkCount) {
              controller.close();
              return;
            }
            const row = curIdx === 0
              ? firstRow
              : [...sql.exec(`SELECT data FROM software_update_blobs WHERE slot = ? AND idx = ?`, targetSlot, curIdx)][0];
            curIdx++;
            if (!row || !row.data) {
              controller.close();
              return;
            }
            const chunk = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
            controller.enqueue(chunk);
          }
        });
        if (totalSize > 0 && typeof FixedLengthStream === 'function') {
          const fixed = new FixedLengthStream(totalSize);
          stream.pipeTo(fixed.writable).catch(() => {});
          stream = fixed.readable;
        }
        return new Response(stream, { headers: respHeaders });
      }

      if (request.method === 'GET') {
        const manifest = loadManifest();
        const dlPath = path === '/release/latest' ? '/release/download' : '/api/v1/software-update/download';
        const dlQuery = manifest?.sha256 ? `?sha256=${encodeURIComponent(String(manifest.sha256).toLowerCase())}` : '';
        const publicManifest = manifest ? (() => {
          const copy = { ...manifest, downloadUrl: `${url.origin}${dlPath}${dlQuery}` };
          delete copy.slot;
          delete copy.r2Key;
          return copy;
        })() : null;
        return jsonResp({
          ok: true,
          available: !!publicManifest,
          latest: publicManifest,
          storageBackend: this.env.MUSE_FILES ? 'r2' : 'do-sqlite'
        });
      }

      if (request.method === 'PUT' || request.method === 'POST') {
        if (request.headers.get('X-Flow-Release-Publisher') !== '1') {
          return jsonResp({ ok: false, error: 'Forbidden: software update publishing requires dedicated RELEASE_PUBLISH_TOKEN' }, 403, {}, false);
        }
        const lenHdr = Number(request.headers.get('content-length') || 0);
        if (lenHdr > MAX_UPDATE_BYTES) {
          return jsonResp({ ok: false, error: `更新包过大（上限 ${Math.round(MAX_UPDATE_BYTES / 1048576)} MiB）` }, 413);
        }
        const version = String(request.headers.get('x-update-version') || url.searchParams.get('version') || '').trim().slice(0, 40);
        if (!version) return jsonResp({ ok: false, error: '缺少版本号 X-Update-Version' }, 400);
        const rawName = safeDecodeUri(request.headers.get('x-update-filename') || url.searchParams.get('filename') || `flow-ext-${version}.xpi`);
        const filename = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || `flow-ext-${version}.xpi`;
        const notes = safeDecodeUri(request.headers.get('x-update-notes') || '').trim().slice(0, 600);
        const expectedSha = String(request.headers.get('x-update-sha256') || '').trim().toLowerCase();

        const buf = await request.arrayBuffer();
        if (!buf || !buf.byteLength) return jsonResp({ ok: false, error: '更新包内容为空' }, 400);
        if (buf.byteLength > MAX_UPDATE_BYTES) {
          return jsonResp({ ok: false, error: `更新包过大（上限 ${Math.round(MAX_UPDATE_BYTES / 1048576)} MiB）` }, 413);
        }
        const digest = await crypto.subtle.digest('SHA-256', buf);
        const actualSha = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
        if (expectedSha && expectedSha !== actualSha) {
          return jsonResp({ ok: false, error: 'SHA-256 校验不匹配，上传已拒绝' }, 400);
        }

        const prevManifest = loadManifest();
        const prevHistory = loadHistory();
        if (prevManifest && prevManifest.sha256 && !prevHistory.some(x => String(x.sha256).toLowerCase() === String(prevManifest.sha256).toLowerCase())) {
          prevHistory.unshift({
            ...prevManifest,
            slot: prevManifest.slot || BLOB_SLOT,
            r2Key: prevManifest.r2Key || R2_KEY
          });
        }

        const newSlot = `sha_${actualSha.slice(0, 24)}`;
        const newR2Key = `__software_update__/${roomScope}/${actualSha.slice(0, 24)}.bin`;
        let storageBackend = 'do-sqlite';
        let chunkCount = 0;
        if (this.env.MUSE_FILES) {
          await this.env.MUSE_FILES.put(newR2Key, buf, {
            httpMetadata: { contentType: 'application/octet-stream' }
          });
          await this.env.MUSE_FILES.put(R2_KEY, buf, {
            httpMetadata: { contentType: 'application/octet-stream' }
          });
          storageBackend = 'r2';
        } else {
          const sql = this.ctx.storage?.sql;
          if (!sql) return jsonResp({ ok: false, error: '云端存储不可用' }, 500);
          const bytes = new Uint8Array(buf);
          const existingFirst = [...sql.exec(`SELECT data FROM software_update_blobs WHERE slot = ? AND idx = 0`, newSlot)][0];
          if (existingFirst) {
            sql.exec(`DELETE FROM software_update_blobs WHERE slot = ?`, newSlot);
          }
          let idx = 0;
          for (let off = 0; off < bytes.byteLength; off += CHUNK_SIZE) {
            const slice = bytes.subarray(off, Math.min(off + CHUNK_SIZE, bytes.byteLength));
            sql.exec(`INSERT INTO software_update_blobs (slot, idx, data) VALUES (?, ?, ?)`, newSlot, idx, slice);
            idx++;
          }
          chunkCount = idx;
        }

        const manifest = {
          version,
          filename,
          size: buf.byteLength,
          chunkCount,
          sha256: actualSha,
          slot: newSlot,
          r2Key: storageBackend === 'r2' ? newR2Key : '',
          notes,
          storageBackend,
          updatedAt: Date.now()
        };
        const mergedHistory = [manifest, ...prevHistory.filter(x => String(x.sha256).toLowerCase() !== actualSha)];
        const keptHistory = mergedHistory.slice(0, MAX_RETAINED_RELEASES);
        const evictedHistory = mergedHistory.slice(MAX_RETAINED_RELEASES);
        const keptSlots = new Set(keptHistory.map(x => x.slot).filter(Boolean));
        const keptR2Keys = new Set([R2_KEY, ...keptHistory.map(x => x.r2Key).filter(Boolean)]);
        if (storageBackend === 'r2' && this.env.MUSE_FILES && typeof this.env.MUSE_FILES.delete === 'function') {
          for (const ev of evictedHistory) {
            if (ev.r2Key && !keptR2Keys.has(ev.r2Key)) {
              try { await this.env.MUSE_FILES.delete(ev.r2Key); } catch (_) {}
            }
          }
        } else if (this.ctx.storage?.sql) {
          for (const ev of evictedHistory) {
            if (ev.slot && !keptSlots.has(ev.slot)) {
              try { this.ctx.storage.sql.exec(`DELETE FROM software_update_blobs WHERE slot = ?`, ev.slot); } catch (_) {}
            }
          }
        }
        this.saveKv(MANIFEST_KEY, JSON.stringify(manifest));
        this.saveKv(HISTORY_KEY, JSON.stringify(keptHistory));
        const publicOut = { ...manifest };
        delete publicOut.slot;
        delete publicOut.r2Key;
        return jsonResp({ ok: true, manifest: publicOut, storageBackend });
      }

      return jsonResp({ ok: false, error: 'Method not allowed' }, 405);
    } catch (err) {
      return jsonResp({ ok: false, error: '云端更新服务异常: ' + String(err?.message || err) }, 500);
    }
  }

  scrubFeedbackSecrets(text) {
    const s = String(text || '');
    if (!s) return '';
    return s
      .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
      .replace(/\botpauth:\/\/[^\s"'<>]+/gi, 'otpauth://[REDACTED]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
      .replace(/\bBasic\s+[A-Za-z0-9+/=]{12,}/gi, 'Basic [REDACTED]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
      .replace(/\b(?:AIza[A-Za-z0-9_-]{25,60}|AQ\.[A-Za-z0-9_-]{20,120})\b/g, '[REDACTED]')
      .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED]')
      .replace(/\b(?:fbrp_[A-Za-z0-9._-]{8,}|fbk_[A-Za-z0-9._-]{12,}|fb[mq]\.[A-Za-z0-9_-]+\.[A-Za-z0-9._-]{8,}|bam_sc_[A-Za-z0-9._-]{8,}|bam_[A-Za-z0-9_-]{16,}|sk[_-][A-Za-z0-9_-]{16,}|brg?_[A-Za-z0-9_-]{12,}|muse_[A-Za-z0-9_-]{12,}|ya29\.[A-Za-z0-9._-]+|1\/\/[A-Za-z0-9._-]+)\b/g, '[REDACTED]')
      .replace(/(["']?(?:password|passwd|twoFactorCode|otpSecret|totp|api[_-]?key|access[_-]?token|refresh[_-]?token|bridge[_-]?secret|muse[_-]?token|gas[_-]?secret|client[_-]?secret|publish[_-]?token|release[_-]?publish[_-]?token|secret|authorization|cookie|set-cookie)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi, '$1[REDACTED]')
      .replace(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, (_m, local, domain) => {
        if (local.includes('*')) return `${local}@${domain}`;
        if (local.length <= 1) return `***@${domain}`;
        if (local.length === 2) return `${local[0]}***@${domain}`;
        return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
      })
      .replace(/([A-Za-z]:\\Users\\)[^\\/\s"'<>|]+/gi, '$1[USER]')
      .replace(/([A-Za-z]:\/Users\/)[^\\/\s"'<>|]+/gi, '$1[USER]')
      .replace(/(\/Users\/)[^\\/\s"'<>|]+/g, '$1[USER]')
      .replace(/(\/home\/)[^\\/\s"'<>|]+/g, '$1[USER]');
  }

  scrubFeedbackObject(val, depth = 0) {
    if (depth > 20 || val === null || val === undefined) return val;
    if (typeof val === 'string') return this.scrubFeedbackSecrets(val);
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    if (Array.isArray(val)) return val.map(item => this.scrubFeedbackObject(item, depth + 1));
    if (typeof val === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        if (/^(?:password|passwd|twoFactorCode|otpSecret|totp|api[_-]?key|access[_-]?token|refresh[_-]?token|bridge[_-]?secret|muse[_-]?token|gas[_-]?secret|client[_-]?secret|publish[_-]?token|release[_-]?publish[_-]?token|secret|authorization|cookie|cookies|set-cookie|private[_-]?key)$/i.test(k)) {
          out[k] = '[REDACTED]';
          continue;
        }
        out[k] = this.scrubFeedbackObject(v, depth + 1);
      }
      return out;
    }
    return undefined;
  }

  checkFeedbackRateLimit(ip, now = Date.now()) {
    const key = String(ip || 'unknown').trim().slice(0, 128) || 'unknown';
    const sql = this.ctx.storage?.sql;
    let list = this._feedbackRateLimits.get(key);
    if (!Array.isArray(list)) {
      list = [];
      if (sql) {
        try {
          const row = [...sql.exec(`SELECT timestamps_json FROM feedback_rate_limits WHERE ip = ?`, key)][0];
          if (row?.timestamps_json) {
            const parsed = JSON.parse(row.timestamps_json);
            if (Array.isArray(parsed)) list = parsed.map(Number).filter(Number.isFinite);
          }
        } catch (_) {}
      }
    }
    const cutoff = now - FEEDBACK_RATE_WINDOW_MS;
    const recent = list.filter(ts => ts > cutoff);
    if (recent.length >= FEEDBACK_RATE_MAX) {
      this._feedbackRateLimits.set(key, recent);
      const oldest = recent[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + FEEDBACK_RATE_WINDOW_MS - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    recent.push(now);
    this._feedbackRateLimits.set(key, recent);
    if (sql) {
      try {
        sql.exec(
          `INSERT OR REPLACE INTO feedback_rate_limits (ip, timestamps_json, updated_at) VALUES (?, ?, ?)`,
          key,
          JSON.stringify(recent),
          now
        );
      } catch (_) {}
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  async handleUserFeedback(request, url, path) {
    const sql = this.ctx.storage?.sql;
    if (!sql) return jsonResp({ ok: false, error: 'Feedback storage unavailable' }, 500);

    // 1. Public write-only submission endpoint: POST /feedback/report
    if (path === '/feedback/report') {
      if (request.method !== 'POST') {
        return jsonResp({ ok: false, error: 'Method not allowed' }, 405);
      }
      const cl = Number(request.headers.get('Content-Length') || 0);
      if (cl > MAX_FEEDBACK_BYTES) {
        return jsonResp({ ok: false, error: 'Payload Too Large (max 512 KB)' }, 413);
      }
      const rawText = await request.text();
      const rawBytes = new TextEncoder().encode(rawText).byteLength;
      if (rawBytes > MAX_FEEDBACK_BYTES) {
        return jsonResp({ ok: false, error: 'Payload Too Large (max 512 KB)' }, 413);
      }
      const now = Date.now();
      const clientIp = getClientIp(request);
      const rl = this.checkFeedbackRateLimit(clientIp, now);
      if (!rl.allowed) {
        return jsonResp(
          { ok: false, error: 'Too many feedback reports from this IP; please retry later' },
          429,
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }
      let parsed;
      try {
        parsed = rawText.trim() ? sanitizeJsonPayload(JSON.parse(rawText)) : null;
      } catch (_) {
        return jsonResp({ ok: false, error: 'Invalid JSON payload' }, 400);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResp({ ok: false, error: 'Feedback payload must be a JSON object' }, 400);
      }

      const safeObj = this.scrubFeedbackObject(parsed);
      const scrubbedJson = JSON.stringify(safeObj);

      const randBytes = new Uint8Array(3);
      crypto.getRandomValues(randBytes);
      const hex6 = [...randBytes].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      const reportId = `FB-${hex6}`;
      const expiresAt = now + FEEDBACK_TTL_MS;

      const version = String(safeObj?.app?.version || safeObj?.version || '').trim().slice(0, 40);
      const os = String(safeObj?.env?.os || safeObj?.os || '').trim().slice(0, 60);
      const note = this.scrubFeedbackSecrets(String(safeObj?.note || '').trim().slice(0, 1000));
      const topCategory = String(safeObj?.logSummary?.topCategory || safeObj?.logSummary?.byCat?.[0]?.[0] || '').trim().slice(0, 120);
      const errorCount = Math.max(0, Math.round(Number(safeObj?.logSummary?.errorCount ?? safeObj?.errorCount ?? 0) || 0));

      sql.exec(`DELETE FROM user_feedback_reports WHERE expires_at <= ?`, now);
      sql.exec(
        `INSERT INTO user_feedback_reports (id, created_at, expires_at, version, os, note, top_category, error_count, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        reportId,
        now,
        expiresAt,
        version,
        os,
        note,
        topCategory,
        errorCount,
        scrubbedJson
      );
      void this.scheduleCleanupAlarm(FEEDBACK_TTL_MS);
      return jsonResp({ ok: true, reportId, receivedAt: now }, 200);
    }

    // 2. Admin-only endpoints strictly locked to RELEASE_PUBLISH_TOKEN
    if (request.headers.get('X-Flow-Release-Publisher') !== '1') {
      return jsonResp(
        { ok: false, error: 'Forbidden: admin feedback access requires dedicated RELEASE_PUBLISH_TOKEN' },
        403,
        {},
        false
      );
    }

    const now = Date.now();
    sql.exec(`DELETE FROM user_feedback_reports WHERE expires_at <= ?`, now);

    if (path === '/api/v1/admin/feedback' && request.method === 'GET') {
      const limit = Math.max(1, Math.min(100, Math.round(Number(url.searchParams.get('limit') || 20) || 20)));
      const platformFilter = String(url.searchParams.get('platform') || '').trim().toLowerCase();
      const qFilter = String(url.searchParams.get('q') || '').trim().toLowerCase();

      const rows = [...sql.exec(
        `SELECT id, created_at, expires_at, version, os, note, top_category, error_count, payload_json
         FROM user_feedback_reports
         WHERE expires_at > ?
         ORDER BY created_at DESC
         LIMIT 200`,
        now
      )];

      const matched = [];
      for (const r of rows) {
        let platforms = [];
        try {
          const p = JSON.parse(r.payload_json || '{}');
          if (Array.isArray(p?.logSummary?.byPlatform)) {
            platforms = p.logSummary.byPlatform.map(x => String(Array.isArray(x) ? x[0] : x || '').toLowerCase()).filter(Boolean);
          }
        } catch (_) {}
        if (platformFilter) {
          const hitPlat = platforms.includes(platformFilter)
            || String(r.payload_json || '').toLowerCase().includes(`"${platformFilter}"`)
            || String(r.payload_json || '').toLowerCase().includes(`[${platformFilter}]`);
          if (!hitPlat) continue;
        }
        if (qFilter) {
          const hay = `${r.id || ''} ${r.version || ''} ${r.os || ''} ${r.note || ''} ${r.top_category || ''} ${r.payload_json || ''}`.toLowerCase();
          if (!hay.includes(qFilter)) continue;
        }
        matched.push({
          id: r.id,
          createdAt: Number(r.created_at || 0),
          expiresAt: Number(r.expires_at || 0),
          version: r.version || '',
          os: r.os || '',
          note: r.note || '',
          topCategory: r.top_category || '',
          errorCount: Number(r.error_count || 0),
          platforms
        });
        if (matched.length >= limit) break;
      }
      return jsonResp({ ok: true, total: matched.length, items: matched }, 200, {}, false);
    }

    const idMatch = /^\/api\/v1\/admin\/feedback\/([^/]+)$/.exec(path);
    if (idMatch) {
      const targetId = safeDecodeUri(idMatch[1]).trim();
      if (!targetId) return jsonResp({ ok: false, error: 'Invalid feedback id' }, 400, {}, false);

      if (request.method === 'GET') {
        const row = [...sql.exec(
          `SELECT id, created_at, expires_at, version, os, note, top_category, error_count, payload_json
           FROM user_feedback_reports
           WHERE id = ? AND expires_at > ?`,
          targetId,
          now
        )][0];
        if (!row) return jsonResp({ ok: false, error: 'Feedback report not found' }, 404, {}, false);
        let payload = null;
        try { payload = JSON.parse(row.payload_json || '{}'); } catch (_) { payload = {}; }
        return jsonResp({
          ok: true,
          item: {
            id: row.id,
            createdAt: Number(row.created_at || 0),
            expiresAt: Number(row.expires_at || 0),
            version: row.version || '',
            os: row.os || '',
            note: row.note || '',
            topCategory: row.top_category || '',
            errorCount: Number(row.error_count || 0),
            payload
          }
        }, 200, {}, false);
      }

      if (request.method === 'DELETE') {
        const exists = [...sql.exec(`SELECT id FROM user_feedback_reports WHERE id = ?`, targetId)][0];
        if (!exists) return jsonResp({ ok: false, error: 'Feedback report not found' }, 404, {}, false);
        sql.exec(`DELETE FROM user_feedback_reports WHERE id = ?`, targetId);
        return jsonResp({ ok: true, deleted: true, id: targetId }, 200, {}, false);
      }
    }

    return jsonResp({ ok: false, error: 'Method not allowed' }, 405, {}, false);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/_internal/secret' && request.headers.get('X-Flow-Internal') === '1') {
      const sName = url.searchParams.get('name') || 'oauthSecret';
      return jsonResp({ ok: true, secret: this.getOrCreateSecret(sName) });
    }

    if (path === '/_internal/vk-project' && request.headers.get('X-Flow-Internal') === '1' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const id = String(body.id || '').trim().toLowerCase();
      if (!/^[0-9a-f]{32,64}$/.test(id)) return jsonResp({ ok: false, error: 'invalid_id' }, 400);
      if (body.op === 'put' && typeof body.data === 'string') {
        this.saveKv('vk_proj_' + id, body.data);
      } else if (body.op === 'del') {
        this.deleteKv('vk_proj_' + id);
      }
      return jsonResp({ ok: true });
    }

    if (path === '/_internal/oauth-guard' && request.headers.get('X-Flow-Internal') === '1' && request.method === 'POST') {
      const sql = this.ctx.storage?.sql;
      const body = await request.json().catch(() => ({}));
      const ip = String(body.ip || 'unknown').slice(0, 128);
      const ip5m = `5m:${ip}`;
      const op = String(body.op || 'check');
      const now = Date.now();
      const windowMs = AUTH_FAIL_WINDOW_MS;
      const maxFails = AUTH_FAIL_MAX;
      const window5mMs = AUTH_FAIL_5MIN_WINDOW_MS;
      const maxFails5m = AUTH_FAIL_5MIN_MAX;
      const blockMs = AUTH_BLOCK_MS;

      if (op === 'reset') {
        this._oauthFailures.delete(ip);
        this._oauthFailures5m.delete(ip);
        if (sql) {
          try { sql.exec(`DELETE FROM oauth_failures WHERE ip = ?`, ip); } catch (_) {}
          try { sql.exec(`DELETE FROM oauth_failures WHERE ip = ?`, ip5m); } catch (_) {}
        }
        return jsonResp({ blocked: false, count: 0, count5m: 0, retryAfterSec: 0 });
      }

      if (sql) {
        try { sql.exec(`DELETE FROM oauth_failures WHERE reset_at < ?`, now); } catch (_) {}
      }
      for (const [k, v] of this._oauthFailures.entries()) {
        if (!v || v.resetAt < now) this._oauthFailures.delete(k);
      }
      for (const [k, v] of this._oauthFailures5m.entries()) {
        if (!v || v.resetAt < now) this._oauthFailures5m.delete(k);
      }

      let row = sql ? [...sql.exec(`SELECT count, reset_at FROM oauth_failures WHERE ip = ?`, ip)][0] : null;
      const memRow = this._oauthFailures.get(ip);
      let count = 0;
      let resetAt = now + windowMs;
      if (row && Number(row.reset_at) > now) {
        count = Number(row.count || 0);
        resetAt = Number(row.reset_at);
      } else if (memRow && memRow.resetAt > now) {
        count = Number(memRow.count || 0);
        resetAt = Number(memRow.resetAt);
      }

      let row5m = sql ? [...sql.exec(`SELECT count, reset_at FROM oauth_failures WHERE ip = ?`, ip5m)][0] : null;
      const memRow5m = this._oauthFailures5m.get(ip);
      let count5m = 0;
      let resetAt5m = now + window5mMs;
      if (row5m && Number(row5m.reset_at) > now) {
        count5m = Number(row5m.count || 0);
        resetAt5m = Number(row5m.reset_at);
      } else if (memRow5m && memRow5m.resetAt > now) {
        count5m = Number(memRow5m.count || 0);
        resetAt5m = Number(memRow5m.resetAt);
      }

      if (op === 'fail') {
        if (count >= maxFails && resetAt > now) {
          count += 1;
        } else {
          count += 1;
          resetAt = count >= maxFails ? (now + blockMs) : (count === 1 ? (now + windowMs) : resetAt);
        }
        if (count5m >= maxFails5m && resetAt5m > now) {
          count5m += 1;
        } else {
          count5m += 1;
          resetAt5m = count5m >= maxFails5m ? (now + blockMs) : (count5m === 1 ? (now + window5mMs) : resetAt5m);
        }
        this._oauthFailures.set(ip, { count, resetAt });
        this._oauthFailures5m.set(ip, { count: count5m, resetAt: resetAt5m });
        if (sql) {
          try { sql.exec(`INSERT OR REPLACE INTO oauth_failures (ip, count, reset_at) VALUES (?, ?, ?)`, ip, count, resetAt); } catch (_) {}
          try { sql.exec(`INSERT OR REPLACE INTO oauth_failures (ip, count, reset_at) VALUES (?, ?, ?)`, ip5m, count5m, resetAt5m); } catch (_) {}
        }
      }
      const blocked1m = count >= maxFails && resetAt > now;
      const blocked5m = count5m >= maxFails5m && resetAt5m > now;
      const blocked = blocked1m || blocked5m;
      const blockUntil = Math.max(blocked1m ? resetAt : 0, blocked5m ? resetAt5m : 0);
      const retryAfterSec = blocked ? Math.max(1, Math.ceil((blockUntil - now) / 1000)) : 0;
      return jsonResp({ blocked, count, count5m, retryAfterSec });
    }

    if (path === '/_internal/oauth-csrf' && request.headers.get('X-Flow-Internal') === '1' && request.method === 'POST') {
      const sql = this.ctx.storage?.sql;
      const body = await request.json().catch(() => ({}));
      const op = String(body.op || 'put');
      const handle = String(body.handle || '').trim();
      const now = Date.now();
      for (const [h, exp] of this._csrfHandles.entries()) {
        if (exp < now) this._csrfHandles.delete(h);
      }
      if (sql) {
        try { sql.exec(`DELETE FROM oauth_csrf WHERE exp < ?`, now); } catch (_) {}
      }
      if (!handle || !/^[0-9a-f_-]{16,128}$/i.test(handle)) {
        return jsonResp({ ok: false, error: 'invalid_csrf_handle' });
      }
      if (op === 'put') {
        const exp = Number(body.exp || 0) || (now + 10 * 60000);
        this._csrfHandles.set(handle, exp);
        if (sql) {
          try { sql.exec(`INSERT OR REPLACE INTO oauth_csrf (handle, exp) VALUES (?, ?)`, handle, exp); } catch (_) {}
        }
        return jsonResp({ ok: true });
      }
      if (op === 'consume') {
        let validExp = this._csrfHandles.get(handle) || 0;
        if (!validExp && sql) {
          try {
            const row = [...sql.exec(`SELECT exp FROM oauth_csrf WHERE handle = ?`, handle)][0];
            if (row) validExp = Number(row.exp || 0);
          } catch (_) {}
        }
        this._csrfHandles.delete(handle);
        if (sql) {
          try { sql.exec(`DELETE FROM oauth_csrf WHERE handle = ?`, handle); } catch (_) {}
        }
        if (!validExp || validExp < now) {
          return jsonResp({ ok: false, error: 'csrf_expired_or_missing' });
        }
        return jsonResp({ ok: true });
      }
      return jsonResp({ ok: false, error: 'unknown_op' });
    }

    if (path === '/_internal/auth-policy' && request.headers.get('X-Flow-Internal') === '1' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const op = String(body.op || 'lookup');
      const roomName = isValidRoomName(body.roomName) ? body.roomName : 'singleton';
      const loadPolicy = (rm) => {
        if (this._memAuthPolicies.has(rm)) return this._memAuthPolicies.get(rm);
        const raw = this.loadKv(`auth_policy_${rm}`, '');
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
              this._memAuthPolicies.set(rm, parsed);
              return parsed;
            }
          } catch (_) {}
        }
        return { activeClientKeyHash: '', revokedClientKeyHashes: [], tokenGen: 0 };
      };
      const savePolicy = (rm, pol) => {
        const clean = {
          activeClientKeyHash: String(pol.activeClientKeyHash || ''),
          revokedClientKeyHashes: Array.isArray(pol.revokedClientKeyHashes) ? pol.revokedClientKeyHashes.slice(-64) : [],
          tokenGen: Number(pol.tokenGen || 0) || 0
        };
        this._memAuthPolicies.set(rm, clean);
        this.saveKv(`auth_policy_${rm}`, JSON.stringify(clean));
        return clean;
      };
      const loadClientRoom = (kh) => {
        if (!kh) return '';
        if (this._memClientKeyMap.has(kh)) return this._memClientKeyMap.get(kh) || '';
        const rm = this.loadKv(`client_key_room_${kh}`, '');
        if (rm) this._memClientKeyMap.set(kh, rm);
        return rm;
      };
      const saveClientRoom = (kh, rm) => {
        if (!kh || !rm) return;
        this._memClientKeyMap.set(kh, rm);
        this.saveKv(`client_key_room_${kh}`, rm);
      };

      if (op === 'lookup') {
        const tokenHash = String(body.tokenHash || '').trim().toLowerCase();
        const pol = loadPolicy(roomName);
        const clientKeyRoom = tokenHash ? loadClientRoom(tokenHash) : '';
        const revSet = new Set(pol.revokedClientKeyHashes || []);
        const isKnownClientKey = Boolean(tokenHash && (clientKeyRoom || pol.activeClientKeyHash === tokenHash));
        const isRevoked = Boolean(tokenHash && revSet.has(tokenHash));
        return jsonResp({
          ok: true,
          activeClientKeyHash: pol.activeClientKeyHash || '',
          tokenGen: Number(pol.tokenGen || 0) || 0,
          isRevoked,
          isKnownClientKey,
          clientKeyRoom
        });
      }

      if (op === 'bind_client') {
        const clientKeyHash = String(body.clientKeyHash || '').trim().toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(clientKeyHash)) return jsonResp({ ok: false, error: 'invalid_client_key_hash' }, 400);
        const pol = loadPolicy(roomName);
        const revSet = new Set(pol.revokedClientKeyHashes || []);
        if (revSet.has(clientKeyHash)) {
          return jsonResp({ ok: false, error: 'client_key_revoked' }, 403);
        }
        pol.activeClientKeyHash = clientKeyHash;
        const saved = savePolicy(roomName, pol);
        saveClientRoom(clientKeyHash, roomName);
        return jsonResp({ ok: true, policy: saved });
      }

      if (op === 'revoke_room') {
        const newClientKeyHash = String(body.newClientKeyHash || '').trim().toLowerCase();
        const oldEnvClientKeyHash = String(body.oldEnvClientKeyHash || '').trim().toLowerCase();
        const pol = loadPolicy(roomName);
        const rev = new Set(pol.revokedClientKeyHashes || []);
        if (pol.activeClientKeyHash && pol.activeClientKeyHash !== newClientKeyHash) {
          rev.add(pol.activeClientKeyHash);
        }
        if (/^[0-9a-f]{64}$/.test(oldEnvClientKeyHash) && oldEnvClientKeyHash !== newClientKeyHash) {
          rev.add(oldEnvClientKeyHash);
        }
        if (newClientKeyHash && /^[0-9a-f]{64}$/.test(newClientKeyHash)) {
          rev.delete(newClientKeyHash);
          pol.activeClientKeyHash = newClientKeyHash;
          saveClientRoom(newClientKeyHash, roomName);
        } else {
          pol.activeClientKeyHash = '';
        }
        pol.revokedClientKeyHashes = [...rev];
        pol.tokenGen = (Number(pol.tokenGen || 0) || 0) + 1;
        const saved = savePolicy(roomName, pol);
        return jsonResp({ ok: true, policy: saved });
      }

      const loadScopedState = (rm) => {
        if (this._memScopedRevocations.has(rm)) return this._memScopedRevocations.get(rm);
        const raw = this.loadKv(`scoped_revocations_${rm}`, '');
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
              const st = {
                revokedJtis: (parsed.revokedJtis && typeof parsed.revokedJtis === 'object') ? parsed.revokedJtis : {},
                revokedAccounts: (parsed.revokedAccounts && typeof parsed.revokedAccounts === 'object') ? parsed.revokedAccounts : {},
                issued: (parsed.issued && typeof parsed.issued === 'object') ? parsed.issued : {}
              };
              this._memScopedRevocations.set(rm, st);
              return st;
            }
          } catch (_) {}
        }
        const empty = { revokedJtis: {}, revokedAccounts: {}, issued: {} };
        this._memScopedRevocations.set(rm, empty);
        return empty;
      };
      const saveScopedState = (rm, st) => {
        const now = Date.now();
        for (const [k, v] of Object.entries(st.revokedJtis || {})) {
          if (v && Number(v.exp) > 0 && Number(v.exp) < now) delete st.revokedJtis[k];
        }
        for (const [k, v] of Object.entries(st.issued || {})) {
          if (v && Number(v.exp) > 0 && Number(v.exp) < now) delete st.issued[k];
        }
        this._memScopedRevocations.set(rm, st);
        this.saveKv(`scoped_revocations_${rm}`, JSON.stringify(st));
        return st;
      };

      if (op === 'register_scoped') {
        const jti = String(body.jti || '').trim();
        const accountId = String(body.accountId || '').trim();
        const groupId = String(body.groupId || '').trim();
        const role = String(body.role || '').trim();
        const exp = Number(body.exp || 0) || (Date.now() + SCOPED_DEFAULT_TTL_SEC * 1000);
        const iat = Number(body.iat || 0) || Date.now();
        if (!jti || !accountId) return jsonResp({ ok: false, error: 'missing_fields' }, 400);
        const st = loadScopedState(roomName);
        st.issued[jti] = { accountId, groupId, role, exp, iat };
        saveScopedState(roomName, st);
        return jsonResp({ ok: true });
      }

      if (op === 'check_scoped') {
        const jti = String(body.jti || '').trim();
        const accountId = String(body.accountId || '').trim();
        const iat = Number(body.iat || 0);
        const st = loadScopedState(roomName);
        if (jti && st.revokedJtis[jti]) {
          return jsonResp({ ok: true, revoked: true, reason: 'jti_revoked' });
        }
        const acctRev = accountId ? st.revokedAccounts[accountId] : null;
        if (acctRev && Number(acctRev.revokedBefore || 0) > iat) {
          return jsonResp({ ok: true, revoked: true, reason: 'account_revoked' });
        }
        return jsonResp({ ok: true, revoked: false });
      }

      if (op === 'revoke_scoped') {
        const jti = String(body.jti || '').trim();
        const accountId = String(body.accountId || '').trim();
        const reqGroupId = String(body.groupId || '').trim();
        const actorGroupId = String(body.actorGroupId || '').trim();
        const isAdmin = body.isAdmin === true;
        if (!jti && !accountId) {
          return jsonResp({ ok: false, error: 'jti or accountId is required' }, 400);
        }
        const st = loadScopedState(roomName);
        if (!isAdmin) {
          if (!actorGroupId) {
            return jsonResp({ ok: false, error: 'Forbidden: leader groupId missing' }, 403);
          }
          if (reqGroupId && reqGroupId !== actorGroupId) {
            return jsonResp({ ok: false, error: 'Forbidden: cannot revoke tokens for another group' }, 403);
          }
          if (jti) {
            const meta = st.issued[jti];
            if (meta && meta.groupId !== actorGroupId) {
              return jsonResp({ ok: false, error: 'Forbidden: token belongs to another group' }, 403);
            }
            if (!meta && reqGroupId !== actorGroupId) {
              return jsonResp({ ok: false, error: 'Forbidden: cannot revoke unknown token outside own group' }, 403);
            }
          }
          if (accountId) {
            const acctEntries = Object.values(st.issued || {}).filter(x => x && x.accountId === accountId);
            if (acctEntries.some(x => x.groupId !== actorGroupId)) {
              return jsonResp({ ok: false, error: 'Forbidden: account belongs to another group' }, 403);
            }
            if (!acctEntries.length && reqGroupId !== actorGroupId) {
              return jsonResp({ ok: false, error: 'Forbidden: cannot revoke account outside own group' }, 403);
            }
          }
        }
        const now = Date.now();
        if (jti) {
          const meta = st.issued[jti];
          st.revokedJtis[jti] = { revokedAt: now, exp: Number(meta?.exp || 0) || (now + SCOPED_MAX_TTL_SEC * 1000) };
        }
        if (accountId) {
          const prevBefore = Number(st.revokedAccounts[accountId]?.revokedBefore || 0);
          st.revokedAccounts[accountId] = { revokedBefore: Math.max(now, prevBefore) };
          for (const [ijti, meta] of Object.entries(st.issued || {})) {
            if (meta && meta.accountId === accountId) {
              st.revokedJtis[ijti] = { revokedAt: now, exp: Number(meta.exp || 0) || (now + SCOPED_MAX_TTL_SEC * 1000) };
            }
          }
        }
        saveScopedState(roomName, st);
        return jsonResp({ ok: true, revoked: true, jti, accountId, revokedAt: now });
      }
      return jsonResp({ ok: false, error: 'unknown_op' }, 400);
    }

    if (path === '/_internal/consume-jti' && request.headers.get('X-Flow-Internal') === '1' && request.method === 'POST') {
      const sql = this.ctx.storage?.sql;
      const body = await request.json().catch(() => ({}));
      const jti = String(body.jti || '').trim();
      const exp = Number(body.exp || 0) || (Date.now() + 300000);
      if (!jti || !sql) return jsonResp({ ok: false, error: 'missing_jti' });
      const now = Date.now();
      try { sql.exec(`DELETE FROM used_jti WHERE exp < ?`, now); } catch (_) {}
      const existing = [...sql.exec(`SELECT jti FROM used_jti WHERE jti = ?`, jti)][0];
      if (existing) return jsonResp({ ok: false, error: 'replayed' });
      sql.exec(`INSERT INTO used_jti (jti, exp) VALUES (?, ?)`, jti, exp);
      return jsonResp({ ok: true });
    }

    const cloudStoreReady = !!(this.env.MUSE_FILES || this.ctx.storage?.sql);
    const reqRoom = request.headers.get('X-Flow-Room') || 'singleton';
    const rawScope = readScopeFromRequest(request);
    const scope = rawScope ? resolveLiveScopeFromWorkGroups(this.ctx.storage?.sql, reqRoom, rawScope) : null;

    if (path.startsWith('/api/v1/review/')) {
      if (!REVIEW_API_ENABLED) {
        return jsonResp({ ok: false, error: 'review_api_disabled', message: '当前版本已暂时关闭审片台接口' }, 403);
      }
      const reviewAuthed = request.headers.get('X-Flow-Review-Authed') === '1';
      return handleReviewRequest(request, this.env, {
        sql: this.ctx.storage?.sql,
        secret: this.getOrCreateSecret('fileSecret'),
        isAuthed: reviewAuthed,
        scope,
        waitUntil: p => runWaitUntil(this.ctx, p),
        scheduleAlarm: () => this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS),
        dispatchLocal: (body) => this.dispatchToBridge('POST', '/api/v1/review/cleanup', {}, body, 20000)
      });
    }

    if (path.startsWith('/api/v1/assets/')) {
      const assetsAuthed = request.headers.get('X-Flow-Review-Authed') === '1';
      return handleAssetsRequest(request, this.env, {
        sql: this.ctx.storage?.sql,
        secret: this.getOrCreateSecret('fileSecret'),
        isAuthed: assetsAuthed,
        scope,
        scheduleAlarm: () => this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS)
      });
    }

    if (path === '/api/v1/workbench/group-rules') {
      const rm = request.headers.get('X-Flow-Room') || 'singleton';
      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        try { assertScopedRestAccess(scope, path, 'POST', body, {}); } catch (e) { return jsonResp({ ok: false, error: e.message }, 403); }
        if (scope && !scope.allowCrossGroup && scope.groupId) {
          body.groupId = scope.groupId;
        }
        const saved = saveGroupRuleCache(this.ctx.storage?.sql, rm, body);
        return jsonResp({ ok: !!saved, rule: saved });
      }
      if (request.method === 'GET') {
        const q = {
          groupId: url.searchParams.get('groupId') || '',
          groupName: url.searchParams.get('groupName') || ''
        };
        try { assertScopedRestAccess(scope, path, 'GET', {}, q); } catch (e) { return jsonResp({ ok: false, error: e.message }, 403); }
        if (scope && !scope.allowCrossGroup && scope.groupId) {
          q.groupId = scope.groupId;
          q.groupName = '';
        }
        return jsonResp(readGroupRuleCache(this.ctx.storage?.sql, rm, q));
      }
    }

    if (path === '/api/v1/workbench/work-groups') {
      const rm = request.headers.get('X-Flow-Room') || 'singleton';
      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        try { assertScopedRestAccess(scope, path, 'POST', body, {}); } catch (e) { return jsonResp({ ok: false, error: e.message }, 403); }
        const list = saveWorkGroupsCache(this.ctx.storage?.sql, rm, body?.workGroups ?? body);
        return jsonResp({ ok: true, workGroups: list, count: list.length });
      }
      if (request.method === 'GET') {
        try { assertScopedRestAccess(scope, path, 'GET', {}, {}); } catch (e) { return jsonResp({ ok: false, error: e.message }, 403); }
        const res = readWorkGroupsCache(this.ctx.storage?.sql, rm);
        if (scope && !scope.allowCrossGroup && scope.groupId && Array.isArray(res.workGroups)) {
          const gid = String(scope.groupId).trim();
          res.workGroups = res.workGroups.filter(g => String(g?.id || g?.groupId || '').trim() === gid);
        }
        return jsonResp(res);
      }
    }

    if (path.startsWith('/bridge/')) {
      const roomName = request.headers.get('X-Flow-Room') || 'singleton';
      if (path === '/bridge/ws' && request.method === 'GET') {
        return this.handleBridgeWebSocket(request, url, roomName, cloudStoreReady);
      }
      const tokenHash = (request.headers.get('X-Flow-Bridge-Token-Hash') || '').trim().toLowerCase();
      const envBridgeAuthed = request.headers.get('X-Flow-Bridge-Env-Authed') === '1';
      const hdrBridgeHash = (request.headers.get('X-BAM-Bridge-KeyHash') || '').trim().toLowerCase();
      const boundBridgeHash = String(this.loadKv('bridgeKeyHash', '') || '').trim().toLowerCase();

      if (hdrBridgeHash && (!/^[0-9a-f]{64}$/.test(hdrBridgeHash) || (tokenHash && !timingSafeEq(hdrBridgeHash, tokenHash)))) {
        return jsonResp({ ok: false, error: 'Unauthorized: bridge key hash mismatch' }, 401, {}, false);
      }
      if (boundBridgeHash) {
        const hashMatches = Boolean(hdrBridgeHash && timingSafeEq(hdrBridgeHash, boundBridgeHash));
        const tokenHashMatches = Boolean(tokenHash && timingSafeEq(tokenHash, boundBridgeHash));
        if (!envBridgeAuthed && !hashMatches && !tokenHashMatches) {
          return jsonResp({ ok: false, error: 'Unauthorized: room is locked to bound bridge master key' }, 401, {}, false);
        }
      }

      if ((path === '/bridge/revoke-room' || path === '/bridge/rotate-key') && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const newClientKeyHash = String(body?.newClientKeyHash || '').trim().toLowerCase();
        const newBridgeKeyHash = String(body?.newBridgeKeyHash || '').trim().toLowerCase();
        if (newClientKeyHash && !/^[0-9a-f]{64}$/.test(newClientKeyHash)) {
          return jsonResp({ ok: false, error: 'Invalid newClientKeyHash format' }, 400, {}, false);
        }
        if (newBridgeKeyHash && !/^[0-9a-f]{64}$/.test(newBridgeKeyHash)) {
          return jsonResp({ ok: false, error: 'Invalid newBridgeKeyHash format' }, 400, {}, false);
        }
        const oldEnvClientKeyHash = (this.env.MUSE_API_TOKEN && this.env.MUSE_API_TOKEN !== this.env.BRIDGE_SECRET)
          ? await sha256Hex(this.env.MUSE_API_TOKEN)
          : '';
        const revRes = await querySysAuthPolicy(this.env, {
          op: 'revoke_room',
          roomName,
          newClientKeyHash,
          oldEnvClientKeyHash
        });
        this.rotateSecret('fileSecret');
        this.lastSnapshot = null;
        this.deleteKv('lastSnapshot');
        this._lastBoundClientKeyHash = newClientKeyHash || '';
        if (newBridgeKeyHash) {
          this.saveKv('bridgeKeyHash', newBridgeKeyHash);
        } else if (hdrBridgeHash && !boundBridgeHash) {
          this.saveKv('bridgeKeyHash', hdrBridgeHash);
        }
        if (this.ctx.storage?.sql) {
          try { this.ctx.storage.sql.exec(`DELETE FROM offline_queue`); } catch (_) {}
        }
        for (const [id, entry] of this.pendingRpc.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('Room bridge credentials rotated/revoked'));
          this.pendingRpc.delete(id);
        }
        for (const sock of [...this.bridgeSockets]) {
          try { sock.ws?.close?.(4003, 'Room bridge credentials rotated/revoked'); } catch (_) {}
          this.bridgeSockets.delete(sock);
        }
        return jsonResp({
          ok: true,
          revoked: true,
          roomName,
          tokenGen: revRes?.policy?.tokenGen || 1
        }, 200, {}, false);
      }

      if (path === '/bridge/ping' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (!boundBridgeHash && hdrBridgeHash) {
          this.saveKv('bridgeKeyHash', hdrBridgeHash);
        }
        const cHash = String(body?.clientKeyHash || '').trim().toLowerCase();
        if (/^[0-9a-f]{64}$/.test(cHash) && (!tokenHash || cHash !== tokenHash) && cHash !== this._lastBoundClientKeyHash) {
          const bindRes = await querySysAuthPolicy(this.env, { op: 'bind_client', roomName, clientKeyHash: cHash });
          if (bindRes?.ok) this._lastBoundClientKeyHash = cHash;
        }
        this.lastBridgeSeenAt = Date.now();
        this.saveKv('lastBridgeSeenAt', String(this.lastBridgeSeenAt));
        return jsonResp({
          ok: true,
          r2Available: cloudStoreReady,
          storageBackend: this.env.MUSE_FILES ? 'r2' : 'do-sqlite',
          offlineQueued: this.offlineQueueCount()
        });
      }

      const recordAutoReview = (meta, key, bytes, mimeType, storageBackend) => {
        if (!REVIEW_API_ENABLED || !key || meta?.autoSendToReview !== true || !this.ctx.storage?.sql) return;
        try {
          const sql = this.ctx.storage.sql;
          initReviewSchema(sql);
          const batch = safeReviewSeg(meta.batch || new Date().toISOString().slice(0, 10));
          const slot = safeReviewSeg(meta.slot || meta.taskId || 'S01');
          const stageType = 'raw';
          const slotKey = `${batch}::${slot}::${stageType}`;
          const prev = [...sql.exec(`SELECT COALESCE(MAX(version), 0) AS v FROM review_items WHERE room = ? AND (slot_key = ? OR (batch = ? AND slot = ? AND COALESCE(stage_type, 'final') = ?))`, roomName, slotKey, batch, slot, stageType)][0];
          const version = Number(prev?.v || 0) + 1;
          const ts = Date.now();
          const id = `${batch}_${slot}_${stageType}_v${version}_${ts}`;
          const title = String(meta.title || meta.fileName || '').slice(0, 160);
          sql.exec(
            `INSERT INTO review_items (id, room, batch, slot, version, title, account, prompt, video_key, mime_type, size, storage, stage_type, slot_key, console_task_id, local_path, platform, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id, roomName, batch, slot, version, title, String(meta.originAccountId || '').slice(0, 80), String(meta.prompt || '').slice(0, 400),
            key, String(mimeType || 'video/mp4'), Number(bytes || 0), storageBackend === 'r2' ? 'r2' : (this.env?.MUSE_FILES ? 'r2' : 'sql'),
            stageType, slotKey, String(meta.taskId || '').slice(0, 120), '', String(meta.platform || '').slice(0, 40), ts, ts + REVIEW_TTL_MS
          );
          runWaitUntil(this.ctx, this.dispatchToBridge('POST', '/api/v1/workbench/notify', {}, { reason: 'review_uploaded', batch, slot, stageType, id, title }, 3000));
        } catch (_) {}
      };

      const loadMultipartSession = (uploadId) => {
        if (!uploadId) return null;
        if (this._multipartSessions.has(uploadId)) return this._multipartSessions.get(uploadId);
        const raw = this.loadKv(`mp_upload_${uploadId}`, '');
        if (!raw) return null;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.uploadId === uploadId) {
            this._multipartSessions.set(uploadId, parsed);
            return parsed;
          }
        } catch (_) {}
        return null;
      };

      const saveMultipartSession = (sess) => {
        this._multipartSessions.set(sess.uploadId, sess);
        const persistCopy = { ...sess };
        delete persistCopy._r2Handle;
        this.saveKv(`mp_upload_${sess.uploadId}`, JSON.stringify(persistCopy));
      };

      const deleteMultipartSession = (uploadId) => {
        this._multipartSessions.delete(uploadId);
        this.deleteKv(`mp_upload_${uploadId}`);
      };

      const abortAndDeleteMultipartSession = async (sess) => {
        if (!sess) return;
        try {
          if (sess.storageBackend === 'r2') {
            const handle = sess._r2Handle || (typeof this.env.MUSE_FILES?.resumeMultipartUpload === 'function'
              ? this.env.MUSE_FILES.resumeMultipartUpload(sess.r2Key, sess.r2UploadId)
              : null);
            if (handle && typeof handle.abort === 'function') {
              await handle.abort().catch(() => {});
            }
          } else {
            const sqlMediaStore = this.getSqlMediaStore();
            if (sqlMediaStore?.abortWrite) sqlMediaStore.abortWrite(sess.key);
          }
        } catch (_) {}
        deleteMultipartSession(sess.uploadId);
      };

      const isMultipartSessionExpired = (sess, now = Date.now()) => {
        if (!sess) return true;
        const exp = Number(sess.expiresAt || 0) || (Number(sess.createdAt || 0) + MULTIPART_UPLOAD_TTL_MS);
        return exp > 0 && now >= exp;
      };

      if (path === '/bridge/transfer' && request.method === 'POST') {
        try {
          const body = await request.json();
          if (roomName !== 'singleton' && !(this.lastBridgeSeenAt > 0)) {
            return jsonResp({ ok: false, error: '安全拦截：请先在浏览器客户端建立连接后再使用云端中继' }, 403);
          }
          const res = await performCloudTransfer(
            body,
            this.env,
            url.origin,
            this.getSqlMediaStore(),
            roomName,
            k => this.buildRoomSignedFileUrl(url.origin, k, roomName),
            url.hostname
          );
          if (res?.ok && res?.key) {
            await this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS);
            recordAutoReview(body, res.key, res.bytes, body.mimeType || 'video/mp4', res.storageBackend);
          }
          return jsonResp(res);
        } catch (e) {
          const msg = String(e.message || e);
          return jsonResp({ ok: false, error: msg }, /安全拦截|不允许/.test(msg) ? 403 : 500);
        }
      }

      if (path === '/bridge/transfer-binary' && (request.method === 'POST' || request.method === 'PUT')) {
        try {
          if (roomName !== 'singleton' && !(this.lastBridgeSeenAt > 0)) {
            return jsonResp({ ok: false, error: '安全拦截：请先在浏览器客户端建立连接后再使用云端中继' }, 403);
          }
          let headerMeta = {};
          const metaHdr = request.headers.get('X-Transfer-Meta');
          if (metaHdr) {
            try { headerMeta = JSON.parse(decodeURIComponent(metaHdr)); } catch (_) {
              try { headerMeta = JSON.parse(metaHdr); } catch (_) {}
            }
          }
          const taskId = sanitizeTaskIdSlug(url.searchParams.get('taskId') || headerMeta.taskId || Date.now());
          const fileName = String(url.searchParams.get('fileName') || headerMeta.fileName || `${taskId}.mp4`).trim();
          const mimeType = String(url.searchParams.get('mimeType') || headerMeta.mimeType || request.headers.get('Content-Type') || 'video/mp4').split(';')[0].trim() || 'video/mp4';
          const declaredLen = Number(request.headers.get('Content-Length') || 0);
          if (declaredLen > MAX_TRANSFER_BYTES) {
            return jsonResp({ ok: false, error: `视频大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）` }, 413);
          }
          const safeLeaf = fileName.replace(/[^A-Za-z0-9._-\u4e00-\u9fa5]/g, '_') || 'video.mp4';
          const key = `videos/${taskId}/${safeLeaf}`;
          const r2Key = roomName && roomName !== 'singleton' ? `${roomName}/${key}` : key;
          const useR2 = !!this.env.MUSE_FILES;
          const sqlMediaStore = this.getSqlMediaStore();
          if (!useR2 && declaredLen > MAX_SQLITE_SINGLE_BYTES) {
            return jsonResp({ ok: false, error: `无 R2 兜底模式下单文件上限为 ${Math.round(MAX_SQLITE_SINGLE_BYTES / (1024 * 1024))} MiB` }, 413);
          }

          let totalBytes = 0;
          let storageBackend = '';
          if (useR2 && request.body && declaredLen > 0) {
            const putObj = await this.env.MUSE_FILES.put(r2Key, request.body, { httpMetadata: { contentType: mimeType } });
            totalBytes = Number(putObj?.size || declaredLen);
            storageBackend = 'r2';
          } else if (useR2) {
            const buf = await request.arrayBuffer();
            totalBytes = buf.byteLength;
            if (!(totalBytes > 0)) return jsonResp({ ok: false, error: '上传文件大小为 0' }, 400);
            if (totalBytes > MAX_TRANSFER_BYTES) {
              return jsonResp({ ok: false, error: `视频大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）` }, 413);
            }
            await this.env.MUSE_FILES.put(r2Key, buf, { httpMetadata: { contentType: mimeType } });
            storageBackend = 'r2';
          } else if (sqlMediaStore) {
            const buf = await request.arrayBuffer();
            totalBytes = buf.byteLength;
            if (!(totalBytes > 0)) return jsonResp({ ok: false, error: '上传文件大小为 0' }, 400);
            if (totalBytes > MAX_SQLITE_SINGLE_BYTES) {
              return jsonResp({ ok: false, error: `无 R2 兜底模式下单文件上限为 ${Math.round(MAX_SQLITE_SINGLE_BYTES / (1024 * 1024))} MiB` }, 413);
            }
            let committed = false;
            try {
              sqlMediaStore.beginWrite(key, totalBytes);
              sqlMediaStore.appendBuffer(key, buf, 0);
              sqlMediaStore.commitWrite(key, mimeType, totalBytes);
              committed = true;
              storageBackend = 'do-sqlite';
            } finally {
              if (!committed && sqlMediaStore.abortWrite) sqlMediaStore.abortWrite(key);
            }
          } else {
            return jsonResp({ ok: false, error: '云端未配置可用存储后端' }, 500);
          }

          if (!(totalBytes > 0)) return jsonResp({ ok: false, error: '上传文件大小为 0' }, 400);
          const cloudVideoUrl = await this.buildRoomSignedFileUrl(url.origin, key, roomName);
          await this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS);
          const reviewMeta = {
            ...headerMeta,
            taskId,
            fileName,
            autoSendToReview: headerMeta.autoSendToReview === true || url.searchParams.get('autoSendToReview') === '1'
          };
          recordAutoReview(reviewMeta, key, totalBytes, mimeType, storageBackend);
          return jsonResp({ ok: true, key, cloudVideoUrl, bytes: totalBytes, storageBackend });
        } catch (e) {
          const msg = String(e.message || e);
          return jsonResp({ ok: false, error: msg }, /安全拦截|不允许/.test(msg) ? 403 : 500);
        }
      }

      if (path === '/bridge/transfer-multipart/init' && request.method === 'POST') {
        try {
          if (roomName !== 'singleton' && !(this.lastBridgeSeenAt > 0)) {
            return jsonResp({ ok: false, error: '安全拦截：请先在浏览器客户端建立连接后再使用云端中继' }, 403);
          }
          await this.cleanupExpiredMultipartSessions(Date.now()).catch(() => {});
          const body = await request.json();
          const taskId = sanitizeTaskIdSlug(body?.taskId || Date.now());
          const fileName = String(body?.fileName || `${taskId}.mp4`).trim();
          const mimeType = String(body?.mimeType || 'video/mp4').trim() || 'video/mp4';
          const totalBytes = Number(body?.totalBytes || 0);
          if (!(totalBytes > 0)) {
            return jsonResp({ ok: false, error: 'totalBytes 必须大于 0' }, 400);
          }
          if (totalBytes > MAX_TRANSFER_BYTES) {
            return jsonResp({ ok: false, error: `视频大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）` }, 413);
          }

          const safeLeaf = fileName.replace(/[^A-Za-z0-9._-\u4e00-\u9fa5]/g, '_') || 'video.mp4';
          const key = `videos/${taskId}/${safeLeaf}`;
          const r2Key = roomName && roomName !== 'singleton' ? `${roomName}/${key}` : key;
          const canR2Multipart = Boolean(this.env.MUSE_FILES && typeof this.env.MUSE_FILES.createMultipartUpload === 'function');
          const sqlMediaStore = this.getSqlMediaStore();

          if (!canR2Multipart && totalBytes > MAX_SQLITE_SINGLE_BYTES) {
            return jsonResp({
              ok: false,
              error: `当前云端网关未绑定支持分片上传的 R2 存储桶，单文件上限为 ${Math.round(MAX_SQLITE_SINGLE_BYTES / (1024 * 1024))} MiB`
            }, 413);
          }

          let uploadId = '';
          let r2UploadId = '';
          let r2Handle = null;
          let storageBackend = '';
          if (canR2Multipart) {
            r2Handle = await this.env.MUSE_FILES.createMultipartUpload(r2Key, { httpMetadata: { contentType: mimeType } });
            r2UploadId = String(r2Handle?.uploadId || crypto.randomUUID());
            uploadId = `r2_${crypto.randomUUID().replace(/-/g, '')}`;
            storageBackend = 'r2';
          } else if (sqlMediaStore) {
            sqlMediaStore.beginWrite(key, totalBytes);
            uploadId = `sql_${crypto.randomUUID().replace(/-/g, '')}`;
            storageBackend = 'do-sqlite';
          } else {
            return jsonResp({ ok: false, error: '云端未配置可用存储后端' }, 500);
          }

          const nowTs = Date.now();
          const sess = {
            uploadId,
            r2UploadId,
            _r2Handle: r2Handle,
            roomName,
            key,
            r2Key,
            mimeType,
            totalBytes,
            uploadedBytes: 0,
            partSizes: {},
            sqlChunkIdx: 0,
            storageBackend,
            meta: {
              taskId,
              fileName,
              autoSendToReview: body?.autoSendToReview === true,
              batch: String(body?.batch || ''),
              slot: String(body?.slot || ''),
              title: String(body?.title || ''),
              originAccountId: String(body?.originAccountId || ''),
              prompt: String(body?.prompt || ''),
              platform: String(body?.platform || '')
            },
            createdAt: nowTs,
            updatedAt: nowTs,
            expiresAt: nowTs + MULTIPART_UPLOAD_TTL_MS
          };
          saveMultipartSession(sess);
          await this.scheduleCleanupAlarm(MULTIPART_UPLOAD_TTL_MS);
          return jsonResp({
            ok: true,
            uploadId,
            key,
            chunkSize: BRIDGE_MULTIPART_CHUNK_BYTES,
            maxChunkBytes: BRIDGE_MULTIPART_MAX_PART_BYTES,
            storageBackend,
            expiresAt: sess.expiresAt
          });
        } catch (e) {
          return jsonResp({ ok: false, error: sanitizePublicError(e, 'storage_error') }, 500);
        }
      }

      if (path === '/bridge/transfer-multipart/part' && (request.method === 'PUT' || request.method === 'POST')) {
        try {
          if (roomName !== 'singleton' && !(this.lastBridgeSeenAt > 0)) {
            return jsonResp({ ok: false, error: '安全拦截：请先在浏览器客户端建立连接后再使用云端中继' }, 403);
          }
          const uploadId = String(url.searchParams.get('uploadId') || '').trim();
          const partNumber = Number(url.searchParams.get('partNumber') || 0);
          if (!uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
            return jsonResp({ ok: false, error: '无效的 uploadId 或 partNumber' }, 400);
          }
          const sess = loadMultipartSession(uploadId);
          if (!sess || sess.roomName !== roomName) {
            return jsonResp({ ok: false, error: '分片上传会话不存在或已过期' }, 404);
          }
          if (isMultipartSessionExpired(sess)) {
            await abortAndDeleteMultipartSession(sess);
            return jsonResp({ ok: false, error: '分片上传会话已过期并已清理' }, 404);
          }
          const contentLen = Number(request.headers.get('Content-Length') || 0);
          if (contentLen > BRIDGE_MULTIPART_MAX_PART_BYTES) {
            return jsonResp({ ok: false, error: `单个分片超过上限（${Math.round(BRIDGE_MULTIPART_MAX_PART_BYTES / (1024 * 1024))} MiB）` }, 413);
          }
          const partSizes = (sess.partSizes && typeof sess.partSizes === 'object') ? sess.partSizes : {};
          const prevPartBytes = Number(partSizes[String(partNumber)] || 0);
          const currentCumulative = Number(sess.uploadedBytes || 0);
          if (contentLen > 0 && (currentCumulative - prevPartBytes + contentLen) > MAX_TRANSFER_BYTES) {
            await abortAndDeleteMultipartSession(sess);
            return jsonResp({ ok: false, error: `分片累计大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB），已中止上传` }, 413);
          }
          const buf = await request.arrayBuffer();
          if (!(buf.byteLength > 0)) {
            return jsonResp({ ok: false, error: '分片数据为空' }, 400);
          }
          if (buf.byteLength > BRIDGE_MULTIPART_MAX_PART_BYTES) {
            return jsonResp({ ok: false, error: `单个分片超过上限（${Math.round(BRIDGE_MULTIPART_MAX_PART_BYTES / (1024 * 1024))} MiB）` }, 413);
          }
          const nextCumulative = currentCumulative - prevPartBytes + buf.byteLength;
          if (nextCumulative > MAX_TRANSFER_BYTES) {
            await abortAndDeleteMultipartSession(sess);
            return jsonResp({ ok: false, error: `分片累计大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB），已中止上传` }, 413);
          }

          let etag = '';
          if (sess.storageBackend === 'r2') {
            const handle = sess._r2Handle || (typeof this.env.MUSE_FILES?.resumeMultipartUpload === 'function'
              ? this.env.MUSE_FILES.resumeMultipartUpload(sess.r2Key, sess.r2UploadId)
              : null);
            if (!handle) {
              deleteMultipartSession(uploadId);
              return jsonResp({ ok: false, error: 'R2 分片上传句柄已丢失，请重新初始化上传' }, 410);
            }
            const uploadedPart = await handle.uploadPart(partNumber, buf);
            etag = String(uploadedPart?.etag || '');
            partSizes[String(partNumber)] = buf.byteLength;
            sess.partSizes = partSizes;
            sess.uploadedBytes = nextCumulative;
            sess.updatedAt = Date.now();
            saveMultipartSession(sess);
          } else {
            const sqlMediaStore = this.getSqlMediaStore();
            if (!sqlMediaStore) return jsonResp({ ok: false, error: 'SQLite 存储不可用' }, 500);
            if (nextCumulative > MAX_SQLITE_SINGLE_BYTES) {
              sqlMediaStore.abortWrite(sess.key);
              deleteMultipartSession(uploadId);
              return jsonResp({ ok: false, error: `无 R2 兜底模式下单文件上限为 ${Math.round(MAX_SQLITE_SINGLE_BYTES / (1024 * 1024))} MiB` }, 413);
            }
            sess.sqlChunkIdx = sqlMediaStore.appendBuffer(sess.key, buf, Number(sess.sqlChunkIdx || 0));
            partSizes[String(partNumber)] = buf.byteLength;
            sess.partSizes = partSizes;
            sess.uploadedBytes = nextCumulative;
            sess.updatedAt = Date.now();
            etag = `sql-part-${partNumber}`;
            saveMultipartSession(sess);
          }
          await this.scheduleCleanupAlarm(MULTIPART_UPLOAD_TTL_MS);
          return jsonResp({ ok: true, partNumber, etag, bytes: buf.byteLength, cumulativeBytes: sess.uploadedBytes });
        } catch (e) {
          return jsonResp({ ok: false, error: sanitizePublicError(e, 'storage_error') }, 500);
        }
      }

      if (path === '/bridge/transfer-multipart/complete' && request.method === 'POST') {
        try {
          if (roomName !== 'singleton' && !(this.lastBridgeSeenAt > 0)) {
            return jsonResp({ ok: false, error: '安全拦截：请先在浏览器客户端建立连接后再使用云端中继' }, 403);
          }
          const body = await request.json();
          const uploadId = String(body?.uploadId || '').trim();
          const sess = loadMultipartSession(uploadId);
          if (!sess || sess.roomName !== roomName) {
            return jsonResp({ ok: false, error: '分片上传会话不存在或已过期' }, 404);
          }
          if (isMultipartSessionExpired(sess)) {
            await abortAndDeleteMultipartSession(sess);
            return jsonResp({ ok: false, error: '分片上传会话已过期并已清理' }, 404);
          }

          let finalBytes = 0;
          if (sess.storageBackend === 'r2') {
            const rawParts = Array.isArray(body?.parts)
              ? body.parts
                  .map(p => ({ partNumber: Number(p?.partNumber), etag: String(p?.etag || '') }))
                  .filter(p => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.etag)
              : [];
            if (!rawParts.length) {
              return jsonResp({ ok: false, error: '缺少已上传的分片列表 parts' }, 400);
            }
            const seenPartNums = new Set();
            const parts = [];
            for (const p of rawParts) {
              if (seenPartNums.has(p.partNumber)) {
                await abortAndDeleteMultipartSession(sess);
                return jsonResp({ ok: false, error: `分片列表存在重复 partNumber=${p.partNumber}` }, 400);
              }
              seenPartNums.add(p.partNumber);
              parts.push(p);
            }
            parts.sort((a, b) => a.partNumber - b.partNumber);

            const partSizes = (sess.partSizes && typeof sess.partSizes === 'object') ? sess.partSizes : {};
            const completedPartsBytes = parts.reduce((sum, p) => sum + Number(partSizes[String(p.partNumber)] || 0), 0);
            const totalCumulative = Math.max(Number(sess.uploadedBytes || 0), completedPartsBytes);
            if (totalCumulative > MAX_TRANSFER_BYTES) {
              await abortAndDeleteMultipartSession(sess);
              return jsonResp({ ok: false, error: `分片累计大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB），已中止合并` }, 413);
            }

            const handle = sess._r2Handle || (typeof this.env.MUSE_FILES?.resumeMultipartUpload === 'function'
              ? this.env.MUSE_FILES.resumeMultipartUpload(sess.r2Key, sess.r2UploadId)
              : null);
            if (!handle) {
              deleteMultipartSession(uploadId);
              return jsonResp({ ok: false, error: 'R2 分片上传句柄已丢失，请重新上传' }, 410);
            }
            const completedObj = await handle.complete(parts);
            const reportedSize = Number(completedObj?.size || 0);
            if (reportedSize > MAX_TRANSFER_BYTES) {
              try { await this.env.MUSE_FILES?.delete?.(sess.r2Key); } catch (_) {}
              deleteMultipartSession(uploadId);
              return jsonResp({ ok: false, error: `合并后文件大小超出安全传输上限（${Math.round(MAX_TRANSFER_BYTES / (1024 * 1024))} MiB）` }, 413);
            }
            finalBytes = reportedSize || totalCumulative || Number(sess.totalBytes || 0);
          } else {
            const sqlMediaStore = this.getSqlMediaStore();
            if (!sqlMediaStore) return jsonResp({ ok: false, error: 'SQLite 存储不可用' }, 500);
            const sqlTotal = Number(sess.uploadedBytes || sess.totalBytes || 0);
            if (sqlTotal > MAX_SQLITE_SINGLE_BYTES || sqlTotal > MAX_TRANSFER_BYTES) {
              await abortAndDeleteMultipartSession(sess);
              return jsonResp({ ok: false, error: `分片累计大小超出安全传输上限（${Math.round(Math.min(MAX_SQLITE_SINGLE_BYTES, MAX_TRANSFER_BYTES) / (1024 * 1024))} MiB）` }, 413);
            }
            sqlMediaStore.commitWrite(sess.key, sess.mimeType, sqlTotal);
            finalBytes = sqlTotal;
          }

          deleteMultipartSession(uploadId);
          const cloudVideoUrl = await this.buildRoomSignedFileUrl(url.origin, sess.key, roomName);
          await this.scheduleCleanupAlarm(EPHEMERAL_MEDIA_TTL_MS);
          recordAutoReview(sess.meta, sess.key, finalBytes, sess.mimeType, sess.storageBackend);
          return jsonResp({
            ok: true,
            key: sess.key,
            cloudVideoUrl,
            bytes: finalBytes,
            storageBackend: sess.storageBackend
          });
        } catch (e) {
          return jsonResp({ ok: false, error: sanitizePublicError(e, 'storage_error') }, 500);
        }
      }

      if (path === '/bridge/transfer-multipart/abort' && request.method === 'POST') {
        try {
          const body = await request.json().catch(() => ({}));
          const uploadId = String(body?.uploadId || '').trim();
          const sess = loadMultipartSession(uploadId);
          if (sess && sess.roomName === roomName) {
            if (sess.storageBackend === 'r2') {
              const handle = sess._r2Handle || (typeof this.env.MUSE_FILES?.resumeMultipartUpload === 'function'
                ? this.env.MUSE_FILES.resumeMultipartUpload(sess.r2Key, sess.r2UploadId)
                : null);
              if (handle && typeof handle.abort === 'function') {
                try { await handle.abort(); } catch (_) {}
              }
            } else {
              const sqlMediaStore = this.getSqlMediaStore();
              if (sqlMediaStore?.abortWrite) sqlMediaStore.abortWrite(sess.key);
            }
            deleteMultipartSession(uploadId);
          }
          return jsonResp({ ok: true, aborted: true });
        } catch (e) {
          return jsonResp({ ok: false, error: sanitizePublicError(e, 'storage_error') }, 500);
        }
      }

      if (path === '/bridge/poll' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (!boundBridgeHash && hdrBridgeHash) {
          this.saveKv('bridgeKeyHash', hdrBridgeHash);
        }
        const cHash = String(body?.clientKeyHash || '').trim().toLowerCase();
        if (/^[0-9a-f]{64}$/.test(cHash) && (!tokenHash || cHash !== tokenHash) && cHash !== this._lastBoundClientKeyHash) {
          const bindRes = await querySysAuthPolicy(this.env, { op: 'bind_client', roomName, clientKeyHash: cHash });
          if (bindRes?.ok) this._lastBoundClientKeyHash = cHash;
        }
        this.lastBridgeSeenAt = Date.now();
        this.saveKv('lastBridgeSeenAt', String(this.lastBridgeSeenAt));
        if (body?.version) {
          this.saveKv('clientVersion', String(body.version).slice(0, 32));
        }
        if (body?.aiDocs) {
          this.saveLiveAiDocs(body.aiDocs, body.version);
        }
        if (body?.snapshot) {
          this.lastSnapshot = body.snapshot;
          this.saveKv('lastSnapshot', body.snapshot);
        }

        const immediate = this.collectUndispatched();
        if (immediate.length > 0) {
          return jsonResp({ ok: true, r2Available: cloudStoreReady, requests: immediate });
        }

        const waitMs = Math.min(25000, Math.max(1000, Number(body?.waitMs) || 22000));
        const requests = await new Promise(resolve => {
          let settled = false;
          const onAbort = () => done([]);
          const done = list => {
            if (settled) return;
            settled = true;
            clearTimeout(tm);
            this.bridgeWaiters.delete(done);
            try { request.signal?.removeEventListener?.('abort', onAbort); } catch (_) {}
            resolve(list);
          };
          const tm = setTimeout(() => done([]), waitMs);
          this.bridgeWaiters.add(done);
          try {
            if (request.signal?.aborted) {
              done([]);
              return;
            }
            request.signal?.addEventListener?.('abort', onAbort, { once: true });
          } catch (_) {}
        });
        if (!request.signal?.aborted) {
          this.lastBridgeSeenAt = Date.now();
        }
        return jsonResp({ ok: true, r2Available: cloudStoreReady, requests });
      }

      if (path === '/bridge/reply' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        this.lastBridgeSeenAt = Date.now();
        const entry = this.pendingRpc.get(body?.id);
        if (entry) {
          clearTimeout(entry.timer);
          this.pendingRpc.delete(body.id);
          entry.resolve(body.data);
        }
        return jsonResp({ ok: true });
      }
      return jsonResp({ ok: false, error: 'Not found' }, 404);
    }

    if (path.startsWith('/files/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const key = path.slice('/files/'.length).split('/').map(safeDecodeUri).join('/');
      if (!key || key.includes('..') || key.includes('\\') || key.startsWith('__software_update__/')) {
        return jsonResp({ ok: false, error: 'Forbidden file key' }, 403);
      }
      const roomParam = url.searchParams.get('room') || 'singleton';
      const sigOk = await this.verifyRoomFileRequest(request, key, roomParam);
      if (!sigOk) {
        return jsonResp({ ok: false, error: 'Invalid or expired file signature' }, 403);
      }
      if (this.env.MUSE_FILES) {
        const r2Key = roomParam === 'singleton' ? key : `${roomParam}/${key}`;
        const rangeHeader = request.headers.get('Range');
        const obj = await this.env.MUSE_FILES.get(r2Key, rangeHeader ? { range: request.headers } : undefined);
        if (obj) {
          const headers = new Headers(corsHeaders());
          obj.writeHttpMetadata(headers);
          applySafeMediaHeaders(headers, headers.get('Content-Type'));
          headers.set('Accept-Ranges', 'bytes');
          headers.set('ETag', obj.httpEtag);
          return new Response(request.method === 'HEAD' ? null : obj.body, {
            status: rangeHeader && obj.range ? 206 : 200,
            headers
          });
        }
      }
      return this.serveSqlFile(request, key);
    }

    if (path === '/mcp') {
      const sessionId = request.headers.get('Mcp-Session-Id') || crypto.randomUUID();
      const roomHdr = request.headers.get('X-Flow-Room') || 'singleton';
      const rawAgentHdr = safeDecodeUri(request.headers.get('X-BAM-Agent') || '');
      const callerAgent = scope
        ? String(scope.label || scope.accountId || '').trim().slice(0, 80)
        : String(url.searchParams.get('agent') || rawAgentHdr || '').trim().slice(0, 80);
      if (request.method === 'DELETE') {
        return new Response(null, { status: 204, headers: corsHeaders() });
      }
      if (request.method === 'GET') {
        // MCP Streamable HTTP allows 405 when server does not initiate standalone server-push SSE streams
        return new Response(JSON.stringify({ ok: true, transport: 'streamable-http', bridgeOnline: this.isBridgeOnline(), ...(callerAgent ? { callerAgent } : {}) }), {
          status: 405,
          headers: { Allow: 'POST, DELETE, OPTIONS', 'Content-Type': 'application/json', ...corsHeaders() }
        });
      }
      if (request.method === 'POST') {
        let payload = null;
        try {
          payload = await readBoundedJson(request, MAX_RPC_JSON_BYTES);
        } catch (err) {
          if (err && err.status === 413) return jsonResp({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload Too Large' } }, 413);
          return jsonResp({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
        }
        if (!payload || typeof payload !== 'object') return jsonResp({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
        if (Array.isArray(payload)) {
          const rawResults = (await Promise.all(payload.map(m => this.handleJsonRpcOne(m, url.origin, roomHdr, callerAgent, scope)))).filter(Boolean);
          if (!rawResults.length) return new Response(null, { status: 202, headers: { 'Mcp-Session-Id': sessionId, ...corsHeaders() } });
          const has403 = rawResults.some(r => r && r.__httpStatus === 403);
          const cleanResults = rawResults.map(r => {
            if (r && r.__httpStatus) { const { __httpStatus, ...rest } = r; return rest; }
            return r;
          });
          return jsonResp(cleanResults, has403 ? 403 : 200, { 'Mcp-Session-Id': sessionId });
        }
        const single = await this.handleJsonRpcOne(payload, url.origin, roomHdr, callerAgent, scope);
        if (!single) return new Response(null, { status: 202, headers: { 'Mcp-Session-Id': sessionId, ...corsHeaders() } });
        if (single.__httpStatus) {
          const { __httpStatus, ...rest } = single;
          return jsonResp(rest, __httpStatus, { 'Mcp-Session-Id': sessionId });
        }
        return jsonResp(single, 200, { 'Mcp-Session-Id': sessionId });
      }
    }

    if (path === '/api/v1/software-update' || path === '/api/v1/software-update/download' || path === '/release/latest' || path === '/release/download') {
      return this.handleSoftwareUpdate(request, url, path);
    }

    if (path === '/feedback/report' || path === '/api/v1/admin/feedback' || path.startsWith('/api/v1/admin/feedback/')) {
      return this.handleUserFeedback(request, url, path);
    }

    if (path === '/api/v1/ai-docs' && request.method === 'GET') {
      const liveDocs = this.getLiveAiDocs();
      if (liveDocs && !this.isBridgeOnline()) {
        return jsonResp({ ok: true, cached: true, ...liveDocs });
      }
    }

    if (path.startsWith('/api/v1/')) {
      const allowedRest = new Set([
        '/api/v1/status',
        '/api/v1/schema',
        '/api/v1/ai-docs',
        '/api/v1/batches',
        '/api/v1/tasks',
        '/api/v1/tasks/action',
        '/api/v1/long-tasks',
        '/api/v1/long-tasks/action',
        '/api/v1/tts',
        '/api/v1/elevenlabs/tts',
        '/api/v1/voice-lock/voices',
        '/api/v1/voice-lock/sts',
        '/api/v1/team/groups',
        '/api/v1/team/group-rules',
        '/api/v1/team/talk',
        '/api/v1/team/dispatch',
        '/api/v1/team/receipt'
      ]);
      if (!allowedRest.has(path) && !/^\/api\/v1\/batches\/[^/]+$/.test(path)) {
        return jsonResp({ ok: false, error: 'Forbidden: remote access to local system config routes is blocked' }, 403);
      }
      const query = Object.fromEntries(url.searchParams.entries());
      const restRoom = request.headers.get('X-Flow-Room') || 'singleton';
      const rawRestAgentHdr = safeDecodeUri(request.headers.get('X-BAM-Agent') || '');
      const restAgent = scope
        ? String(scope.label || scope.accountId || '').trim().slice(0, 80)
        : String(url.searchParams.get('agent') || rawRestAgentHdr || '').trim().slice(0, 80);
      let body = {};
      if (request.method === 'POST') {
        try {
          body = await readBoundedJson(request, MAX_RPC_JSON_BYTES);
        } catch (err) {
          if (err && err.status === 413) return jsonResp({ ok: false, error: 'Payload Too Large' }, 413);
          return jsonResp({ ok: false, error: 'Invalid JSON payload' }, 400);
        }
      }
      if (scope) {
        try {
          assertScopedRestAccess(scope, path, request.method, body, query);
        } catch (scopeErr) {
          return jsonResp({ ok: false, error: String(scopeErr.message || 'Forbidden') }, 403);
        }
      }
      if (path === '/api/v1/tasks/action' && request.method === 'POST') {
        if (BLOCKED_TASK_ACTIONS.has(String(body?.action || '').trim().toLowerCase())) {
          return jsonResp({ ok: false, error: 'Forbidden: task action is not allowed remotely' }, 403);
        }
      }
      if (path === '/api/v1/long-tasks/action' && request.method === 'POST') {
        if (BLOCKED_LONG_TASK_ACTIONS.has(String(body?.action || '').trim().toLowerCase())) {
          return jsonResp({ ok: false, error: 'Forbidden: long-task action is not allowed remotely' }, 403);
        }
      }
      if (path === '/api/v1/team/groups' && request.method === 'GET') {
        query.includeAllGroups = false;
      }
      try {
        if (path === '/api/v1/status' && request.method === 'GET' && !this.isBridgeOnline()) {
          return jsonResp({ ok: true, online: false, ready: false });
        }
        if (path === '/api/v1/team/talk' && request.method === 'POST') {
          return jsonResp(await this.handleTeamTalk(body, restRoom, restAgent, scope));
        }
        if (path === '/api/v1/team/dispatch' && request.method === 'POST') {
          return jsonResp(await this.handleTeamDispatch(body, restRoom, restAgent, scope));
        }
        if (path === '/api/v1/team/dispatch' && request.method === 'GET') {
          return jsonResp(await this.handleTeamDispatchStatus(query, restRoom, restAgent, scope));
        }
        if (path === '/api/v1/team/receipt' && request.method === 'POST') {
          const out = await this.handleTeamReceipt(body, restRoom, restAgent, scope);
          return jsonResp(out, out?.ok === false && out?.error === 'review_api_disabled' ? 403 : 200);
        }
        if (request.method === 'POST' && (path === '/api/v1/batches' || path === '/api/v1/long-tasks')) {
          try {
            body = this.assertAndNormalizeSubmissionArgs(body);
          } catch (guardErr) {
            return jsonResp({ ok: false, error: String(guardErr.message || guardErr) }, guardErr?.status === 403 ? 403 : 400);
          }
        }
        const isHeavyTtsRoute = path === '/api/v1/tts' || path === '/api/v1/elevenlabs/tts' || path === '/api/v1/voice-lock/sts' || Boolean(
          body?.tts ||
          body?.batchTemplate?.tts ||
          (Array.isArray(body?.items) && body.items.some(x => x?.tts)) ||
          (Array.isArray(body?.segments) && body.segments.some(x => x?.tts)) ||
          (Array.isArray(body?.batches) && body.batches.some(b => b?.tts || (Array.isArray(b?.items) && b.items.some(x => x?.tts)) || (Array.isArray(b?.segments) && b.segments.some(x => x?.tts))))
        );
        if (scope?.accountId && path.startsWith('/api/v1/team/')) {
          if (request.method === 'GET') {
            query.callerAccountId = String(scope.accountId);
          } else if (body && typeof body === 'object' && !Array.isArray(body)) {
            body.callerAccountId = String(scope.accountId);
          }
        }
        let data = await this.dispatchToBridge(request.method, path, query, body, isHeavyTtsRoute ? 300000 : 45000, restAgent);
        if (scope && path === '/api/v1/team/groups' && data && typeof data === 'object' && !Array.isArray(data)) {
          data = { ...data, _self: buildScopeSelfEnvelope(scope) };
        }
        if (path === '/api/v1/status' && data && typeof data === 'object' && !Array.isArray(data)) {
          data = sanitizeStatusPayload(data);
          if (data.online === false && !data.platforms) {
            return jsonResp({ ok: true, online: false, ready: false });
          }
          if (scope) {
            data = { ...data, _self: buildScopeSelfEnvelope(scope) };
          }
        }
        if (path === '/api/v1/voice-lock/voices' && data && typeof data === 'object') {
          data = sanitizeVoicesPayload(data);
        }
        if ((path === '/api/v1/tts' || path === '/api/v1/elevenlabs/tts' || path === '/api/v1/voice-lock/sts') && data && typeof data === 'object') {
          const keepB64 = path === '/api/v1/tts' ? (body?.includeAudioBase64 !== false) : (body?.includeAudioBase64 === true);
          data = await this.persistEphemeralTtsAudio(data, url.origin, restRoom, keepB64);
        }
        if (path === '/api/v1/tasks' && request.method === 'GET' && data && typeof data === 'object') {
          const proxySecret = String(this.env?.BRIDGE_SECRET || this.env?.OAUTH_SIGNING_SECRET || this.getOrCreateSecret('fileSecret') || '').trim();
          data = await rewriteMuseTaskUrlsForProxy(data, url.origin, proxySecret, restRoom);
        }
        return jsonResp(data);
      } catch (e) {
        if (e && e.status === 403) {
          return jsonResp({ ok: false, error: sanitizePublicError(e, 'Forbidden') }, 403);
        }
        return jsonResp({ ok: false, error: 'bridge_request_failed' }, 502);
      }
    }

    return jsonResp({ ok: false, error: 'Not found' }, 404);
  }
}

function renderOAuthAuthorizePage(targetHost, errorMsg = '', csrfHandle = '') {
  const errHtml = errorMsg
    ? `<div style="background:#7f1d1d;border:1px solid #ef4444;color:#fecaca;padding:10px 12px;border-radius:8px;font-size:13px;margin:10px 0">${escapeHtml(errorMsg)}</div>`
    : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>授权连接 火狐多账户管理</title>
        <style>body{font-family:system-ui,sans-serif;background:#111827;color:#f9fafb;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
        .box{background:#1f2937;padding:28px;border-radius:14px;width:90%;max-width:380px;box-shadow:0 10px 30px rgba(0,0,0,.4)}
        h2{margin:0 0 8px;font-size:18px}p{color:#9ca3af;font-size:13px;line-height:1.5}
        input{width:100%;box-sizing:border-box;padding:10px 12px;margin:14px 0;border-radius:8px;border:1px solid #374151;background:#111827;color:#fff}
        button{width:100%;padding:10px;border:0;border-radius:8px;background:#10b981;color:#fff;font-weight:600;cursor:pointer}</style></head>
        <body><form class="box" method="POST"><h2>连接「火狐多账户管理」</h2><p>授权目标：<strong>${escapeHtml(targetHost)}</strong></p><p>输入软件「设置 → 网络 AI 与私人云网关」中的 API 密钥以完成授权：</p>${errHtml}
        <input type="hidden" name="csrf" value="${escapeHtml(csrfHandle)}">
        <input type="password" name="pin" placeholder="API 密钥 (fbk_...)" required autofocus>
        <button type="submit">允许授权连接</button></form></body></html>`;
}

export default {
  async fetch(origRequest, env) {
    const rawUrl = new URL(origRequest.url);
    const rawPath = rawUrl.pathname;
    if (origRequest.method === 'OPTIONS') {
      const isBridgeOrOAuth = rawPath.startsWith('/bridge/') || rawPath.startsWith('/oauth/');
      if (isBridgeOrOAuth) {
        return new Response(null, { status: 403, headers: corsHeaders(false) });
      }
      return new Response(null, { status: 204, headers: corsHeaders(true) });
    }

    // Strip ALL caller-injected X-Flow-* internal routing headers
    const cleanHeaders = stripInternalFlowHeaders(new Headers(origRequest.headers));
    let request = new Request(origRequest, { headers: cleanHeaders });
    let url = new URL(request.url);
    const origin = url.origin;
    let path = url.pathname;

    // Block URL path-token routes (/u/<token>/mcp) when no Bearer header is sent unless ALLOW_URL_TOKEN=1.
    // Backward-compatible safe upgrade: if a legacy connector card still hits /u/<stale_token>/mcp
    // while already sending an explicit Authorization: Bearer <token> header, strip /u/<ignored>
    // and authenticate strictly against the Bearer header (never using the URL path segment).
    const uMatch = /^\/u\/([^/]+)(\/.*)?$/.exec(path);
    if (uMatch) {
      const hasBearerHdr = /^\s*Bearer\s+\S+/i.test(request.headers.get('Authorization') || '');
      const allowUrlToken = String(env.ALLOW_URL_TOKEN || '').trim() === '1';
      if (!allowUrlToken && !hasBearerHdr) {
        const fastBlocked = isIpBlockedFast(request);
        if (fastBlocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(fastBlocked) }, false);
        }
        const g = await recordAuthFailure(request, env);
        if (g?.blocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
        }
        return jsonResp(
          { ok: false, error: 'Forbidden: URL path token routes (/u/<token>/...) are disabled. Use Authorization: Bearer <token> header instead.' },
          403,
          {},
          false
        );
      }
      let pathTok = '';
      try { pathTok = decodeURIComponent(uMatch[1]); } catch (_) { pathTok = uMatch[1]; }
      const subPath = (uMatch[2] || '/mcp').replace(/^\/+/, '/');
      const hdrs = new Headers(request.headers);
      if (allowUrlToken && !hasBearerHdr && pathTok) {
        hdrs.set('Authorization', `Bearer ${pathTok}`);
      }
      const hasBody = !['GET', 'HEAD'].includes(request.method) && request.body != null;
      request = new Request(`${origin}${subPath}${url.search}`, {
        method: request.method,
        headers: hdrs,
        ...(hasBody ? { body: request.body, duplex: 'half' } : {})
      });
      url = new URL(request.url);
      path = url.pathname;
    }

    // Public health & discovery endpoints
    if (path === '/' || path === '/health') {
      return jsonResp({ ok: true });
    }

    // Public read-only software release channel (writes require authenticated PUT /api/v1/software-update with RELEASE_PUBLISH_TOKEN)
    if ((path === '/release/latest' || path === '/release/download') && request.method === 'GET') {
      if (!env.FLOW_HUB) return jsonResp({ ok: false, error: 'FLOW_HUB not bound' }, 500);
      const pubStub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__public_release__'));
      return pubStub.fetch(withRoomHeader(request, '__public_release__'));
    }

    // Public write-only user error feedback upload endpoint (strict 512 KB cap + per-IP sliding rate limit + server-side secret scrub)
    if (path === '/feedback/report') {
      if (request.method !== 'POST') {
        return jsonResp({ ok: false, error: 'Method not allowed' }, 405);
      }
      if (!env.FLOW_HUB) return jsonResp({ ok: false, error: 'FLOW_HUB not bound' }, 500);
      const fbHeaders = stripInternalFlowHeaders(new Headers(request.headers));
      fbHeaders.set('X-Flow-Room', '__feedback_inbox__');
      fbHeaders.set('X-Flow-Client-Ip', getClientIp(request));
      const fbStub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__feedback_inbox__'));
      return fbStub.fetch(new Request(request, { headers: fbHeaders }));
    }

    // RFC 9728 / MCP OAuth 2.0 Discovery + PKCE flow
    if (path === '/.well-known/oauth-protected-resource') {
      return jsonResp({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ['header']
      });
    }
    if (path === '/.well-known/oauth-authorization-server') {
      return jsonResp({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256', 'plain'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post']
      });
    }
    if (path === '/oauth/register' && request.method === 'POST') {
      const reg = await request.json().catch(() => ({}));
      return jsonResp({
        client_id: `muse_client_${crypto.randomUUID().slice(0, 8)}`,
        client_name: reg.client_name || 'Remote MCP Client',
        redirect_uris: reg.redirect_uris || [],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none'
      }, 201, {}, false);
    }
    if (path === '/oauth/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri') || '';
      if (!isValidOAuthRedirectUri(redirectUri, url.hostname)) {
        return jsonResp({ ok: false, error: 'invalid_redirect_uri' }, 400, {}, false);
      }
      const challenge = url.searchParams.get('code_challenge') || '';
      const method = url.searchParams.get('code_challenge_method') || 'S256';
      if (!challenge || challenge.length < 32 || (method !== 'S256' && method !== 'plain')) {
        return jsonResp({ ok: false, error: 'invalid_request', error_description: 'PKCE code_challenge is required' }, 400, {}, false);
      }
      let targetHost = '';
      let redirectOrigin = '';
      try {
        const ru = new URL(redirectUri);
        targetHost = ru.host;
        redirectOrigin = ru.origin;
      } catch (_) {}
      const cspFormAction = redirectOrigin ? `form-action 'self' ${redirectOrigin}` : "form-action 'self'";
      const authPageHeaders = {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; ${cspFormAction}`,
        'Referrer-Policy': 'no-referrer'
      };
      const isHttpsCookie = url.protocol === 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1';
      const csrfCookieName = isHttpsCookie ? '__Host-bam_oauth_csrf' : 'bam_oauth_csrf';
      const issueCsrfCookieAndHandle = async () => {
        const csrfHandle = crypto.randomUUID().replace(/-/g, '');
        if (env.FLOW_HUB) {
          const oauthStub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__sys_oauth__'));
          await oauthStub.fetch(new Request('https://internal/_internal/oauth-csrf', {
            method: 'POST',
            headers: { 'X-Flow-Internal': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ op: 'put', handle: csrfHandle, exp: Date.now() + 10 * 60000 })
          })).catch(() => {});
        }
        const cookieStr = `${csrfCookieName}=${csrfHandle}; HttpOnly; ${url.protocol === 'https:' ? 'Secure; ' : ''}SameSite=Lax; Path=/; Max-Age=600`;
        return { csrfHandle, cookieStr };
      };

      const issueAuthCodeRedirect = async (roomName, accountId, autoBound) => {
        const roomPolicy = await querySysAuthPolicy(env, { op: 'lookup', roomName, tokenHash: '' });
        const tokenGen = Number(roomPolicy?.tokenGen || 0) || 0;
        const state = url.searchParams.get('state') || '';
        const code = await signJwtLike(await resolveOAuthSecret(env), {
          kind: 'auth_code',
          jti: crypto.randomUUID(),
          room: roomName,
          ...(accountId ? { accountId } : {}),
          gen: tokenGen,
          challenge,
          method,
          redirectUri,
          exp: Date.now() + 5 * 60000
        });
        const target = new URL(redirectUri);
        target.searchParams.set('code', code);
        if (state) target.searchParams.set('state', state);
        const targetHref = target.toString();
        const statusMsg = autoBound
          ? `✅ 已自动绑定容器身份，正在返回 ${escapeHtml(targetHost)}…`
          : `✅ 授权成功，正在返回 ${escapeHtml(targetHost)}…`;
        const redirectHtml = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${escapeHtml(targetHref)}"><title>授权成功，正在跳转…</title></head><body style="font-family:system-ui,sans-serif;background:#111827;color:#f9fafb;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0"><div style="text-align:center"><p>${statusMsg}</p><p><a href="${escapeHtml(targetHref)}" style="color:#10b981">若未自动跳转，请点击此处继续</a></p></div><script>window.location.replace(${JSON.stringify(targetHref)});</script></body></html>`;
        return new Response(redirectHtml, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Frame-Options': 'DENY',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'",
            'Referrer-Policy': 'no-referrer'
          }
        });
      };

      if (request.method === 'GET') {
        const auto = await verifySignedOAuthContainer(request, env);
        if (auto.verified) {
          return issueAuthCodeRedirect(auto.roomName, auto.accountId, true);
        }
        const { csrfHandle, cookieStr } = await issueCsrfCookieAndHandle();
        return new Response(renderOAuthAuthorizePage(targetHost, '', csrfHandle), {
          headers: { ...authPageHeaders, 'Set-Cookie': cookieStr }
        });
      }
      if (request.method === 'POST') {
        const fastBlocked = isIpBlockedFast(request);
        if (fastBlocked) {
          return new Response(renderOAuthAuthorizePage(targetHost, `尝试次数过多，请 ${fastBlocked} 秒后再试。`, ''), {
            status: 429,
            headers: { ...authPageHeaders, 'Retry-After': String(fastBlocked) }
          });
        }
        const clientIp = getClientIp(request);
        const oauthStub = env.FLOW_HUB ? env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__sys_oauth__')) : null;
        if (oauthStub) {
          try {
            const chk = await oauthStub.fetch(new Request('https://internal/_internal/oauth-guard', {
              method: 'POST',
              headers: { 'X-Flow-Internal': '1', 'Content-Type': 'application/json' },
              body: JSON.stringify({ ip: clientIp, op: 'check' })
            })).then(r => r.json());
            if (chk && chk.blocked) {
              const sec = Math.max(1, Number(chk.retryAfterSec) || 900);
              blockedIpUntil.set(clientIp, Date.now() + sec * 1000);
              return new Response(renderOAuthAuthorizePage(targetHost, `尝试次数过多，请 ${sec} 秒后再试。`, ''), {
                status: 429,
                headers: { ...authPageHeaders, 'Retry-After': String(sec) }
              });
            }
          } catch (_) {}
        }

        const fd = await request.formData();
        const formCsrf = String(fd.get('csrf') || '').trim();
        const cookieCsrf = getCookieValue(request, csrfCookieName) || getCookieValue(request, 'bam_oauth_csrf');
        let csrfOk = Boolean(formCsrf && cookieCsrf && timingSafeEq(formCsrf, cookieCsrf));
        if (csrfOk && oauthStub) {
          const consumedCsrf = await oauthStub.fetch(new Request('https://internal/_internal/oauth-csrf', {
            method: 'POST',
            headers: { 'X-Flow-Internal': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ op: 'consume', handle: formCsrf })
          })).then(r => r.json()).catch(() => ({ ok: false }));
          csrfOk = Boolean(consumedCsrf && consumedCsrf.ok);
        }
        if (!csrfOk) {
          const g = await recordAuthFailure(request, env);
          if (g?.blocked) {
            return new Response(renderOAuthAuthorizePage(targetHost, `尝试次数过多，请 ${g.retryAfterSec || 900} 秒后再试。`, ''), {
              status: 429,
              headers: { ...authPageHeaders, 'Retry-After': String(g.retryAfterSec || 900) }
            });
          }
          const { csrfHandle, cookieStr } = await issueCsrfCookieAndHandle();
          return new Response(renderOAuthAuthorizePage(targetHost, '安全校验失败（CSRF 令牌无效或已过期），请重新提交。', csrfHandle), {
            status: 403,
            headers: { ...authPageHeaders, 'Set-Cookie': cookieStr }
          });
        }

        const pin = String(fd.get('pin') || '').trim();
        const singleTenantOnly = String(env.SINGLE_TENANT_ONLY || '').trim() === '1';
        let roomName = '';
        if (pin) {
          const pinHash = await sha256Hex(pin);
          const apiTok = String(env.MUSE_API_TOKEN || '').trim();
          const brgSec = String(env.BRIDGE_SECRET || '').trim();
          const candidateRm = (!singleTenantOnly && isSelfProvisionedKey(pin)) ? await deriveRoomName(pin) : 'singleton';
          const pol = await querySysAuthPolicy(env, { op: 'lookup', roomName: candidateRm, tokenHash: pinHash });
          if (pol?.isRevoked) {
            roomName = '';
          } else if (pol?.clientKeyRoom && isValidRoomName(pol.clientKeyRoom)) {
            const cPol = await querySysAuthPolicy(env, { op: 'lookup', roomName: pol.clientKeyRoom, tokenHash: pinHash });
            if (!cPol?.isRevoked && (!cPol?.activeClientKeyHash || cPol.activeClientKeyHash === pinHash)) {
              roomName = pol.clientKeyRoom;
            }
          } else if (!singleTenantOnly && isSelfProvisionedKey(pin)) {
            roomName = candidateRm;
          } else if (apiTok && await timingSafeSecretEq(pin, apiTok)) {
            if (!pol?.activeClientKeyHash || pol.activeClientKeyHash === pinHash) {
              roomName = (!singleTenantOnly && isSelfProvisionedKey(pin)) ? await deriveRoomName(pin) : 'singleton';
            }
          } else if (brgSec && await timingSafeSecretEq(pin, brgSec)) {
            roomName = (!singleTenantOnly && isSelfProvisionedKey(pin)) ? await deriveRoomName(pin) : 'singleton';
          }
        }
        if (!roomName) {
          const g = await recordAuthFailure(request, env);
          if (g?.blocked) {
            return new Response(renderOAuthAuthorizePage(targetHost, `尝试次数过多，请 ${g.retryAfterSec || 900} 秒后再试。`, ''), {
              status: 429,
              headers: { ...authPageHeaders, 'Retry-After': String(g.retryAfterSec || 900) }
            });
          }
          const { csrfHandle, cookieStr } = await issueCsrfCookieAndHandle();
          return new Response(renderOAuthAuthorizePage(targetHost, 'API 密钥不正确，请核对「设置 → 网络 AI 与私人云网关」中的密钥后重试。', csrfHandle), {
            status: 403,
            headers: { ...authPageHeaders, 'Set-Cookie': cookieStr }
          });
        }
        if (oauthStub) {
          oauthStub.fetch(new Request('https://internal/_internal/oauth-guard', {
            method: 'POST',
            headers: { 'X-Flow-Internal': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ ip: clientIp, op: 'reset' })
          })).catch(() => {});
        }
        const hdrContainer = String(request.headers.get('X-BAM-OAuth-Container') || '').trim();
        const boundAccountId = /^firefox-container-\d+$/.test(hdrContainer) ? hdrContainer : '';
        return issueAuthCodeRedirect(roomName, boundAccountId, false);
      }
    }
    if (path === '/oauth/token' && request.method === 'POST') {
      const secret = await resolveOAuthSecret(env);
      const ct = request.headers.get('Content-Type') || '';
      const params = ct.includes('application/json')
        ? sanitizeJsonPayload(await request.json().catch(() => ({})))
        : Object.fromEntries((await request.formData().catch(() => new FormData())).entries());

      const issueTokenPair = async (roomName, accountId, curGen) => {
        const now = Date.now();
        const accessToken = await signJwtLike(secret, {
          scope: 'mcp',
          room: roomName,
          aud: `${origin}/mcp`,
          ...(accountId ? { accountId } : {}),
          gen: curGen,
          iat: now,
          exp: now + OAUTH_TOKEN_TTL_MS
        });
        const refreshToken = await signJwtLike(secret, {
          kind: 'refresh_token',
          room: roomName,
          ...(accountId ? { accountId } : {}),
          gen: curGen,
          iat: now,
          exp: now + 365 * 86400000
        });
        return jsonResp({
          access_token: accessToken,
          refresh_token: refreshToken,
          token_type: 'Bearer',
          expires_in: Math.floor(OAUTH_TOKEN_TTL_MS / 1000)
        }, 200, {}, false);
      };

      if (String(params.grant_type || '') === 'refresh_token') {
        const rClaims = await verifyJwtLike(secret, String(params.refresh_token || ''));
        if (!rClaims || rClaims.kind !== 'refresh_token') {
          return jsonResp({ error: 'invalid_grant' }, 400, {}, false);
        }
        const roomName = isValidRoomName(rClaims.room) ? rClaims.room : 'singleton';
        const roomPol = await querySysAuthPolicy(env, { op: 'lookup', roomName, tokenHash: '' });
        const curGen = Number(roomPol?.tokenGen || 0) || 0;
        if ((Number(rClaims.gen) || 0) < curGen) {
          return jsonResp({ error: 'invalid_grant', error_description: 'refresh token revoked' }, 400, {}, false);
        }
        const accountId = rClaims.accountId ? String(rClaims.accountId) : '';
        if (accountId) {
          const check = await querySysAuthPolicy(env, {
            op: 'check_scoped',
            roomName,
            jti: 'oauth',
            accountId,
            iat: Number(rClaims.iat || 0)
          });
          if (check?.revoked) {
            return jsonResp({ error: 'invalid_grant', error_description: 'refresh token revoked' }, 400, {}, false);
          }
        }
        return issueTokenPair(roomName, accountId, curGen);
      }

      const claims = await verifyJwtLike(secret, String(params.code || ''));
      if (!claims || claims.kind !== 'auth_code' || !claims.jti) {
        return jsonResp({ error: 'invalid_grant' }, 400, {}, false);
      }
      if (params.redirect_uri && claims.redirectUri && String(params.redirect_uri) !== String(claims.redirectUri)) {
        return jsonResp({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, 400, {}, false);
      }
      if (!claims.challenge) {
        return jsonResp({ error: 'invalid_grant', error_description: 'PKCE challenge missing' }, 400, {}, false);
      }
      const verifier = String(params.code_verifier || '');
      const computed = claims.method === 'plain' ? verifier : await sha256Base64Url(verifier);
      if (!verifier || computed !== claims.challenge) return jsonResp({ error: 'invalid_grant', error_description: 'PKCE mismatch' }, 400, {}, false);
      const roomName = isValidRoomName(claims.room) ? claims.room : 'singleton';
      const roomPol = await querySysAuthPolicy(env, { op: 'lookup', roomName, tokenHash: '' });
      const curGen = Number(roomPol?.tokenGen || 0) || 0;
      if ((Number(claims.gen) || 0) < curGen) {
        return jsonResp({ error: 'invalid_grant', error_description: 'authorization code revoked' }, 400, {}, false);
      }
      if (env.FLOW_HUB) {
        const oauthStub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__sys_oauth__'));
        const consumed = await oauthStub.fetch(new Request('https://internal/_internal/consume-jti', {
          method: 'POST',
          headers: { 'X-Flow-Internal': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ jti: claims.jti, exp: claims.exp || (Date.now() + 300000) })
        })).then(r => r.json()).catch(() => ({ ok: false }));
        if (!consumed || !consumed.ok) {
          return jsonResp({ error: 'invalid_grant', error_description: 'authorization code already used' }, 400, {}, false);
        }
      }
      const accountId = claims.accountId ? String(claims.accountId) : '';
      return issueTokenPair(roomName, accountId, curGen);
    }


    // Signed cloud video playback/download verified per-room inside the room's Durable Object
    if (path.startsWith('/files/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const roomParam = url.searchParams.get('room') || 'singleton';
      if (!isValidRoomName(roomParam)) {
        return jsonResp({ ok: false, error: 'Invalid room parameter' }, 403);
      }
      const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName(roomParam));
      return stub.fetch(withRoomHeader(request, roomParam));
    }

    // Bridge full-duplex WebSocket endpoint (supports pre-upgrade auth or first-frame { type:'auth', bridgeSecret, ... })
    if (path === '/bridge/ws') {
      if (request.method !== 'GET') {
        return jsonResp({ ok: false, error: 'Method not allowed' }, 405, {}, false);
      }
      const upgrade = String(request.headers.get('Upgrade') || '').toLowerCase();
      if (upgrade !== 'websocket') {
        return jsonResp({ ok: false, error: 'Expected Upgrade: websocket' }, 426, { Upgrade: 'websocket' }, false);
      }
      const fastBlocked = isIpBlockedFast(request);
      if (fastBlocked) {
        return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(fastBlocked) }, false);
      }
      const wsAuth = await resolveBridgeWsPreAuth(request, env);
      if (wsAuth.attempted && !wsAuth.ok) {
        const g = await recordAuthFailure(request, env);
        if (g?.blocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
        }
        return jsonResp({
          ok: false,
          error: wsAuth.rejectedQuerySecret
            ? 'URL query secrets (?token= / ?bridgeSecret=) are forbidden; use Authorization header or first-frame auth'
            : 'API 密钥校验失败'
        }, 401, {}, false);
      }
      const qRoom = url.searchParams.get('room') || '';
      const targetRoom = wsAuth.ok
        ? wsAuth.roomName
        : (isValidRoomName(qRoom) ? qRoom : 'singleton');
      const bridgeReq = withRoomHeader(request, targetRoom);
      const bHdrs = new Headers(bridgeReq.headers);
      bHdrs.set('X-Flow-Client-Ip', getClientIp(request));
      bHdrs.set('X-Flow-Bridge-PreAuthed', wsAuth.ok ? '1' : '0');
      if (wsAuth.tokenHash) bHdrs.set('X-Flow-Bridge-Token-Hash', wsAuth.tokenHash);
      bHdrs.set('X-Flow-Bridge-Env-Authed', wsAuth.envBridgeAuthed ? '1' : '0');
      if (wsAuth.selectedProtocol) bHdrs.set('X-Flow-WS-Protocol', wsAuth.selectedProtocol);
      const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName(targetRoom));
      const resp = await stub.fetch(new Request(bridgeReq, { headers: bHdrs }));
      if (resp && (resp.status === 101 || resp.webSocket)) {
        return resp;
      }
      if (resp && (resp.status === 401 || resp.status === 403)) {
        const g = await recordAuthFailure(request, env);
        if (g?.blocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
        }
      }
      return resp;
    }

    // Bridge endpoints (authenticated strictly with BRIDGE_SECRET or non-client fbk_* master key; no wildcard CORS)
    if (path.startsWith('/bridge/')) {
      const fastBlocked = isIpBlockedFast(request);
      if (fastBlocked) {
        return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(fastBlocked) }, false);
      }
      const auth = await resolveBridgeAuth(request, env);
      if (!auth.ok) {
        const g = await recordAuthFailure(request, env);
        if (g?.blocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
        }
        return jsonResp({ ok: false, error: 'API 密钥校验失败' }, 401, {}, false);
      }
      const bridgeReq = withRoomHeader(request, auth.roomName);
      const bHdrs = new Headers(bridgeReq.headers);
      if (auth.tokenHash) bHdrs.set('X-Flow-Bridge-Token-Hash', auth.tokenHash);
      bHdrs.set('X-Flow-Bridge-Env-Authed', auth.envBridgeAuthed ? '1' : '0');
      const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName(auth.roomName));
      const resp = await stub.fetch(new Request(bridgeReq, { headers: bHdrs }));
      if (resp.status === 401 || resp.status === 403) {
        const g = await recordAuthFailure(request, env);
        if (g?.blocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
        }
      }
      const hdrs = new Headers(resp.headers);
      hdrs.delete('Access-Control-Allow-Origin');
      hdrs.delete('Access-Control-Allow-Methods');
      hdrs.delete('Access-Control-Allow-Headers');
      return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: hdrs });
    }

    // OpenAPI schema endpoint (stealth: requires valid auth; returns 404 when unauthenticated)
    if (path === '/openapi.json') {
      const fastBlocked = isIpBlockedFast(request);
      if (fastBlocked) {
        return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(fastBlocked) }, false);
      }
      const auth = await resolveMuseAuth(request, env);
      if (!auth.ok) {
        if (request.headers.get('Authorization')) {
          const g = await recordAuthFailure(request, env);
          if (g?.blocked) {
            return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
          }
        }
        return jsonResp({ ok: false, error: 'Not found' }, 404, {}, false);
      }
      const openApiPlatforms = ['flow', 'flow_paid', 'vids', 'nanobanana', 'gpt', 'colab', 'runninghub', ...(DREAMINA_ENABLED ? ['dreamina'] : []), 'muses', 'muses_image', 'heygen'];
      const openApiModules = ['multi', 'mv', 'inf'];
      return jsonResp({
        openapi: '3.1.0',
        info: {
          title: '火狐多账户管理 Remote AI Control API',
          version: '1.14.0',
          description: `远程控制「火狐多账户管理」多平台（Flow / Nano Banana / ChatGPT / Colab G4+L4 / RunningHub${DREAMINA_ENABLED ? ' / Dreamina Seedance 2.0 Fast' : ''} / Muses 网页批量视频池 / ElevenLabs）AI 视频与图像调度网关。重要默认规则：提交 Colab / RunningHub 的 H3 任务（multi 多参考与 mv 数字人）时，H3 生成词优化（opt: true）默认已自动打开，AI 无需询问用户是否开启优化，仅当用户明确要求原样锁定提示词不优化时才传 opt: false；Muses 无生成词优化。`
        },
        servers: [{ url: origin }],
        components: {
          securitySchemes: {
            bearerAuth: { type: 'http', scheme: 'bearer' },
            oauth2: {
              type: 'oauth2',
              flows: {
                authorizationCode: {
                  authorizationUrl: `${origin}/oauth/authorize`,
                  tokenUrl: `${origin}/oauth/token`,
                  scopes: { mcp: 'Remote AI Sandbox Control' }
                }
              }
            }
          }
        },
        security: [{ bearerAuth: [] }, { oauth2: ['mcp'] }],
        paths: {
          '/api/v1/status': { get: { operationId: 'getStatus', summary: '获取全平台在线可用状态与聚合可用额度' } },
          '/api/v1/schema': {
            get: {
              operationId: 'getSchema',
              summary: `动态获取各平台参数规范（含 flow 视频 / nanobanana 生图 / gpt / colab / runninghub${DREAMINA_ENABLED ? ' / dreamina' : ''}）`,
              parameters: [
                {
                  name: 'platform',
                  in: 'query',
                  required: false,
                  schema: { type: 'string', enum: ['all', ...openApiPlatforms] }
                }
              ]
            }
          },
          '/api/v1/ai-docs': { get: { operationId: 'getAiDocs', summary: '获取当前客户端最新实时使用说明与 H3 导演规范' } },
          '/api/v1/batches': {
            post: {
              operationId: 'submitBatch',
              summary: `提交批量视频/图像任务（H3 生成词优化 opt: true 默认开启，强制云端直达网盘/Muse）`,
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['platform'],
                      properties: {
                        platform: { type: 'string', enum: openApiPlatforms },
                        module: { type: 'string', enum: openApiModules },
                        model: { type: 'string' },
                        ...(DREAMINA_ENABLED ? {
                          unlimited: { type: 'boolean', default: false, description: '仅 Dreamina 历史兼容字段（当前均为纯积分模式）' }
                        } : {}),
                        aspect: { type: 'string', default: '9:16' },
                        resolution: { type: 'string' },
                        duration: { type: ['string', 'number'] },
                        copies: { type: 'integer', minimum: 1, maximum: 5, default: 1 }
                      }
                    }
                  }
                }
              }
            }
          },
          '/api/v1/tasks': {
            get: {
              operationId: 'getTasks',
              summary: '查询远程任务进度与云端视频链接',
              parameters: [
                {
                  name: 'platform',
                  in: 'query',
                  required: false,
                  schema: { type: 'string', enum: ['all', ...openApiPlatforms] }
                }
              ]
            }
          },
          '/api/v1/tasks/action': {
            post: {
              operationId: 'manageTasks',
              summary: '重试、一键重新生成、暂停/继续、单条/整批取消、改词重跑与手动传网盘',
              requestBody: {
                required: false,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        platform: { type: 'string', enum: openApiPlatforms },
                        action: { type: 'string', enum: ['retry', 'retryBatch', 'redownload', 'redo', 'cancel', 'cancelBatch', 'pause', 'unpause', 'resume', 'setPrompt', 'uploadDrive'] }
                      }
                    }
                  }
                }
              }
            }
          },
          '/api/v1/long-tasks': {
            get: { operationId: 'getLongTasks', summary: '查询远程长任务' },
            post: { operationId: 'createLongTask', summary: '创建远程长任务目标' }
          },
          '/api/v1/long-tasks/action': { post: { operationId: 'manageLongTask', summary: '暂停、恢复、取消、删除远程长任务' } },
          '/api/v1/tts': { post: { operationId: 'synthesizeTts', summary: 'Gemini TTS 配音并生成私人云瞬态中继音频链接' } },
          '/api/v1/elevenlabs/tts': { post: { operationId: 'elevenlabsTts', summary: 'ElevenLabs 文字转音频（默认 V3）并生成云端瞬态音频链接与 SRT' } },
          '/api/v1/voice-lock/voices': { get: { operationId: 'listVoices', summary: '查询 ElevenLabs 语音可用状态、聚合额度与脱敏音色清单' } },
          '/api/v1/voice-lock/sts': { post: { operationId: 'elevenlabsSts', summary: 'ElevenLabs 音频转音频（默认 V2）并生成云端瞬态音频链接' } },
          '/api/v1/assets/sign-transfer': {
            post: {
              operationId: 'signAssetTransfers',
              summary: '批量签发 1~50 个跨账户高速文件直传 uploadUrl 与边缘直读 downloadUrl（支持 R2 + 800MB DO SQLite 自动兜底、sha256 与 consoleTaskId 0ms 秒享）',
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['files'],
                      properties: {
                        files: {
                          type: 'array',
                          minItems: 1,
                          maxItems: 50,
                          items: {
                            type: 'object',
                            required: ['name'],
                            properties: {
                              name: { type: 'string' },
                              mimeType: { type: 'string' },
                              sha256: { type: 'string' },
                              consoleTaskId: { type: 'string' }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          '/api/v1/assets/upload': {
            put: {
              operationId: 'uploadTransferAsset',
              summary: '使用 HMAC 签名直传地址写入跨账户高速中转文件（自动走 R2 或 DO SQLite 分块流式兜底并登记 sha256，72小时自动清理）'
            }
          },
          '/api/v1/assets/media/{key}': {
            get: { operationId: 'downloadTransferAsset', summary: '边缘直读跨账户高速文件（支持 HTTP Range 与 86400s 不可变缓存）' },
            head: { operationId: 'headTransferAsset', summary: '获取跨账户高速文件元数据与字节大小' }
          },
          '/api/v1/team/talk': {
            post: {
              operationId: 'talkToAgent',
              summary: '组长 ↔ 组员 / 组员 ↔ 组员全双工实时双向对话（sync_chat 同步原路拿回答 / async_task 秒返 dispatchId）',
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['target', 'message'],
                      properties: {
                        target: { type: 'string' },
                        message: { type: 'string' },
                        fileUrls: { type: 'array', items: { type: 'string' } },
                        mode: { type: 'string', enum: ['sync_chat', 'async_task'], default: 'sync_chat' },
                        dispatchId: { type: 'string' }
                      }
                    }
                  }
                }
              }
            }
          },
          '/api/v1/team/dispatch': {
            post: {
              operationId: 'dispatchToGroup',
              summary: '0ms 全并发派发团队长任务（支持 targets[] / items[] 单次并发派多名组员，秒返 dispatchId 并云端 DO SQLite 持久化）',
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        targetGroup: { type: 'string' },
                        targetAccountId: { type: 'string' },
                        targets: { type: 'array', items: { type: 'string' } },
                        items: {
                          type: 'array',
                          items: {
                            type: 'object',
                            properties: {
                              targetAccountId: { type: 'string' },
                              targetGroup: { type: 'string' },
                              taskId: { type: 'string' },
                              title: { type: 'string' },
                              payload: { type: 'string' },
                              fileUrls: { type: 'array', items: { type: 'string' } }
                            }
                          }
                        },
                        taskId: { type: 'string' },
                        title: { type: 'string' },
                        payload: { type: 'string' },
                        fileUrls: { type: 'array', items: { type: 'string' } },
                        mode: { type: 'string', enum: ['async_task', 'sync_chat'], default: 'async_task' },
                        priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'], default: 'normal' },
                        requireReceipt: { type: 'boolean', default: true }
                      }
                    }
                  }
                }
              }
            },
            get: { operationId: 'getDispatchStatus', summary: '查询团队派单状态与回执（合并本机 bridge 与云端 DO SQLite 双源缓存）' }
          },
          '/api/v1/team/receipt': {
            post: { operationId: 'reportRevisionResult', summary: '提交结构化任务/修改回执（同步写入本机与云端 DO SQLite 并直推组长）' }
          }
        }
      });
    }

    // Zero-storage HMAC-signed streaming proxy for https://muse.ai/files/* (bypasses Muse sandbox 403 outbound block on muse.ai)
    if (path === '/api/v1/proxy/muse-file' && (request.method === 'GET' || request.method === 'HEAD')) {
      return handleMuseFileProxy(request, url, env);
    }

    // Cross-account high-speed asset transfer endpoints (R2 + 800MB DO SQLite fallback, 72h auto-cleanup under review/transfers/)
    if (path.startsWith('/api/v1/assets/')) {
      const allowSigned =
        (path.startsWith('/api/v1/assets/media/') && (request.method === 'GET' || request.method === 'HEAD')) ||
        (path === '/api/v1/assets/upload' && request.method === 'PUT');
      if (!allowSigned) {
        const fastBlocked = isIpBlockedFast(request);
        if (fastBlocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(fastBlocked) }, false);
        }
      }
      const auth = await resolveMuseAuth(request, env);
      if (!auth.ok && !allowSigned) {
        const g = await recordAuthFailure(request, env);
        if (g?.blocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
        }
        return jsonResp(
          { ok: false, error: 'Unauthorized: missing or invalid Bearer token' },
          401,
          { 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` }
        );
      }
      const targetRoom = auth.ok ? auth.roomName : (url.searchParams.get('room') || 'singleton');
      if (!isValidRoomName(targetRoom)) {
        return jsonResp({ ok: false, error: 'Invalid room parameter' }, 403);
      }
      const fwdHeaders = stripInternalFlowHeaders(new Headers(request.headers));
      fwdHeaders.set('X-Flow-Room', targetRoom);
      fwdHeaders.set('X-Flow-Review-Authed', auth.ok ? '1' : '0');
      applyScopeHeaders(fwdHeaders, auth);
      const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName(targetRoom));
      return stub.fetch(new Request(request, { headers: fwdHeaders }));
    }

    // Review hub endpoints share the exact same Worker & auth system (plus signed URL upload/playback for curl & <video>)
    if (path.startsWith('/api/v1/review/')) {
      if (!REVIEW_API_ENABLED) {
        return jsonResp({ ok: false, error: 'review_api_disabled', message: '当前版本已暂时关闭审片台接口' }, 403);
      }
      const allowSigned =
        (path.startsWith('/api/v1/review/media/') && (request.method === 'GET' || request.method === 'HEAD')) ||
        ((path === '/api/v1/review/upload' || path === '/api/v1/review/asset') && request.method === 'PUT');
      if (!allowSigned) {
        const fastBlocked = isIpBlockedFast(request);
        if (fastBlocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(fastBlocked) }, false);
        }
      }
      const auth = await resolveMuseAuth(request, env);
      if (!auth.ok && !allowSigned) {
        const g = await recordAuthFailure(request, env);
        if (g?.blocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
        }
        return jsonResp(
          { ok: false, error: 'Unauthorized: missing or invalid Bearer token' },
          401,
          { 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` }
        );
      }
      const targetRoom = auth.ok ? auth.roomName : (url.searchParams.get('room') || 'singleton');
      if (!isValidRoomName(targetRoom)) {
        return jsonResp({ ok: false, error: 'Invalid room parameter' }, 403);
      }
      const fwdHeaders = stripInternalFlowHeaders(new Headers(request.headers));
      fwdHeaders.set('X-Flow-Room', targetRoom);
      fwdHeaders.set('X-Flow-Review-Authed', auth.ok ? '1' : '0');
      applyScopeHeaders(fwdHeaders, auth);
      const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName(targetRoom));
      return stub.fetch(new Request(request, { headers: fwdHeaders }));
    }

    // MCP & REST endpoints (authenticated with derived client token, per-device fbk_* key, scoped bam_sc_* token, or OAuth token; 0 rate-limit on valid auth)
    const mcpContainerMatch = path.match(/^\/mcp\/c\/([A-Za-z0-9_-]{1,64})$/);
    if (path === '/mcp' || mcpContainerMatch || path.startsWith('/api/v1/')) {
      const fastBlocked = isIpBlockedFast(request);
      if (fastBlocked) {
        return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(fastBlocked) }, false);
      }
      let auth = await resolveMuseAuth(request, env);
      if (!auth.ok) {
        const g = await recordAuthFailure(request, env);
        if (g?.blocked) {
          return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
        }
        return jsonResp(
          { ok: false, error: 'Unauthorized: missing or invalid Bearer token' },
          401,
          { 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` }
        );
      }
      let forwardRequest = request;
      if (mcpContainerMatch) {
        const rawRef = mcpContainerMatch[1];
        const resolvedCid = /^firefox-container-\d+$/.test(rawRef)
          ? rawRef
          : (/^\d+$/.test(rawRef) ? `firefox-container-${rawRef}` : rawRef);
        if (!auth.isScoped && auth.isOwner) {
          auth = {
            ...auth,
            isScoped: true,
            isOwner: false,
            scope: {
              v: 2,
              jti: 'path',
              accountId: resolvedCid,
              exp: Date.now() + 86400000
            }
          };
        }
        const rwUrl = new URL(request.url);
        rwUrl.pathname = '/mcp';
        forwardRequest = new Request(rwUrl.toString(), request);
      }

      // Scoped token issuance & revocation (Scheme A security hardening)
      if (path === '/api/v1/auth/issue-scoped-token' && request.method === 'POST') {
        if (auth.isScoped || !auth.isOwner) {
          return jsonResp({ ok: false, error: 'Forbidden: admin token required to issue scoped tokens' }, 403, {}, false);
        }
        let body = {};
        try {
          body = await readBoundedJson(request, 65536);
        } catch (err) {
          return jsonResp({ ok: false, error: 'Invalid JSON payload' }, err?.status === 413 ? 413 : 400, {}, false);
        }
        const accountId = String(body.accountId || '').trim().slice(0, 120);
        const requestedV = Number(body.v || body.version || 0);
        const groupId = String(body.groupId || '').trim().slice(0, 120);
        const role = String(body.role || '').trim();
        const isV2 = requestedV === 2 || (!groupId && !role);
        if (!accountId) {
          return jsonResp({ ok: false, error: 'accountId is required' }, 400, {}, false);
        }
        if (!isV2 && (!groupId || !SCOPED_ROLES.has(role))) {
          return jsonResp({ ok: false, error: 'accountId, groupId, and valid role (leader|member|file_only) are required' }, 400, {}, false);
        }
        const label = String(body.label || accountId).trim().slice(0, 80) || accountId;
        const allowCrossGroup = !isV2 && role === 'leader' && body.allowCrossGroup === true;
        const rawTtl = Number(body.ttlSec);
        const ttlSec = Number.isFinite(rawTtl) && rawTtl > 0
          ? Math.max(1, Math.min(SCOPED_MAX_TTL_SEC, Math.floor(rawTtl)))
          : SCOPED_DEFAULT_TTL_SEC;
        const now = Date.now();
        const iat = now;
        const exp = now + ttlSec * 1000;
        const jti = crypto.randomUUID().replace(/-/g, '');
        const claims = isV2
          ? {
              v: 2,
              jti,
              ...(auth.roomName && auth.roomName !== 'singleton' ? { room: auth.roomName } : {}),
              accountId,
              iat,
              exp
            }
          : {
              v: 1,
              jti,
              room: auth.roomName || 'singleton',
              accountId,
              groupId,
              role,
              label,
              allowCrossGroup,
              iat,
              exp
            };
        const token = await signScopedToken(env, claims);
        await querySysAuthPolicy(env, {
          op: 'register_scoped',
          roomName: auth.roomName || 'singleton',
          jti,
          accountId,
          groupId: isV2 ? '' : groupId,
          role: isV2 ? '' : role,
          iat,
          exp
        });
        return jsonResp({
          ok: true,
          v: isV2 ? 2 : 1,
          token,
          jti,
          accountId,
          ...(isV2 ? {} : { groupId, role, label, allowCrossGroup }),
          ttlSec,
          expiresAt: exp
        }, 200, {}, false);
      }

      if (path === '/api/v1/auth/revoke-token' && request.method === 'POST') {
        const isAdmin = !auth.isScoped && auth.isOwner;
        const isLeader = auth.isScoped && auth.scope?.role === 'leader';
        if (!isAdmin && !isLeader) {
          return jsonResp({ ok: false, error: 'Forbidden: insufficient role to revoke tokens' }, 403, {}, false);
        }
        let body = {};
        try {
          body = await readBoundedJson(request, 65536);
        } catch (err) {
          return jsonResp({ ok: false, error: 'Invalid JSON payload' }, err?.status === 413 ? 413 : 400, {}, false);
        }
        const jti = String(body.jti || '').trim().slice(0, 128);
        const accountId = String(body.accountId || '').trim().slice(0, 120);
        const groupId = String(body.groupId || '').trim().slice(0, 120);
        if (!jti && !accountId) {
          return jsonResp({ ok: false, error: 'jti or accountId is required' }, 400, {}, false);
        }
        const revRes = await querySysAuthPolicy(env, {
          op: 'revoke_scoped',
          roomName: auth.roomName || 'singleton',
          jti,
          accountId,
          groupId,
          actorGroupId: isLeader ? String(auth.scope.groupId || '') : '',
          isAdmin
        });
        if (!revRes?.ok) {
          const isForbidden = /Forbidden/i.test(String(revRes?.error || ''));
          return jsonResp({ ok: false, error: revRes?.error || 'Failed to revoke token' }, isForbidden ? 403 : 400, {}, false);
        }
        return jsonResp({
          ok: true,
          revoked: true,
          jti: revRes.jti || jti,
          accountId: revRes.accountId || accountId,
          revokedAt: revRes.revokedAt || Date.now()
        }, 200, {}, false);
      }

      if (path.startsWith('/api/v1/auth/')) {
        return jsonResp({ ok: false, error: 'Forbidden' }, 403, {}, false);
      }

      if (path === '/api/v1/admin/feedback' || path.startsWith('/api/v1/admin/feedback/')) {
        if (!auth.isReleasePublisher) {
          const g = await recordAuthFailure(request, env);
          if (g?.blocked) {
            return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
          }
          return jsonResp(
            { ok: false, error: 'Forbidden: admin feedback access requires dedicated RELEASE_PUBLISH_TOKEN' },
            403,
            {},
            false
          );
        }
        if (!env.FLOW_HUB) return jsonResp({ ok: false, error: 'FLOW_HUB not bound' }, 500);
        const fbHeaders = stripInternalFlowHeaders(new Headers(forwardRequest.headers));
        fbHeaders.set('X-Flow-Room', '__feedback_inbox__');
        fbHeaders.set('X-Flow-Release-Publisher', '1');
        const fbStub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__feedback_inbox__'));
        return fbStub.fetch(new Request(forwardRequest, { headers: fbHeaders }));
      }

      if (path === '/api/v1/software-update' && (request.method === 'PUT' || request.method === 'POST')) {
        if (!auth.isReleasePublisher) {
          const g = await recordAuthFailure(request, env);
          if (g?.blocked) {
            return jsonResp({ ok: false, error: 'Too many failed authorization attempts' }, 429, { 'Retry-After': String(g.retryAfterSec || 900) }, false);
          }
          return jsonResp(
            { ok: false, error: 'Forbidden: software update publishing requires dedicated RELEASE_PUBLISH_TOKEN' },
            403,
            {},
            false
          );
        }
        const reqUrl = request.url;
        const reqMethod = request.method;
        const baseHeaders = stripInternalFlowHeaders(new Headers(request.headers));
        const makeRoomHeaders = (rm) => {
          const h = stripInternalFlowHeaders(new Headers(baseHeaders));
          h.set('X-Flow-Room', rm || 'singleton');
          h.set('X-Flow-Release-Publisher', '1');
          return h;
        };
        const bodyBuf = await request.arrayBuffer();
        const publicOnly = baseHeaders.get('x-update-public-only') === '1';
        const targetRoom = publicOnly ? '__public_release__' : auth.roomName;
        const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName(targetRoom));
        const primaryResp = await stub.fetch(new Request(reqUrl, {
          method: reqMethod,
          headers: makeRoomHeaders(targetRoom),
          body: bodyBuf
        }));
        if (!publicOnly && primaryResp.ok && baseHeaders.get('x-update-public') !== '0' && targetRoom !== '__public_release__') {
          try {
            const pubStub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName('__public_release__'));
            await pubStub.fetch(new Request(reqUrl, {
              method: reqMethod,
              headers: makeRoomHeaders('__public_release__'),
              body: bodyBuf
            }));
          } catch (_) {}
        }
        return primaryResp;
      }
      if (auth.isScoped && (path === '/api/v1/software-update' || path.startsWith('/api/v1/software-update/'))) {
        return jsonResp({ ok: false, error: 'Forbidden: scoped tokens cannot access software-update' }, 403, {}, false);
      }
      const fwdHeaders = stripInternalFlowHeaders(new Headers(forwardRequest.headers));
      fwdHeaders.set('X-Flow-Room', auth.roomName || 'singleton');
      applyScopeHeaders(fwdHeaders, auth);
      const stub = env.FLOW_HUB.get(env.FLOW_HUB.idFromName(auth.roomName));
      return stub.fetch(new Request(forwardRequest, { headers: fwdHeaders }));
    }

    return jsonResp({ ok: false, error: 'Not found' }, 404);
  },

  async scheduled(_event, env, ctx) {
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(purgeExpiredReviewMedia(env, null));
    } else {
      await purgeExpiredReviewMedia(env, null);
    }
  }
};
