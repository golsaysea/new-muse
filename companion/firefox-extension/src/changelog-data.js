/* 火狐多账户管理 · 结构化更新日志数据源（支持浏览器全局 window.BAMChangelogData 与 Node 测试） */
(function (root) {
  'use strict';

  const CATEGORIES = [
    { id: 'perf', icon: '🚀', label: '性能与内核' },
    { id: 'sec', icon: '🛡️', label: '安全与防风控' },
    { id: 'feat', icon: '✨', label: '新功能与交互' },
    { id: 'fix', icon: '🔧', label: '问题修复' }
  ];

  const RELEASES = [
    {
      version: '1.14.0',
      date: '2026-12-28',
      badge: '最新',
      highlight: '⚠️ 重要提示：本版本全面收紧了 MCP 权限边界（仅保留必要提交与可用额度/可用状态、零账号/路径泄露、暂时关闭审片台接口、保留 Muse 组长协同）。升级扩展后，请务必前往「设置 → 远程 AI 连接（私人云网关）」点击一次「重新部署网关（保留密钥）」，使云端 Worker 同步生效！｜全栈瘦身至 ~2.14 MiB · Rust-WASM 密码库 · 政策拦截解耦 · 40px 虚拟滚动',
      items: [
        { cat: 'sec', text: '⚠️ 重要提示：本版本全面收紧了 MCP 权限边界（仅保留必要提交与可用额度/可用状态、零账号/路径泄露、暂时关闭审片台接口、保留 Muse 组长协同）。升级扩展后，请务必前往「设置 → 远程 AI 连接（私人云网关）」点击一次「重新部署网关（保留密钥）」，使云端 Worker 同步生效！' },
        { cat: 'sec', text: '全面加固安全边界与本地 IPC 防护：收紧 manifest.json CSP（object-src \'none\'、零 web_accessible_resources），强制本机回环 IPC 校验扩展 Origin 与 X-BAM-Local 请求头，密码库锁定时立即清零内存密钥，全链路执行 11 类密钥/Token 脱敏与防爆破锁定。' },
        { cat: 'sec', text: '新增 BAMPolicyGuard 内容政策审核拦截全 11 平台解耦：精准识别未成年人/肖像/版权/音频/敏感词 5 类政策拦截，强制 0 账号冷却、0 熔断计数、0 盲目换健康号重撞违规词，支持一键「去图重投」与「改词重投」。' },
        { cat: 'sec', text: '新增 3-Phase WAL 三阶段事务与 crash_uncertain 断点自愈机制，防止异常断电或闪退导致任务状态丢失与重复扣点。' },
        { cat: 'sec', text: '全面加固账号添加与 Cookie 导入链路：修复回收站死容器吞号与同名异邮覆盖、ChatGPT 自动登录跑偏、纯 CK 域名与 __Host- 前缀校验、侧边栏平台分组自动关联、ElevenLabs Key 加密存储与零宽字符清洗。' },
        { cat: 'perf', text: '安装包体深度瘦身约 82% 至 ~2.14 MiB（2.24 MB，云端 v1.13.2 为 12.27 MB）：移除未使用的 32.23 MB ffmpeg-core.wasm 与冗余依赖，冷启动与热升级下载显著提速。' },
        { cat: 'perf', text: '密码库 KDBX 解锁升级 < 60 KB 纯 Rust-WASM（bam-crypto.wasm，40 KB）Argon2id/ChaCha20 内核：高效完成原生级密钥派生（< 800ms 门禁达标），派生与锁库后立即清零内存密码字节。' },
        { cat: 'perf', text: '内存与待机深度瘦身：全面清理冗余轮询定时器实现待机零定时器休眠，新增 4 层空闲标签页自动休眠（Tab Discarder）与已完成任务媒体瘦身，大幅降低长期挂机内存占用。' },
        { cat: 'perf', text: '统一并发调度器升级 1..5 真实多槽位并发与 claimedGenMediaIds 并发归属锁，杜绝高并发下同账号视频串片。' },
        { cat: 'perf', text: '全账号池取消「上一页/下一页」翻页条，全面升级 40px 固定行高无缝虚拟滚动：3,000+ 账号一滑到底零白屏，DOM 节点常驻 ≤60 行。' },
        { cat: 'feat', text: 'Muse 引擎无损拆分为 4 个独立子模块（对话/视频/生图/页内注入），并强化真实会话 Cookie（hatch_sess）与 /api/session 二次核验，大幅降低复杂并发下的误判掉登录风险。' },
        { cat: 'feat', text: '新增可视化更新日志看板：点击顶部版本号即可浏览全版本演进、按分类筛选、关键词搜索并实时预览云端待升级新版本。' },
        { cat: 'feat', text: '增强多维结构化日志中心 + 「火狐云」一键脱敏提交错误日志：支持按平台与错误类别筛选、2s 实时刷新、11 类密钥/邮箱/本机路径自动脱敏并即时返回 #FB-XXXXXX 反馈单号。' },
        { cat: 'feat', text: '设置页隐藏「总调度 · 登录与检测限流」冗余配置卡片，底层默认限流与同容器互斥锁 100% 保留生效。' },
        { cat: 'fix', text: '修复 v1.13.2 Muse 下载在成片地址包裹于 <code>/<pre> 反引号代码块时漏抓链接导致卡死的问题，支持稳定提取直链与 Blob/Files 抢救交付。' },
        { cat: 'fix', text: '修复 v1.13.2 macOS 苹果端 App Nap 后台休眠断连与 Flow 受信任点击（trusted-click）偶发失效问题，补齐热更新防降级元数据与安装脚本符号链接防护。' }
      ]
    },
    {
      version: '1.13.2',
      date: '2026-12-28',
      highlight: '根治千级账号 + KeePass 密码库待机 98% CPU / 11.3GB GC 风暴与卡死，2,048 号 + 2,000 密码库真机实测通过',
      items: [
        { cat: 'perf', text: '11 平台账号 Provider 接入 250ms 邮箱缓存与空租约 O(1) 快退，大幅降低千级账号池待机与调度开销。' },
        { cat: 'perf', text: 'Muses / Dreamina / Colab 空载零轮询与 rawCombinedTasks 轻量直出，配合侧边栏单飞合并刷新消除高频重排与卡死。' },
        { cat: 'perf', text: 'KeePass KDBX4 解锁复用 _kdfCache 免二次 Argon2 重复派生，并保护默认分组不被误移。' }
      ]
    },
    {
      version: '1.12.0',
      date: '2026-12-27',
      highlight: '零信任三层动态身份令牌 · 审片台 0 字节秒挂与跨账号高速直传',
      items: [
        { cat: 'sec', text: '上线三层零信任动态身份鉴权（v2 accountId 令牌 + 动态工作组角色校验 + 实时吊销列表），杜绝越权伪造组长身份。' },
        { cat: 'feat', text: '新增审片台 0 字节秒挂与 bam_transfer_files 跨账号高速直传（支持 SHA-256 秒传去重、自定义 TTL 与阅后即焚）。' },
        { cat: 'perf', text: '上线跨账号实时双向对话与 0ms 全员并发派单总线，取消轮询延迟并支持离线回执自动合并。' }
      ]
    },
    {
      version: '1.10.8',
      date: '2026-12-27',
      highlight: '账号池零子菜单统一 UI 重构 · Google 自动静默识别 · 密码库名称与分组双向同步',
      items: [
        { cat: 'feat', text: '全 11 张账号池表格统一为 40px 单行零子菜单、零横向滚动规范，新增子视图专属恢复按钮与「全部容器」纯图标防越界展示。' },
        { cat: 'perf', text: '强化 Google 账号 4 路全自动静默识别（支持 dFPI 分区 Cookie），并实现 KeePass 密码库与账号池/侧边栏名称及分组 100% 双向实时同步。' }
      ]
    },
    {
      version: '1.10.7',
      date: '2026-12-27',
      highlight: '账号池三轴解耦（多平台邮箱共用 + 全部容器总览）· 统一总调度中心 BAMGlobalScheduler',
      items: [
        { cat: 'feat', text: '上线 BAMGlobalScheduler 统一总调度中心，以原子租约实现严格单容器 + 同邮箱互斥、跨平台公平调度与僵尸锁自动回收。' },
        { cat: 'feat', text: '账号池文件夹与平台彻底解耦，新增「全部容器」总览页并支持 KeePass 一邮箱多站映射与备份兼容。' }
      ]
    },
    {
      version: '1.10.6',
      date: '2026-12-27',
      highlight: '新增 HeyGen 免费号口播池 · Muse 视频/生图合二为一 · 彻底禁用大陆 DoH',
      items: [
        { cat: 'feat', text: '新增 HeyGen 数字人口播平台（月度 3 条免费额度池 + ≤60s 音频直投 + 14 天后台保活）与 Muse 生图合并单入口。' },
        { cat: 'sec', text: '彻底移除大陆 DoH 回退地址并新增后台拦截，全平台统一接入共享全局并发上限与错峰启动闸门。' }
      ]
    },
    {
      version: '1.10.4',
      date: '2026-12-26',
      highlight: 'ChatGPT 生图全程保活防误判 · SSE 流式增量修复',
      items: [
        { cat: 'fix', text: '保持 ChatGPT 生图全程 docShellIsActive=true 并延长大图渐进下载宽限，解决已成功出图却误报响应流提前结束的问题。' },
        { cat: 'fix', text: '修复 SSE 助手文本首字覆盖流式增量 Bug，精准捕获免费额度耗尽提示与冷却时间。' }
      ]
    },
    {
      version: '1.10.0',
      date: '2026-12-25',
      highlight: 'ChatGPT 限流精准冷却 · Muses 后台自动激活 · 预览防串片 · ElevenLabs V4 接入',
      items: [
        { cat: 'feat', text: 'ElevenLabs 接入免费可用的 eleven_v4 / eleven_v4_turbo 多模型与 SRT 情绪标签自动剥离，Google 免费文本优化池同步升级。' },
        { cat: 'fix', text: '强化预览/位置下载校验彻底杜绝串片，Muses 后台容器免手动打开自动提交并支持 ChatGPT 精准绝对时刻冷却。' }
      ]
    },
    {
      version: '1.8.4',
      date: '2026-12-14',
      highlight: 'Muse 组长/组员四合一精准寻址 · 动态身份同步 · 远程名册脱敏寻址',
      items: [
        { cat: 'feat', text: 'Muse 团队新增四合一目标寻址与动态系统身份同步印章，锁定具名直达派单并剔除组长自派风险。' },
        { cat: 'sec', text: '远程 MCP 团队名册返回清晰逻辑代号并继续兜底隐藏底层容器 ID，兼容旧版 /u/ 路径携带 Bearer 请求头鉴权。' }
      ]
    },
    {
      version: '1.8.2',
      date: '2026-12-13',
      highlight: 'Flow 表格总选框恢复 · 苹果版热更防回退 · RunningHub 多线程防断流下载',
      items: [
        { cat: 'fix', text: '恢复 Flow 新建任务表格模式顶部整体「版式 / 分辨率」总选框，修复 macOS 重启误退旧热更包问题。' },
        { cat: 'perf', text: 'RunningHub 下载升级为流式 + 4 线程 Range 分片并发与 35s 停滞自愈重连。' }
      ]
    },
    {
      version: '1.8.0',
      date: '2026-12-13',
      highlight: 'Colab G4 + L4 双卡引擎 · ChatGPT 生图全流程 · 全局并发池严格对齐',
      items: [
        { cat: 'feat', text: 'Colab H3 上线 G4 + L4（Tela DMAD）双卡智能自动降级调度与 ChatGPT 全流程生图防风控通道。' },
        { cat: 'perf', text: 'Nano Banana 升级 Nano Banana 3，全平台严格对齐全局并发上限并完成 Dola/旧模型下架收口。' }
      ]
    }
  ];

  root.BAMChangelogData = {
    CATEGORIES,
    RELEASES,
    latestVersion: RELEASES[0]?.version || '1.14.0'
  };
})(typeof globalThis === 'object' ? globalThis : this);
