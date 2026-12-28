/* 独立平台 Schema 与 AI 文档模块（与任务执行引擎彻底解耦）。 */
(() => {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.BAMAiModules = root.BAMAiModules || {};

  function createSchemaDocs(ctx) {
    const { api, museBridge } = ctx;

    const COMMON_STATUS_MODEL = {
      states: ['queued', 'running', 'downloading', 'done', 'failed', 'paused'],
      driveStates: ['none', 'pending', 'uploading', 'uploaded', 'failed'],
      errorCategories: {
        gemini_quota_exhausted: {
          description: 'Gemini 提示词优化或 TTS 429 配额耗尽',
          pointsCharged: false,
          retryableByAi: true
        },
        policy_violation: {
          description: '平台安全审核/敏感词拦截/内容违规（严禁自动重试）',
          pointsCharged: false,
          retryableByAi: false
        },
        account_auth: {
          description: '账号未登录、登录态失效或需要验证码',
          pointsCharged: false,
          retryableByAi: true
        },
        quota_exhausted: {
          description: '平台可用点数或积分耗尽',
          pointsCharged: false,
          retryableByAi: true
        },
        runtime_disconnected: {
          description: 'GPU 运行时或 ComfyUI 会话断开',
          pointsCharged: '可能已扣点',
          retryableByAi: true
        },
        transient_network: {
          description: '网络超时、连接重置或 502/503/504',
          pointsCharged: '可能已扣点',
          retryableByAi: true
        },
        unknown: {
          description: '未分类未知异常',
          pointsCharged: '视具体状态而定',
          retryableByAi: '视是否扣点而定'
        }
      }
    };

    function buildPlatformSchemas(isRemote = false) {
      const defaultDelivery = isRemote ? (museBridge?.getDefaultDeliveryMode?.() || 'cloud') : 'local';
      const commonStatusModel = COMMON_STATUS_MODEL;
      const rhFreeOn = root.BAM_FEATURES?.runninghubFree !== false;

      const schemas = Object.assign(Object.create(null), {
        flow: {
          id: 'flow',
          name: 'Google Flow（视频生成 · 仅视频）',
          mediaType: 'video',
          ready: true,
          description: 'Google Flow 视频生成模块（仅生成视频，不生图；生图请调用 platform: "nanobanana"）。支持 0 图纯文生、1 图首帧、2 图首尾帧、1~4 图参考。当前免费号可用模型：Omni 1.2 Flash（3~15s，720p 约 3点/s，0~4图）、Veo 3.1 - Lite（4/6/8s 约 5~10点，0~3图）。',
          aiNotes: [
            '【接口区分】platform="flow" 仅用于 Flow 视频生成（Omni / Veo），支持 0~4 张参考图（0 图纯文生视频，1~2 图支持首尾帧，1~4 图支持素材参考）；如需 Flow 生图请调用 platform="nanobanana"（两者共用 Google 账号池，但提交接口与参数完全独立）。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          models: ['Omni 1.2 Flash', 'Veo 3.1 - Lite'],
          modelSpecs: {
            'Omni 1.2 Flash': { durations: '3~15秒', cost720p: '3点/秒（8秒=24点）', cost360p: '1点/秒（8秒=8点）', resolutions: ['720p', '360p'], maxImages: 4 },
            'Veo 3.1 - Lite': { durations: '4秒 / 6秒 / 8秒', cost720p: '约 5~10点', resolutions: ['720p'], maxImages: 3 }
          },
          modules: ['Omni 1.2 Flash', 'Veo 3.1 - Lite'],
          defaultModel: 'Omni 1.2 Flash',
          durations: ['3秒', '4秒', '5秒', '6秒', '7秒', '8秒', '9秒', '10秒', '11秒', '12秒', '13秒', '14秒', '15秒'],
          defaultDuration: '8秒',
          resolutions: ['720p', '360p'],
          defaultResolution: '720p',
          aspectRatios: ['9:16', '16:9'],
          defaultAspect: '9:16',
          footages: ['帧', '素材'],
          footage: ['帧', '素材'],
          copiesLimit: { min: 1, max: 4, default: 1 },
          maxImagesPerSegment: 4,
          parameterLimits: {
            imageLimits: { min: 0, max: 4, veoMax: 3 },
            durations: ['3秒', '4秒', '5秒', '6秒', '7秒', '8秒', '9秒', '10秒', '11秒', '12秒', '13秒', '14秒', '15秒'],
            defaultDuration: '8秒',
            resolutions: ['720p', '360p'],
            defaultResolution: '720p',
            aspectRatios: ['9:16', '16:9'],
            copies: { min: 1, max: 4, default: 1 }
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'flow' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean', description: '是否自动上传 Google 网盘' },
              driveFolder: { type: 'string', description: 'Google 网盘目标文件夹（可选）' },
              model: { type: 'string', enum: ['Omni 1.2 Flash', 'Veo 3.1 - Lite'], default: 'Omni 1.2 Flash' },
              aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16' },
              resolution: { type: 'string', enum: ['720p', '360p'], default: '720p', description: '分辨率（Omni 1.2 Flash 支持 720p 或 360p，Veo 3.1 - Lite 固定 720p）' },
              duration: { type: 'string', default: '8秒' },
              footage: { type: 'string', enum: ['帧', '素材'], default: '帧' },
              products: {
                type: 'array',
                description: '多成品分镜批次，每个元素代表一个成品视频',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', description: '成品名称' },
                    segments: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['prompt'],
                        properties: {
                          name: { type: 'string' },
                          prompt: { type: 'string', description: '分镜生成词' },
                          images: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4, description: '1-4张参考图（URL或本地路径）' },
                          image: { type: 'string', description: '单张参考图' },
                          duration: { type: 'string', default: '8秒' },
                          aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16' },
                          resolution: { type: 'string', enum: ['720p', '360p'], default: '720p' },
                          footage: { type: 'string', enum: ['帧', '素材'], default: '帧' },
                          copies: { type: 'integer', minimum: 1, maximum: 4, default: 1 }
                        }
                      }
                    }
                  }
                }
              },
              segments: {
                type: 'array',
                description: '单成品模式时的分镜列表'
              }
            }
          },
          statusModel: commonStatusModel
        },
        nanobanana: {
          id: 'nanobanana',
          name: 'Nano Banana（Flow 生图 · 仅图片）',
          mediaType: 'image',
          ready: true,
          sharedAccountPool: 'flow',
          independentPolling: true,
          description: 'Google Flow 生图模块 / Nano Banana（仅生成图片，不生视频；生成视频请调用 platform: "flow"）。支持文生图（0图）与图生图（1~4张参考图）；提供 720（0 点原图直下）与 2k 两档分辨率，以及 16:9 / 4:3 / 1:1 / 3:4 / 9:16 五种比例。',
          aiNotes: [
            '【接口区分】platform="nanobanana" 仅用于 Flow 生图（Nano Banana），不使用 footage/duration；如需 Flow 视频请调用 platform="flow"。',
            'Nano Banana 与 Google Flow 共用同一账号池（登录态、Cookie 与容器完全互通），但任务队列、游标与轮询调度完全独立。',
            'resolution="720" 消耗 0 点数（可直接调度 0 点数的健康账号），有排队视频任务时自动优先挑低/零点账号，不抢视频高点账号。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          models: ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite'],
          modules: ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite'],
          defaultModel: 'Nano Banana 3',
          resolutions: ['720', '2k'],
          defaultResolution: '720',
          aspectRatios: ['16:9', '4:3', '1:1', '3:4', '9:16'],
          defaultAspect: '16:9',
          copiesLimit: { min: 1, max: 4, default: 1 },
          maxImagesPerSegment: 4,
          parameterLimits: {
            imageLimits: { min: 0, max: 4 },
            resolutions: ['720', '2k'],
            defaultResolution: '720',
            aspectRatios: ['16:9', '4:3', '1:1', '3:4', '9:16'],
            defaultAspect: '16:9',
            copies: { min: 1, max: 4, default: 1 }
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'nanobanana' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean', description: '是否自动上传 Google 网盘' },
              driveFolder: { type: 'string', description: 'Google 网盘目标文件夹（可选）' },
              model: { type: 'string', enum: ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite', 'Nano Banana Pro'], default: 'Nano Banana 3' },
              resolution: { type: 'string', enum: ['720', '2k'], default: '720', description: '出图分辨率（720=0点原图直下；2k=2K超分下载）' },
              aspect: { type: 'string', enum: ['16:9', '4:3', '1:1', '3:4', '9:16'], default: '16:9', description: 'Nano Banana 默认比例' },
              prompt: { type: 'string', description: '单条生图提示词' },
              images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 4, description: '0-4张参考图（0张为文生图）' },
              segments: {
                type: 'array',
                description: '批量生图任务列表',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string', description: '生图提示词' },
                    images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 4 },
                    image: { type: 'string' },
                    model: { type: 'string', enum: ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite', 'Nano Banana Pro'] },
                    resolution: { type: 'string', enum: ['720', '2k'], default: '720' },
                    aspect: { type: 'string', enum: ['16:9', '4:3', '1:1', '3:4', '9:16'], default: '16:9' },
                    copies: { type: 'integer', minimum: 1, maximum: 4, default: 1 }
                  }
                }
              }
            }
          },
          statusModel: commonStatusModel
        },
        gpt: {
          id: 'gpt',
          name: 'ChatGPT',
          mediaType: 'image',
          ready: true,
          sharedAccountPool: 'flow',
          independentPolling: true,
          description: 'ChatGPT 模块（支持文生图与 1~10 张参考图垫图，复用火狐容器与 Google 账密，固定单次 1 张且每条任务独立开新对话防串味，独立维护每日默认 10 张额度、冷却与非图自动追发回执）。',
          aiNotes: [
            '支持 0 张参考图（文生图）与 1~10 张参考图（参考生图），比例支持 自动 / 1:1 / 2:3 / 3:2 / 9:16 / 16:9，单条任务固定生成 1 张且每次自动开启新对话。',
            '若 ChatGPT 返回纯文字/反问而非图片，调度器会自动在原对话追发 1 次强制生成指令，仍无图则换号重试 1 次，最终失败时在任务结果中返回 errorCode="non_image_reply" 与 assistantText 原文回执。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          modules: ['文生图', '参考生图'],
          dailyQuotaDefault: 10,
          aspectRatios: ['自动', '1:1', '2:3', '3:2', '9:16', '16:9'],
          defaultAspect: '自动',
          copiesLimit: { min: 1, max: 1, default: 1 },
          maxImagesPerSegment: 10,
          parameterLimits: {
            imageLimits: { min: 0, max: 10 },
            aspectRatios: ['自动', '1:1', '2:3', '3:2', '9:16', '16:9'],
            defaultAspect: '自动',
            copies: { min: 1, max: 1, default: 1 }
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'gpt' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean' },
              driveFolder: { type: 'string' },
              aspect: { type: 'string', enum: ['自动', '1:1', '2:3', '3:2', '9:16', '16:9'], default: '自动' },
              copies: { type: 'integer', minimum: 1, maximum: 4, default: 1 },
              prompt: { type: 'string', description: '单条生图提示词' },
              images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 10, description: '0-10张参考图（URL / 本地路径 / Base64）' },
              segments: {
                type: 'array',
                description: '批量生图任务列表',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string', description: '生图提示词' },
                    images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 10 },
                    image: { type: 'string' },
                    aspect: { type: 'string', enum: ['自动', '1:1', '2:3', '3:2', '9:16', '16:9'], default: '自动' },
                    copies: { type: 'integer', minimum: 1, maximum: 4, default: 1 }
                  }
                }
              }
            }
          },
          statusModel: commonStatusModel
        },
        colab: {
          id: 'colab',
          name: 'Colab H3',
          ready: true,
          description: 'Colab H3 物理级冲击力视频生成（动作戏、突发剧情、灾难神迹开场首选 multi；多段长口播锁音色选 mv）。支持 G4 + L4 Tela DMAD 双显卡调度（默认 g4_auto_l4：G4 10点/h 原版工作流优先，遇 G4 缺卡自动降级 L4 ~2点/h Tela C++ DMAD:0.8:fold 极速双采）。【重要说明】远程与本机控制提交 H3 任务时，H3 生成词优化（opt: true）默认已自动打开，AI 无需向用户确认是否开启优化，仅当用户明确要求原样锁定提示词不优化时才传 opt: false。',
          aiNotes: [
            'H3 专属默认开启：Colab H3（multi 与 mv）的生成词优化默认已打开（opt: true，不传 opt 参数即自动启用），AI 直接提交分镜即可，无需询问用户是否开启优化。',
            '仅当用户明确指示“不要优化提示词/原样提交”或遇 gemini_quota_exhausted 由 AI 自行扩写完整六段式词时，才显式传 opt: false。',
            'Colab 双显卡调度（G4 + L4 Tela DMAD）：默认 g4_auto_l4（G4 10点/h 优先，G4 缺卡或配额受限时自动降级 L4 ~2点/h Tela C++ DMAD:0.8:fold），显卡调度模式由本机软件界面管理。',
            'Colab 手动开关机保活模式：Colab 需先由用户在本机「账号池 · Colab」手动点击「开机」，提交任务不会自动启动未开机账号；AI 可调用 bam_get_status 查看 colab.available 是否已有已开机可用节点；多账号已开机时单号报错仍会自动切给其他健康账号接管。',
            'Colab 与 RunningHub 的 H3 工作流已在 ComfyUI 渲染层内置方案 B 色彩矫正节点，云端直链与本地落盘成片均自动校色，无需本机二次转码校色。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          modules: ['multi', 'mv'],
          models: ['multi', 'mv'],
          defaultModule: 'multi',
          gpuModes: ['g4_auto_l4', 'g4_only', 'l4_only'],
          defaultGpuMode: 'g4_auto_l4',
          gpuTiers: ['G4', 'L4'],
          parameterLimits: {
            durationLimits: { min: 1, max: 30, default: 5 },
            resolutionLimits: { min: 0.6, max: 2.0, default: 1.0 },
            aspectRatios: ['9:16', '16:9', '1:1', '2:3', '3:2', '3:4', '4:3', '21:9'],
            defaultAspect: '9:16',
            gpuModes: ['g4_auto_l4', 'g4_only', 'l4_only'],
            gpuTiers: ['G4', 'L4'],
            optDefault: true,
            multi: { imageLimits: { min: 1, max: 9 }, durationLimits: { min: 1, max: 30, default: 5 }, res: { min: 0.6, max: 2.0, default: 1.0 }, opt: true },
            mv: { imageLimitsPerSegment: { min: 1, max: 6 }, res: { min: 0.6, max: 2.0, default: 1.0 }, opt: true, audioInputs: ['audio', 'tts'] }
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'colab' },
              module: { type: 'string', enum: ['multi', 'mv'], default: 'multi' },
              batchName: { type: 'string', description: '批次名称' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean' },
              driveFolder: { type: 'string' },
              prompt: { type: 'string', description: '生成词' },
              images: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 9, description: '1-9张参考图' },
              image: { type: 'string', description: '单张参考图' },
              duration: { type: 'number', minimum: 1, maximum: 30, default: 5 },
              res: { type: 'number', minimum: 0.6, maximum: 2.0, default: 1.0 },
              aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '2:3', '3:2', '3:4', '4:3', '21:9'], default: '9:16' },
              opt: { type: 'boolean', default: true, description: 'H3 专属生成词优化开关（远程/本地控制默认 true 已自动打开，AI 无需询问用户是否开启；仅当用户明确要求原样不优化时传 false）' },
              audio: { type: 'string', description: '音频 URL 或路径（仅 mv 模块）' },
              tts: { type: 'object', description: 'TTS 合成参数 { text, language, voice, style }（仅 mv 模块）' },
              items: { type: 'array', description: '批量多参考分镜任务列表' },
              segments: { type: 'array', description: '分镜列表（mv 模式或 multi 批量）' }
            }
          },
          statusModel: commonStatusModel
        },
        dola: {
          id: 'dola',
          name: 'Dola',
          ready: true,
          description: 'Dola (Dreamina Seedance) 视频生成平台，支持文生视频与多参考图生视频',
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          dailyCreditsPerAccount: 4,
          models: ['Seedance 2.0 Fast', 'Seedance 2.0', 'Seedance 2.5'],
          modules: ['Seedance 2.0 Fast', 'Seedance 2.0', 'Seedance 2.5'],
          defaultModel: 'Seedance 2.0 Fast',
          aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', 'auto'],
          defaultAspect: '9:16',
          parameterLimits: {
            maxReferenceImages: 10,
            aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', 'auto'],
            models: {
              'Seedance 2.0 Fast': { minDuration: 4, maxDuration: 10, defaultDuration: '5秒' },
              'Seedance 2.0': { minDuration: 4, maxDuration: 10, defaultDuration: '5秒' },
              'Seedance 2.5': { minDuration: 4, maxDuration: 30, defaultDuration: '5秒' }
            }
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'dola' },
              batchName: { type: 'string' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              model: { type: 'string', enum: ['Seedance 2.0 Fast', 'Seedance 2.0', 'Seedance 2.5'], default: 'Seedance 2.0 Fast' },
              aspect: { type: 'string', default: '9:16' },
              duration: { type: 'string', default: '5秒' },
              segments: {
                type: 'array',
                minItems: 1,
                items: {
                  type: 'object',
                  required: ['prompt'],
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string' },
                    images: { type: 'array', items: { type: 'string' }, maxItems: 10, description: '0-10张参考图' },
                    image: { type: 'string' },
                    duration: { type: 'string' },
                    aspect: { type: 'string' },
                    model: { type: 'string' }
                  }
                }
              }
            }
          },
          statusModel: commonStatusModel
        },
        runninghub: {
          id: 'runninghub',
          name: 'RunningHub',
          ready: true,
          description: rhFreeOn
            ? 'RunningHub 平台（双子页模式：默认免费通道 qc_h3：Minimax H3-RH Enhanced，每号每日免费 1 条、固定 1080p、0-9 张参考图/可选音频与防扣费自动换号；积分通道：multi=H3多参考 10s/1.5MP、mv=H3数字人 2MP、inf=Inf数字人，均支持 Plus 高显存）。'
            : 'RunningHub 积分通道平台（multi=H3多参考 10s/1.5MP、mv=H3数字人 2MP、inf=Inf数字人，均支持 Plus 高显存）。',
          aiNotes: rhFreeOn ? [
            '默认免费通道（module: "qc_h3"，别名 "h3" / "native_h3" / "ai_generator"）：固定 1080p 分辨率，每号每日免费 1 条，提交前自动预检防扣费并按号轮换。',
            '积分通道（module: "multi" / "mv" / "inf"）：消耗 RunningHub 积分，multi/mv 默认开启生成词优化（opt: true），支持 plus: true 高显存节点（未经用户明确要求不要开启）。'
          ] : [
            '当前开放 RunningHub 积分通道（module: "multi" / "mv" / "inf"，默认 "multi"）。',
            'multi / mv 默认开启生成词优化（opt: true），支持 plus: true 高显存节点（未经用户明确要求不要开启）。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          modules: rhFreeOn ? Array.of('qc_h3', 'multi', 'mv', 'inf') : Array.of('multi', 'mv', 'inf'),
          models: rhFreeOn ? Array.of('qc_h3', 'multi', 'mv', 'inf') : Array.of('multi', 'mv', 'inf'),
          defaultModule: rhFreeOn ? 'qc_h3' : 'multi',
          parameterLimits: {
            durationLimits: rhFreeOn ? { min: 5, max: 15, default: 10 } : { min: 1, max: 30, default: 10 },
            ...(rhFreeOn ? { fixedResolution: '1080p' } : {}),
            resolutionLimits: { min: 0.6, max: 2.0, default: 1.5 },
            aspectRatios: rhFreeOn ? ['9:16', '16:9', '1:1', '4:3', '3:4', '2:3', '3:2', '21:9', 'adaptive'] : ['9:16', '16:9', '1:1', '4:3', '3:4', '2:3', '3:2', '21:9'],
            defaultAspect: '9:16',
            optDefault: true,
            modules: {
              ...(rhFreeOn ? {
                qc_h3: {
                  name: 'RunningHub H3原生视频（Minimax H3-RH Enhanced）',
                  aliases: ['h3', 'native_h3', 'ai_generator'],
                  modelGroup: 'grp_5947bf0b6892',
                  imageLimits: { min: 0, max: 9 },
                  audioOptional: true,
                  durationLimits: { min: 5, max: 15, default: 10 },
                  fixedResolution: '1080p',
                  aspectRatios: ['9:16', '16:9', '1:1', '3:4', '4:3', '2:3', '3:2', '21:9', 'adaptive'],
                  dailyFreeLimitPerAccount: 1,
                  zeroChargeGuardrail: true
                }
              } : {}),
              multi: {
                name: 'RunningHub H3多参考',
                imageLimits: { min: 1, max: 9 },
                durationLimits: { min: 1, max: 30, default: 10 },
                resolutionLimits: { min: 0.6, max: 2.0, default: 1.5 },
                aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4'],
                optDefault: true,
                supportsPlus: true
              },
              mv: {
                name: 'RunningHub H3数字人',
                aliases: ['digital_human', 'h3_mv'],
                audioInputs: ['audio', 'tts'],
                ttsEngines: ['gemini-3.8-flash-tts'],
                ttsLanguages: ['vi', 'pt', 'en', 'fr', 'ar', 'sw', 'zh'],
                imageLimitsPerSegment: { min: 1, max: 6 },
                resolutionLimits: { min: 0.6, max: 2.0, default: 1.5 },
                aspectRatios: ['9:16', '16:9'],
                optDefault: true,
                supportsPlus: true
              },
              inf: {
                name: 'RunningHub Inf数字人',
                aliases: ['inf_mv', 'inf_digital_human'],
                audioInputs: ['audio', 'tts'],
                imageLimits: { min: 1, max: 1 },
                maxPromptLength: 5000,
                supportsPlus: true
              }
            }
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'runninghub' },
              module: {
                type: 'string',
                enum: rhFreeOn ? Array.of('qc_h3', 'multi', 'mv', 'inf') : Array.of('multi', 'mv', 'inf'),
                default: rhFreeOn ? 'qc_h3' : 'multi',
                description: rhFreeOn
                  ? '默认 qc_h3=H3原生视频（免费每号每日1条、固定1080p）；积分通道可选 multi=H3多参考 / mv=H3数字人 / inf=Inf数字人'
                  : '积分通道可选 multi=H3多参考（默认） / mv=H3数字人 / inf=Inf数字人'
              },
              batchName: { type: 'string', description: '批次名称' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean' },
              driveFolder: { type: 'string' },
              prompt: { type: 'string', description: '生成词（multi/inf 模式）' },
              images: { type: 'array', items: { type: 'string' }, description: '参考图片（multi 1-9张）' },
              image: { type: 'string', description: '单张参考图或 Inf 人物立绘' },
              duration: { type: 'number', minimum: 1, maximum: 30, default: 10, description: '时长 1-30 秒（multi 默认 10）' },
              res: { type: 'number', minimum: 0.6, maximum: 2.0, default: 1.5, description: '分辨率倍率 0.6 - 2.0（默认 1.5）' },
              aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '2:3', '3:2', '3:4', '4:3', '21:9'], default: '9:16' },
              opt: { type: 'boolean', default: true, description: 'H3 专属生成词优化开关（multi/mv 远程/本地控制默认 true 已自动打开，AI 无需询问用户是否开启；仅当用户明确要求原样不优化时传 false）' },
              plus: { type: 'boolean', default: false, description: '是否使用 VIP 加速节点（默认 false）' },
              audio: { type: 'string', description: '音频 URL 或路径（mv / inf 模式）' },
              tts: {
                type: 'object',
                description: '内置 Gemini TTS 合成音频 { text, language, voice, style }',
                properties: {
                  language: { type: 'string', default: 'vi' },
                  text: { type: 'string' },
                  voice: { type: 'string', default: 'Kore' },
                  style: { type: 'string' }
                }
              },
              items: { type: 'array', description: '批量任务列表' },
              segments: {
                type: 'array',
                description: '分镜列表（mv 模式下每段支持 prompt、1-6张参考图、start/end/duration）',
                items: {
                  type: 'object',
                  required: ['prompt'],
                  properties: {
                    prompt: { type: 'string' },
                    images: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 6 },
                    image: { type: 'string' },
                    start: { type: 'number' },
                    end: { type: 'number' },
                    duration: { type: 'number' }
                  }
                }
              }
            }
          },
          statusModel: commonStatusModel
        },
        dreamina: {
          id: 'dreamina',
          name: 'Dreamina（Seedance 2.6 Flash / Seedance 2.0 Fast · 积分模式）',
          mediaType: 'video',
          ready: true,
          description: 'Dreamina（CapCut 国际版 · 纯积分模式）视频生成平台，开放双模型：① Seedance 2.6 Flash（model="seedance_26_flash"，默认推荐，4~30 秒整数，720p/1080p，0~10 图 + 0~5 视频 + 0~5 音频，提示词上限 15000 字）；② Seedance 2.0 Fast（model="seedance_20_fast"，4~15 秒整数，480p/720p/1080p/2k/4k，0~9 图 + 0~3 视频 + 0~1 音频，提示词上限 5000 字）。默认英文界面、自动去水印原片直下，画面比例默认 9:16，批量条数 copies 1~5，单号并发 concurrency 1~5，100% 零自动登录。',
          aiNotes: [
            '双模型自由切换：支持 Seedance 2.6 Flash（model: "seedance_26_flash"，默认，别名 "2.6 flash" / "Seedance 2.6 Flash" / "dreamina_seedance_46_flash"，4~30s，720p/1080p，最多 10 图 / 15000 字）与 Seedance 2.0 Fast（model: "seedance_20_fast"，别名 "2.0 fast" / "Seedance 2.0 Fast" / "dreamina_seedance_40"，4~15s，480p/720p/1080p/2k/4k，最多 9 图 / 5000 字）。',
            '100% 零自动登录：Dreamina 严禁自动登录；用户需在侧边栏「Dreamina」分组中手动登录网页账号后方可参与调度；AI 可调用 bam_get_status 查看 dreamina.available 与 availableQuota（credits）。',
            '纯积分模式：所有模型均走账号积分（credits-only，默认 720p），单条完成后释放并发槽位继续循环接单。',
            '批量与时长：支持单条 copies: 1..5（默认 1）、时长按模型自动校验（2.6 Flash 为 4~30 秒，2.0 Fast 为 4~15 秒，默认 5 秒；挂音频/TTS 未显式传 duration 时自动按音频时长向上取整并钳位），opt 默认 false。',
            'Omni reference 素材上限：2.6 Flash 支持 0~10 图 / 0~5 视频 / 0~5 音频（总 ≤50）；2.0 Fast 支持 0~9 图 / 0~3 视频 / 0~1 音频（总 ≤10）；提示词中的 @图片1 / @音频1 / @视频1 自动规范为 @Image1 / @Audio1 / @Video1。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          models: Array.of('seedance_26_flash', 'seedance_20_fast'),
          modules: Array.of('seedance_26_flash', 'seedance_20_fast'),
          defaultModel: 'seedance_26_flash',
          unlimitedDefault: false,
          resolutions: Array.of('720p', '1080p', '480p', '2k', '4k'),
          defaultResolution: '720p',
          durations: '4~30秒 (2.6 Flash) / 4~15秒 (2.0 Fast)',
          defaultDuration: 5,
          aspectRatios: Array.of('9:16', '16:9', '1:1', '4:3', '3:4', '21:9'),
          defaultAspect: '9:16',
          copiesLimit: { min: 1, max: 5, default: 1 },
          concurrencyOptions: Array.of(1, 2, 3, 4, 5),
          concurrencyLimit: { min: 1, max: 5, default: 1 },
          maxImagesPerSegment: 10,
          maxImageSizeMB: 30,
          maxAudiosPerSegment: 5,
          audioFormats: ['mp3', 'wav'],
          maxAudioSizeMB: 15,
          maxVideosPerSegment: 5,
          maxVideoSizeMB: 50,
          maxTotalReferences: 50,
          optDefault: false,
          zeroAutoLogin: true,
          parameterLimits: {
            imageLimits: { min: 0, max: 10 },
            maxImageSizeMB: 30,
            audioLimits: { min: 0, max: 5 },
            audioFormats: ['mp3', 'wav'],
            maxAudioSizeMB: 15,
            videoLimits: { min: 0, max: 5 },
            maxVideoSizeMB: 50,
            maxTotalReferences: 50,
            unlimitedDefault: false,
            resolutions: ['720p', '1080p', '480p', '2k', '4k'],
            defaultResolution: '720p',
            durationLimits: { min: 4, max: 30, default: 5 },
            aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'],
            defaultAspect: '9:16',
            copies: { min: 1, max: 5, default: 1 },
            concurrency: { min: 1, max: 5, default: 1 },
            optDefault: false
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'dreamina' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean', description: '是否自动上传 Google 网盘' },
              driveFolder: { type: 'string', description: 'Google 网盘目标目录（可选）' },
              model: { type: 'string', enum: ['seedance_26_flash', 'seedance_20_fast'], default: 'seedance_26_flash', description: '模型：seedance_26_flash（默认，4~30s，720p/1080p，≤10图）或 seedance_20_fast（4~15s，480p~4k，≤9图）' },
              aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'], default: '9:16', description: '画面比例（默认 9:16 竖屏）' },
              resolution: { type: 'string', enum: ['480p', '720p', '1080p', '2k', '4k'], default: '720p', description: 'seedance_26_flash 支持 720p/1080p（默认 720p）；seedance_20_fast 支持 480p/720p/1080p/2k/4k' },
              duration: { type: ['integer', 'string'], minimum: 4, maximum: 30, default: 5, description: '视频时长（2.6 Flash 为 4~30 秒整数，2.0 Fast 为 4~15 秒整数，默认 5）' },
              copies: { type: 'integer', minimum: 1, maximum: 5, default: 1, description: '每条生成条数 1~5（默认 1）' },
              opt: { type: 'boolean', default: false, description: '是否开启内置生成词优化（默认 false）' },
              prompt: { type: 'string', description: '单条生成提示词（支持 @Image1 / @Audio1 / @Video1；2.6 Flash 上限 15000 字，2.0 Fast 上限 5000 字）' },
              image: { type: 'string', description: '单张参考图路径/URL' },
              images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 10, description: '0~10 张参考图（2.6 Flash 最多 10 张，2.0 Fast 最多 9 张，每张 ≤30MB）' },
              audio: { type: 'string', description: '0~1 个参考音频（MP3/WAV，≤15MB）' },
              tts: {
                type: 'object',
                description: '可选：内置 Gemini TTS 合成 WAV 作为参考音频（与 audio 二选一）',
                properties: {
                  text: { type: 'string' },
                  language: { type: 'string', default: 'vi' },
                  voice: { type: 'string', default: 'Kore' },
                  style: { type: 'string' }
                }
              },
              video: { type: 'string', description: '单个参考视频（≤50MB）' },
              videos: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 3, description: '0~3 个参考视频（每个 ≤50MB）' },
              segments: {
                type: 'array',
                description: '批量分镜列表',
                items: {
                  type: 'object',
                  required: ['prompt'],
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string' },
                    unlimited: { type: 'boolean', default: true },
                    images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 9 },
                    image: { type: 'string' },
                    audio: { type: 'string' },
                    tts: { type: 'object' },
                    videos: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 3 },
                    video: { type: 'string' },
                    resolution: { type: 'string', enum: ['480p', '720p', '1080p', '2k', '4k'] },
                    aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'] },
                    duration: { type: ['integer', 'string'], minimum: 4, maximum: 15 },
                    copies: { type: 'integer', minimum: 1, maximum: 5, default: 1 },
                    opt: { type: 'boolean', default: false }
                  }
                }
              },
              products: {
                type: 'array',
                description: '多成品分镜批次，每个元素代表一个成品视频',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', description: '成品名称' },
                    segments: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['prompt'],
                        properties: {
                          name: { type: 'string' },
                          prompt: { type: 'string' },
                          unlimited: { type: 'boolean', default: true },
                          images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 9 },
                          image: { type: 'string' },
                          audio: { type: 'string' },
                          tts: { type: 'object' },
                          videos: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 3 },
                          video: { type: 'string' },
                          resolution: { type: 'string', enum: ['480p', '720p', '1080p', '2k', '4k'] },
                          aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'] },
                          duration: { type: ['integer', 'string'], minimum: 4, maximum: 15 },
                          copies: { type: 'integer', minimum: 1, maximum: 5, default: 1 },
                          opt: { type: 'boolean', default: false }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          statusModel: commonStatusModel
        },
        higgsfield: {
          id: 'higgsfield',
          name: 'Higgsfield（Happy Wan · 每号 1 次免费）',
          mediaType: 'video',
          ready: true,
          description: 'Higgsfield 视频生成平台（首期仅开放 Happy Wan 模型，model="happy_wan"）。每号仅 1 次免费生成额度（720p/480p，2~45 秒，不区分 credits），生成完 1 次后自动标记为 exhausted 退出轮询。支持全能参考（0~10 张图片 + 0~1 个 MP3/WAV 音频或内置 TTS）与首尾帧（1~2 张图片），opt: true 默认开启自动优化提示词并将 @图片 N / @音频 1 转为 <<<image_N>>> / <<<audio_1>>>。',
          aiNotes: [
            '模型严格隔离：当前仅开放 Happy Wan（model: "happy_wan"），传入其他模型名将直接拦截报错。',
            '每号 1 次免费生成：通过 free-gens/v2 接口 happy_wan.counter 判断免费额度，生成完 1 次后自动标记 exhausted 并退出轮询，不做自动登录。',
            '严格素材门禁：references 模式支持 0~10 张参考图（单张 ≤30MB，240~8000px）+ 0~1 个参考音频（仅 MP3/WAV，时长 2~45 秒，≤15MB，或传 tts 合成）；keyframes 模式支持 1~2 张首尾帧图（不支持音频）；分辨率仅允许 720p（默认）与 480p，时长 2~45 秒整数。',
            'opt: true 默认开启：自动调用内置 H3/Wan 生成词优化，并统一将 @图片 N / <Picture N> / @音频 1 转换为 <<<image_N>>> / <<<audio_1>>>。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          models: ['happy_wan'],
          modules: ['happy_wan'],
          defaultModel: 'happy_wan',
          modes: ['references', 'keyframes'],
          defaultMode: 'references',
          resolutions: ['720p', '480p'],
          defaultResolution: '720p',
          durations: '2~45秒',
          defaultDuration: 10,
          aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', 'auto'],
          defaultAspect: '9:16',
          maxImagesPerSegment: 10,
          maxImageSizeMB: 30,
          maxAudiosPerSegment: 1,
          audioFormats: ['mp3', 'wav'],
          audioDurationRangeSec: [2, 45],
          maxAudioSizeMB: 15,
          optDefault: true,
          parameterLimits: {
            imageLimits: { min: 0, max: 10 },
            maxImageSizeMB: 30,
            audioLimits: { min: 0, max: 1 },
            audioFormats: ['mp3', 'wav'],
            audioDurationRangeSec: [2, 45],
            maxAudioSizeMB: 15,
            resolutions: ['720p', '480p'],
            defaultResolution: '720p',
            durationLimits: { min: 2, max: 45, default: 10 },
            aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', 'auto'],
            defaultAspect: '9:16',
            modes: ['references', 'keyframes'],
            optDefault: true
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'higgsfield' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean', description: '是否自动上传 Google 网盘' },
              driveFolder: { type: 'string', description: 'Google 网盘目标目录（可选）' },
              model: { type: 'string', enum: ['happy_wan'], default: 'happy_wan', description: '当前仅开放 Happy Wan (happy_wan)' },
              mode: { type: 'string', enum: ['references', 'keyframes'], default: 'references', description: '生成模式：references=全能参考（0~10图+0~1音频） | keyframes=首尾帧（1~2图）' },
              resolution: { type: 'string', enum: ['720p', '480p'], default: '720p', description: '免费额度仅支持 720p 与 480p' },
              aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', 'auto'], default: '9:16' },
              duration: { type: ['integer', 'string'], minimum: 2, maximum: 45, default: 10, description: '视频时长 2~45 秒整数（挂音频未显式传时自动取音频时长向上取整）' },
              generateAudio: { type: 'boolean', default: true, description: '是否生成原生有声音频（默认 true）' },
              opt: { type: 'boolean', default: true, description: '是否开启内置 H3/Wan 生成词优化并自动绑定 <<<image_N>>> / <<<audio_1>>>（默认 true）' },
              prompt: { type: 'string', description: '单条生成提示词（支持 @图片 1 / @音频 1）' },
              image: { type: 'string', description: '单张参考图路径/URL' },
              images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 10, description: '0~10 张参考图（每张 ≤30MB）' },
              startImage: { type: 'string', description: '首尾帧模式：首帧图' },
              endImage: { type: 'string', description: '首尾帧模式：尾帧图' },
              audio: { type: 'string', description: 'references 模式：0~1 个参考音频（MP3/WAV，2~45秒，≤15MB）' },
              tts: {
                type: 'object',
                description: 'references 模式可选：内置 Gemini TTS 合成 WAV 作为参考音频（与 audio 二选一）',
                properties: {
                  text: { type: 'string' },
                  language: { type: 'string', default: 'vi' },
                  voice: { type: 'string', default: 'Kore' },
                  style: { type: 'string' }
                }
              },
              segments: {
                type: 'array',
                description: '批量分镜列表',
                items: {
                  type: 'object',
                  required: ['prompt'],
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string' },
                    mode: { type: 'string', enum: ['references', 'keyframes'] },
                    images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 10 },
                    image: { type: 'string' },
                    startImage: { type: 'string' },
                    endImage: { type: 'string' },
                    audio: { type: 'string' },
                    tts: { type: 'object' },
                    resolution: { type: 'string', enum: ['720p', '480p'] },
                    aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', 'auto'] },
                    duration: { type: ['integer', 'string'], minimum: 2, maximum: 45 },
                    generateAudio: { type: 'boolean' },
                    opt: { type: 'boolean' }
                  }
                }
              }
            }
          },
          statusModel: commonStatusModel
        },
        muses: {
          id: 'muses',
          name: 'Muses',
          mediaType: 'video',
          ready: true,
          description: 'Muses 网页批量视频生成平台（Muse Video 2）。仅从侧边栏「Muses」分组容器按序正常轮询（与审片台「Muse」分组物理隔离），不做自动登录（在「Muses」分组容器手动登录后勾选参与即可），同时运行数共用右上角主设置，不做生成词优化。支持 0~8 张参考图（0 张文生视频、1~8 张参考图生视频）、0~3 个参考音频（MP3/WAV/M4A/OGG ≤20MB 或内置 Gemini tts 合成，用于口型同步/音频驱动视频生成）、时长 4~30 秒（默认 10 秒）、画面比例 9:16 / 16:9（默认 9:16），支持 local / cloud / both 统一交付，自动审批「Muse 存储的批准请求」并直出 48 小时免登录 muse.ai/files/ 下载直链。',
          aiNotes: [
            '分组隔离与命名：统一传 platform="muses"（兼容别名 "muse"），账号池严格仅读取侧边栏「Muses」分组容器，不碰审片台「Muse」协同账号。',
            '零自动登录与正常轮询：不做自动登录，单号同时运行 1 条按最久未用正常轮询，全局同时运行数直接共用主设置。',
            '不做生成词优化：严格按原始 prompt 直发 Muse Video 2，不使用 opt 优化参数。',
            '参数规格：时长 4~30 秒整数（默认 10 秒）、比例 9:16（默认）或 16:9、参考图 0~8 张（支持 dataUrl / HTTPS 链接 / 本机路径）、参考音频 0~3 个（MP3/WAV/M4A/OGG，每个 ≤20MB，支持 audio/audios/audioUrl/audioPath 或内置 Gemini tts 合成，用于口型同步与音频驱动视频生成，支持顶层或 product 向下继承）。',
            '统一交付（local / cloud / both）：local 零延迟从页内 blob 落盘，cloud（远程默认）与 both 自动点过「Muse 存储的批准请求 → 允许」并经 64KB MP4 头验片直出 48 小时免 Cookie 的 muse.ai/files/ 下载直链。',
            '3 级周配额与冷却追踪：周配额与冷却状态由本机调度器自动追踪与轮换，AI 可调用 bam_get_status 查看 muses.available 是否可用。',
            '任务计时与回溯：bam_get_tasks 返回 startedAt、doneAt、durationMs、formattedDoneAt。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          models: ['Muse Video 2'],
          modules: ['Muse Video 2'],
          defaultModel: 'Muse Video 2',
          durations: '4~30秒',
          defaultDuration: 10,
          aspectRatios: ['9:16', '16:9'],
          defaultAspect: '9:16',
          maxImagesPerSegment: 8,
          maxAudiosPerSegment: 3,
          audioFormats: ['mp3', 'wav', 'm4a', 'ogg'],
          maxAudioSizeMB: 20,
          optSupported: false,
          zeroAutoLogin: true,
          parameterLimits: {
            imageLimits: { min: 0, max: 8 },
            audioLimits: { min: 0, max: 3 },
            durationLimits: { min: 4, max: 30, default: 10 },
            aspectRatios: ['9:16', '16:9'],
            defaultAspect: '9:16',
            optSupported: false
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'muses' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean', description: '是否自动上传 Google 网盘' },
              driveFolder: { type: 'string', description: 'Google 网盘目标目录（可选）' },
              aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16', description: '画面比例（默认 9:16）' },
              duration: { type: ['integer', 'string'], minimum: 4, maximum: 30, default: 10, description: '视频时长 4~30 秒（默认 10 秒）' },
              prompt: { type: 'string', description: '单条原始生成词（不做生成词优化）' },
              image: { type: 'string', description: '单张参考图' },
              images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 8, description: '0~8 张参考图（0 张为文生视频）' },
              audio: { type: 'string', description: '单个参考音频（MP3/WAV/M4A/OGG，≤20MB，支持 HTTPS/gdrive/dataUrl/本机路径，用于口型同步或音频驱动视频）' },
              audios: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 3, description: '0~3 个参考音频（MP3/WAV/M4A/OGG，每个 ≤20MB，用于口型同步或音频驱动视频）' },
              tts: {
                type: 'object',
                description: '内置 Gemini TTS 合成参考音频（WAV，≤20MB，自动作为参考音频注入）',
                properties: {
                  text: { type: 'string', description: '口播台词原文' },
                  language: { type: 'string', default: 'vi', description: '语种代码，如 vi/pt/en/fr/ar/sw/zh' },
                  voice: { type: 'string', default: 'Kore', description: '内置音色名称（如 Kore / Erinome）' },
                  style: { type: 'string', description: '选填：声音/情绪/语速风格指令' }
                }
              },
              items: {
                type: 'array',
                description: '批量任务列表',
                items: {
                  type: 'object',
                  required: ['prompt'],
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string' },
                    aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16' },
                    duration: { type: ['integer', 'string'], minimum: 4, maximum: 30, default: 10 },
                    images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 8 },
                    image: { type: 'string' },
                    audio: { type: 'string', description: '单个参考音频（MP3/WAV/M4A/OGG，≤20MB）' },
                    audios: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 3, description: '0~3 个参考音频（MP3/WAV/M4A/OGG，每个 ≤20MB）' },
                    tts: {
                      type: 'object',
                      description: '内置 Gemini TTS 合成参考音频 { text, language, voice, style }',
                      properties: {
                        text: { type: 'string' },
                        language: { type: 'string' },
                        voice: { type: 'string' },
                        style: { type: 'string' }
                      }
                    },
                    deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'] }
                  }
                }
              },
              segments: { type: 'array', description: '分镜列表（同 items）' },
              products: { type: 'array', description: '多成品分镜批次列表' }
            }
          },
          statusModel: commonStatusModel
        },
        flow_paid: {
          id: 'flow_paid',
          name: 'Google Flow 付费版（0 点 Lower Priority 通道）',
          mediaType: 'video',
          ready: true,
          description: 'Google Flow 付费版独立调度模块（亦可通过 platform="flow", tier="paid" 别名提交）。严格仅使用侧边栏「Flow付费」分组容器，强制锁定 0 点通道模型 "Veo 3.1 - Lite [Lower Priority]"，五层防扣点护栏，严禁任何非 Lower Priority 模型；支持 0~3 张参考图（0 图纯文生、1~2 图首尾帧、3 图素材参考）、4/6/8 秒（素材模式固定 8 秒）、9:16 / 16:9、x1~x4（默认 x1）、单号并发 1~5（默认 2）与 projectMode="reuse"|"new"。',
          aiNotes: [
            '模型与零点锁定：严格锁定 model="Veo 3.1 - Lite [Lower Priority]"（requireZeroCost: true），传入任何其他模型名称都会被直接拒绝。',
            '别名兼容：支持 platform="flow_paid" 或 platform="flow", tier="paid"。',
            '工程复用与历史项目：支持 projectMode="reuse"（默认，复用账号当前项目；可选传 projectUrl 指定某个历史项目链接及可选 projectTitle）或 projectMode="new"（同批仅新建 1 个项目，可选 projectName）。',
            '可用性查询：可通过 bam_get_status 查看 flow_paid.available 状态。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          lockedModel: 'Veo 3.1 - Lite [Lower Priority]',
          zeroCreditLocked: true,
          models: ['Veo 3.1 - Lite [Lower Priority]'],
          defaultModel: 'Veo 3.1 - Lite [Lower Priority]',
          durations: ['4秒', '6秒', '8秒'],
          defaultDuration: '8秒',
          resolutions: ['720p'],
          defaultResolution: '720p',
          aspectRatios: ['9:16', '16:9'],
          defaultAspect: '9:16',
          footages: ['帧', '素材'],
          countOptions: ['x1', 'x2', 'x3', 'x4'],
          defaultCount: 'x1',
          concurrencyRange: [1, 5],
          defaultConcurrency: 2,
          projectModes: ['reuse', 'new'],
          maxImagesPerSegment: 3,
          parameterLimits: {
            imageLimits: { min: 0, max: 3 },
            durations: ['4秒', '6秒', '8秒'],
            defaultDuration: '8秒',
            resolutions: ['720p'],
            aspectRatios: ['9:16', '16:9'],
            footages: ['帧', '素材'],
            count: { enum: ['x1', 'x2', 'x3', 'x4'], default: 'x1' },
            concurrency: { min: 1, max: 5, default: 2 },
            projectModes: ['reuse', 'new']
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'flow_paid' },
              tier: { type: 'string', enum: ['paid'], description: '配合 platform="flow" 使用的别名字段' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              model: { type: 'string', const: 'Veo 3.1 - Lite [Lower Priority]', default: 'Veo 3.1 - Lite [Lower Priority]' },
              count: { type: 'string', enum: ['x1', 'x2', 'x3', 'x4'], default: 'x1' },
              projectMode: { type: 'string', enum: ['reuse', 'new'], default: 'reuse' },
              projectName: { type: 'string', description: '可选自定义工程名称（projectMode="new" 时使用）' },
              projectUrl: { type: 'string', description: '仅 projectMode="reuse" 可选：指定复用某个历史项目链接' },
              projectTitle: { type: 'string', description: '仅 projectMode="reuse" 可选：配合 projectUrl 记录项目名称' },
              footage: { type: 'string', enum: ['帧', '素材'], default: '帧' },
              aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16' },
              duration: { type: 'string', enum: ['4秒', '6秒', '8秒'], default: '8秒' },
              prompt: { type: 'string' },
              images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 3 },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean' },
              driveFolder: { type: 'string' },
              segments: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['prompt'],
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string' },
                    images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 3 },
                    footage: { type: 'string', enum: ['帧', '素材'] },
                    aspect: { type: 'string', enum: ['9:16', '16:9'] },
                    duration: { type: 'string', enum: ['4秒', '6秒', '8秒'] },
                    count: { type: 'string', enum: ['x1', 'x2', 'x3', 'x4'] },
                    projectMode: { type: 'string', enum: ['reuse', 'new'] },
                    projectName: { type: 'string' },
                    projectUrl: { type: 'string', description: '仅 projectMode="reuse" 可选：指定复用某个历史项目链接' },
                    projectTitle: { type: 'string' }
                  }
                }
              },
              products: { type: 'array', description: '多成品分镜批次' }
            }
          },
          statusModel: commonStatusModel
        },
        vids: {
          id: 'vids',
          name: 'Google Vids（视频生成）',
          mediaType: 'video',
          ready: true,
          description: 'Google Vids (docs.google.com/videos) 视频生成模块。与 Flow 共用 Google 容器与登录态，按 Google 服务器实时秒数配额计费（默认每月 250 秒，剩余 <3 秒自动标记配额耗尽，支持 1 秒极速 RPC 批量检测而不创建空白文档）。固定内置 Omni 模型、分辨率固定 720p、单次生成数量固定 1 条，不支持自定义 model 覆盖；支持 3~15 秒全部 13 档时长、9:16 / 16:9 画面比例、0~7 张参考图与 mode="auto"|"create"|"animate"。',
          aiNotes: [
            '规格锁定：resolution 固定 "720p"、count 固定 1、内置 Omni 模型（严禁传自定义 model 覆盖）。',
            '时长与比例：严格校验 duration 为 3~15 秒整数（默认 8 秒），aspect 为 "9:16"（默认）或 "16:9"。',
            '生成方式与参考图：支持 mode="auto"（默认，有图走 animate、无图走 create）、"create"（文生/参考）、"animate"（图生，至少 1 张图），参考图上限 0~7 张。',
            '服务器实时秒数配额：默认每号每月 250 秒（monthlyQuotaSeconds: 250），单条最短 3 秒故 remainingSeconds < 3 即视为耗尽；AI 可调用 bam_get_status 查看 vids.available 与 availableQuota（seconds）。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          durations: '3~15s',
          defaultDuration: '8秒',
          resolution: '720p',
          resolutions: ['720p'],
          countLocked: 1,
          aspectRatios: ['9:16', '16:9'],
          defaultAspect: '9:16',
          monthlyQuotaSeconds: 250,
          minRemainingSeconds: 3,
          modes: ['auto', 'create', 'animate'],
          maxImagesPerSegment: 7,
          parameterLimits: {
            imageLimits: { min: 0, max: 7 },
            durationLimits: { min: 3, max: 15, default: 8 },
            resolution: '720p',
            count: 1,
            aspectRatios: ['9:16', '16:9'],
            modes: ['auto', 'create', 'animate'],
            monthlyQuotaSeconds: 250,
            minRemainingSeconds: 3
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'vids' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              mode: { type: 'string', enum: ['auto', 'create', 'animate'], default: 'auto' },
              aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16' },
              duration: { type: ['integer', 'string'], minimum: 3, maximum: 15, default: 8 },
              prompt: { type: 'string' },
              images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 7 },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean' },
              driveFolder: { type: 'string' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['prompt'],
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string' },
                    mode: { type: 'string', enum: ['auto', 'create', 'animate'] },
                    aspect: { type: 'string', enum: ['9:16', '16:9'] },
                    duration: { type: ['integer', 'string'], minimum: 3, maximum: 15 },
                    images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 7 }
                  }
                }
              },
              segments: { type: 'array', description: '分镜列表（同 items）' },
              products: { type: 'array', description: '多成品分镜批次' }
            }
          },
          statusModel: commonStatusModel
        },
        heygen: {
          id: 'heygen',
          name: 'HeyGen（数字人口播 · 每号每月 3 条免费）',
          mediaType: 'video',
          ready: true,
          description: 'HeyGen 免费账号口播视频生成模块（每号每月 3 条免费额度，独立 HeyGen 容器分组）。每段强制要求同时提供人物参考图 (image) 与音频 (audio，时长严格 ≤ 60 秒)，严禁回退官方公共头像或内置 TTS；默认 mode="standard"、expressiveMotion=true（支持分镜覆盖）、aspect="9:16"（可选 "16:9"）。',
          aiNotes: [
            '严格双素材门禁：每段必须同时传 image（人物立绘）与 audio（配音文件，≤60.05 秒），绝不回退公共头像库或内置 TTS。',
            '默认参数：mode="standard"、expressiveMotion=true（可在单段覆盖）、aspect="9:16"（支持 "9:16" | "16:9"）。',
            '月度免费额度：每号每月默认 3 条（可通过 bam_get_status 查看 heygen.available 与 availableQuota（videos））。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          monthlyQuotaPerAccount: 3,
          maxAudioDurationSec: 60,
          modes: ['standard'],
          defaultMode: 'standard',
          expressiveMotionDefault: true,
          aspectRatios: ['9:16', '16:9'],
          defaultAspect: '9:16',
          parameterLimits: {
            imageRequired: true,
            audioRequired: true,
            maxAudioDurationSec: 60.05,
            modes: ['standard'],
            defaultMode: 'standard',
            expressiveMotionDefault: true,
            aspectRatios: ['9:16', '16:9'],
            defaultAspect: '9:16',
            monthlyQuotaPerAccount: 3
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'heygen' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean', description: '是否自动上传 Google 网盘' },
              driveFolder: { type: 'string', description: 'Google 网盘目标目录（可选）' },
              aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16', description: '画面比例（默认 9:16）' },
              mode: { type: 'string', default: 'standard', description: '生成模式（默认 standard）' },
              expressiveMotion: { type: 'boolean', default: true, description: '是否开启 Expressive Motion 表情/肢体动作增强（默认 true）' },
              image: { type: 'string', description: '必填：人物参考图路径、HTTPS URL、gdrive://<id> 或 data: Base64' },
              audio: { type: 'string', description: '必填：口播音频路径、HTTPS URL、gdrive://<id> 或 data: Base64（时长 ≤ 60 秒）' },
              audioDurationSec: { type: 'number', maximum: 60.05, description: '可选：音频时长秒数（> 60.05 秒将被拦截）' },
              segments: {
                type: 'array',
                description: '批量分镜列表（每段均必填 image + audio）',
                items: {
                  type: 'object',
                  required: ['image', 'audio'],
                  properties: {
                    name: { type: 'string' },
                    image: { type: 'string', description: '必填：人物参考图' },
                    audio: { type: 'string', description: '必填：口播音频（≤ 60 秒）' },
                    audioDurationSec: { type: 'number', maximum: 60.05 },
                    aspect: { type: 'string', enum: ['9:16', '16:9'], default: '9:16' },
                    mode: { type: 'string', default: 'standard' },
                    expressiveMotion: { type: 'boolean', default: true },
                    deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'] }
                  }
                }
              },
              items: { type: 'array', description: '批量任务列表（同 segments）' },
              products: { type: 'array', description: '多成品分镜批次列表' }
            }
          },
          statusModel: commonStatusModel
        },
        muses_image: {
          id: 'muses_image',
          name: 'Muse 生图（文生图 / 图生图编辑 · 独立图片配额）',
          mediaType: 'image',
          ready: true,
          sharedAccountPool: 'muses',
          independentImageQuota: true,
          description: 'Muse 生图模块（与 Muses 视频共用侧边栏「Muses」账号池，但维护独立 imageQuota 图片配额）。必填 prompt，可选 0~8 张参考图（0 张自动走 text_to_image 文生图，1+ 张自动走 image_edit 图生图编辑），默认画面比例 9:16。',
          aiNotes: [
            '共用账号池、独立配额：复用 Muses 分组容器账号，但图片配额 imageQuota 与视频配额完全独立（可通过 bam_get_status 查看 muses_image.available 状态）。',
            '自动模式路由：0 张参考图自动设置 mode="text_to_image"，传入 1~8 张参考图自动设置 mode="image_edit"。'
          ],
          deliveryModes: ['local', 'cloud', 'both'],
          defaultDeliveryMode: defaultDelivery,
          modes: ['text_to_image', 'image_edit'],
          defaultAspect: '9:16',
          aspectRatios: ['9:16', '16:9', '1:1', '3:4', '4:3'],
          maxImagesPerSegment: 8,
          optSupported: false,
          parameterLimits: {
            imageLimits: { min: 0, max: 8 },
            modes: ['text_to_image', 'image_edit'],
            aspectRatios: ['9:16', '16:9', '1:1', '3:4', '4:3'],
            defaultAspect: '9:16',
            optSupported: false
          },
          submissionSchema: {
            type: 'object',
            required: ['platform'],
            properties: {
              platform: { type: 'string', const: 'muses_image' },
              batchName: { type: 'string', description: '批次名称（可选）' },
              deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'], default: defaultDelivery },
              uploadToDrive: { type: 'boolean', description: '是否自动上传 Google 网盘' },
              driveFolder: { type: 'string', description: 'Google 网盘目标目录（可选）' },
              aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '3:4', '4:3'], default: '9:16', description: '画面比例（默认 9:16）' },
              prompt: { type: 'string', description: '必填：生图提示词' },
              image: { type: 'string', description: '可选：单张参考图（传图自动切 image_edit）' },
              images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 8, description: '可选：0~8 张参考图（0 张=text_to_image，1+ 张=image_edit）' },
              segments: {
                type: 'array',
                description: '批量生图任务列表',
                items: {
                  type: 'object',
                  required: ['prompt'],
                  properties: {
                    name: { type: 'string' },
                    prompt: { type: 'string', description: '生图提示词' },
                    aspect: { type: 'string', enum: ['9:16', '16:9', '1:1', '3:4', '4:3'], default: '9:16' },
                    image: { type: 'string' },
                    images: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 8 },
                    deliveryMode: { type: 'string', enum: ['local', 'cloud', 'both'] }
                  }
                }
              },
              items: { type: 'array', description: '批量任务列表（同 segments）' },
              products: { type: 'array', description: '多成品分镜批次列表' }
            }
          },
          statusModel: commonStatusModel
        }
      });
      if (root.BAM_FEATURES?.dola === false) {
        delete schemas.dola;
      }
      if (root.BAM_FEATURES?.higgsfield === false) {
        delete schemas.higgsfield;
      }
      if (root.BAM_FEATURES?.dreamina === false) {
        delete schemas.dreamina;
      }
      return schemas;
    }

    async function handleGetSchema(query = {}, isRemote = false) {
      const allPlatforms = buildPlatformSchemas(isRemote);
      const rawWantPlatform = String(query?.platform || 'all').trim().toLowerCase();
      const wantPlatform = rawWantPlatform === 'muse' ? 'muses' : (rawWantPlatform === 'muse_image' ? 'muses_image' : rawWantPlatform);

      let platforms = {};
      if (!wantPlatform || wantPlatform === 'all') {
        platforms = allPlatforms;
      } else {
        if (wantPlatform === 'dola' && root.BAM_FEATURES?.dola === false) {
          throw Error('Dola 已下架');
        }
        if (wantPlatform === 'higgsfield' && root.BAM_FEATURES?.higgsfield === false) {
          throw Error('Higgsfield 已下架');
        }
        if (wantPlatform === 'dreamina' && root.BAM_FEATURES?.dreamina === false) {
          throw Error('Dreamina 已下架');
        }
        if (!Object.prototype.hasOwnProperty.call(allPlatforms, wantPlatform)) {
          const supported = Object.keys(allPlatforms).join(' / ');
          throw Error(`不支持的生成平台：${query.platform}（可选：${supported}）`);
        }
        platforms = { [wantPlatform]: allPlatforms[wantPlatform] };
      }

      const ver = (api && api.runtime && typeof api.runtime.getManifest === 'function')
        ? (api.runtime.getManifest()?.version || '1.14.0')
        : '1.14.0';

      return {
        ok: true,
        version: ver,
        aiNotes: {
          h3PromptOptimizationDefaultOn: '在远程控制或本地控制提交 H3 任务（Colab / RunningHub 的 multi 多参考与 mv 数字人）时，H3 生成词优化（opt: true）默认已自动打开（不传 opt 参数亦默认开启），AI 无需询问用户是否开启优化；仅当用户明确要求锁定原词不优化时才传 opt: false。',
          colabAutoPowerOn: 'Colab 手动开关机保活与 G4/L4 双显卡调度：需由用户在本机「账号池 · Colab」手动点击「开机」后方可调度（默认 g4_auto_l4：G4 10点/h 优先，缺卡自动降级 L4 ~2点/h Tela C++ DMAD:0.8:fold），AI 可通过 bam_get_status 查看 colab.available。',
          h3WorkflowNativeColorFix: 'Colab 与 RunningHub 的 H3 工作流已在 ComfyUI 内置方案 B 色彩矫正节点，云端与本地成片均自动校色。',
          statusAndQuotaRule: 'AI 应调用 bam_get_status 检查平台可用性与剩余可统计额度：含精确余量的平台（flow / vids / runninghub / dreamina / heygen / higgsfield / tts.elevenlabs）仅返回 { available, availableQuota, quotaUnit }；无精确余量的平台（nanobanana / flow_paid / gpt / muses / muses_image / colab / dola / tts.gemini）仅返回 { available }，严禁暴露账号数、密钥数、容器 ID 或本机路径。',
          elevenlabsVoicesRule: '调用 bam_list_voices 可查询 ElevenLabs 实时状态与音色（返回 { ok, available, availableQuota, quotaUnit: "chars", premadeVoices, customVoices, ttsModels, stsModels }）；静态内置官方 Premade 音色包括 Brian, George, Charlie, Liam, Will, Adam, Harry, Lily, Sarah, Bill。'
        },
        platforms,
        workbench: {
          description: '控制台生片队列与 Muse 组长团队协同（审片台接口当前已暂时关闭 review_api_disabled）',
          separation: {
            consoleQueue: {
              purpose: '花点数/额度调用平台生成视频或图片（控制台生片队列）',
              tools: ['bam_submit_tasks', 'bam_create_long_task']
            },
            museTeam: {
              purpose: 'Muse 组长团队分组协作、实时对话、跨账户传文件与派单回执（审片台相关上传/批注/清理接口当前版本已暂时关闭）',
              reviewApiDisabled: true,
              teamAddressingRule: 'bam_list_team_groups 仅返回已配置团队工作组与脱敏成员代号（如 "1组 组长"、"1组 1号"），强制关闭全局非团队账号池枚举；调用 bam_get_group_rules({ accountId }) 或 bam_dispatch_to_group({ targetAccountId }) 时可直接传成员代号（如 "1组 1号"），指定 targetAccountId 时严格锁定该成员且不故障转移到他人（组长严禁将自己的代号传入 targetAccountId）；若需按组内非组长成员 least_busy/round_robin 自动池调度，请省略 targetAccountId 仅传 targetGroup（如 "Muse"）。',
              realtimeTalkRule: '跨账号与组长或组员实时双向沟通请调用 bam_talk_to_agent({ target, message, fileUrls?, mode?, dispatchId? })：仅限已配置团队工作组成员，默认 mode="sync_chat" 全文一步直推对方聊天框并同步原路返回对方回复（0 信箱拉取、0 轮询），支持组长↔组员与组员↔组员任意方向（如 target="组长" 或 "1组 1号"）；同时派多名组员优先单次调用 bam_dispatch_to_group 传 targets(string[]) 或 items(object[]) 实现 0ms 全并发（<1.5s 秒返 dispatches）；回执接口 bam_report_revision_result 仅接受带有 dispatchId 的 Muse 组长派单回执并在 <10ms 异步直推组长。',
              directTransferRule: '跨账号互传参考图、音频或视频请直接调用 bam_transfer_files({ files: [{ name, mimeType?, sha256?, consoleTaskId? }] })：免绑卡双引擎（优先火云 R2，无 R2 自动走 DO SQLite 800MB 分块流式兜底），一次支持 1~50 个文件批量签发直传 uploadUrl 与共享 downloadUrl，命中 sha256 或已有 consoleTaskId 时返回 alreadyExists: true 实现 0ms 秒传，彻底替代绕道 Google 网盘，72 小时自动清理。',
              tools: [
                'bam_report_revision_result',
                'bam_list_team_groups',
                'bam_get_group_rules',
                'bam_set_group_rules',
                'bam_dispatch_to_group',
                'bam_get_dispatch_status',
                'bam_talk_to_agent',
                'bam_transfer_files'
              ]
            }
          }
        },
        statusModel: COMMON_STATUS_MODEL
      };
    }

    async function readLiveSkillFile(filename) {
      const orig = String(api?.runtime?.getURL?.('') || '').replace(/\/+$/, '');
      if (orig) {
        try {
          const helperBase = root.BAM_HELPER_ORIGIN || 'http://127.0.0.1:19773';
          const r = await fetch(`${helperBase}/skill?name=${encodeURIComponent(filename)}&ext=${encodeURIComponent(orig)}`, {
            method: 'POST',
            headers: { 'X-BAM-Local': '1' },
            signal: AbortSignal.timeout(1500)
          });
          if (r.ok) {
            const j = await r.json().catch(() => null);
            if (j?.ok && j.text) return String(j.text);
          }
        } catch (_) {}
      }
      if (api?.runtime?.getURL) {
        try {
          const r2 = await fetch(api.runtime.getURL(`skills/${filename}`)).catch(() => null);
          if (r2?.ok) return await r2.text();
        } catch (_) {}
      }
      return '';
    }

    async function handleGetAiDocs(isRemote = true) {
      const schema = await handleGetSchema({}, isRemote);
      const ver = schema.version || '1.14.0';
      const [multiSkill, mvSkill] = await Promise.all([
        readLiveSkillFile('h3-multi-skill.md'),
        readLiveSkillFile('h3-mv-skill.md')
      ]);

      const platLines = [];
      for (const [pid, p] of Object.entries(schema.platforms || {})) {
        const modelsOrMods = (p.models || p.modules || []).join(' / ');
        platLines.push(`### ${p.name} (\`platform: "${pid}"\`)`);
        if (p.description) platLines.push(`- 说明：${p.description}`);
        if (modelsOrMods) platLines.push(`- 可选模型/模块：\`${modelsOrMods}\``);
        if (Array.isArray(p.aiNotes) && p.aiNotes.length) {
          for (const n of p.aiNotes) platLines.push(`- 规则：${n}`);
        }
        const props = p.submissionSchema?.properties || {};
        const keyFields = Object.keys(props).filter(k => k !== 'platform').join(', ');
        if (keyFields) platLines.push(`- 支持提交字段：\`${keyFields}\``);
        platLines.push('');
      }

      const dmOn = root.BAM_FEATURES?.dreamina !== false;
      const hfOn = root.BAM_FEATURES?.higgsfield !== false;
      const rhFreeOn = root.BAM_FEATURES?.runninghubFree !== false;
      const quickParts = [
        `当前客户端实时版本 v${ver}：① Flow 双模块严格分离：platform="flow" 仅视频，platform="nanobanana" 仅生图（0~4图，720 0点/2k）`,
        ...(dmOn ? ['② Dreamina 双模型（platform="dreamina"，纯积分模式）：支持 model="seedance_26_flash"（默认，4~30s、720p/1080p、≤10图、15000字）与 model="seedance_20_fast"（4~15s、480p~4k、≤9图、5000字），默认 9:16、5s、copies 1~5、单号并发 1~5，零自动登录'] : []),
        'Muses 网页批量视频池（platform="muses"）：仅从侧边栏「Muses」分组容器正常轮询、不做自动登录、共用主设置同时运行数、不做生成词优化，支持 4~30s（默认 10s）、9:16/16:9、0~8 张参考图、0~3 个参考音频（MP3/WAV/M4A/OGG ≤20MB 或内置 tts 口型同步/音频驱动视频），支持 local/cloud/both 交付并直出 48h 免登录 https://muse.ai/files/... 下载直链',
        'Muse 生图（platform="muses_image"）：共用 Muses 账号池但维护独立 imageQuota，支持 prompt + 0~8 张参考图（0 图=text_to_image，1+ 图=image_edit），默认 9:16',
        'HeyGen 数字人口播（platform="heygen"）：每号每月 3 条免费，强制每段传 image + audio（≤60s，绝不回退公共头像或 TTS），默认 mode="standard"、expressiveMotion=true、aspect="9:16"',
        ...(hfOn ? ['Higgsfield Happy Wan（platform="higgsfield", model="happy_wan"）：每号 1 次免费（720p/480p，2~45s），用完自动标 exhausted 退出轮询'] : []),
        rhFreeOn
          ? '③ RunningHub 支持免费 qc_h3 与积分 multi/mv/inf 通道'
          : '③ RunningHub 当前开放积分通道（multi / mv / inf，默认 multi）',
        '④ ElevenLabs 本地后台 Key 池轮询：bam_elevenlabs_tts 与 bam_voice_lock',
        '⑤ Colab/RunningHub H3 生成词优化 (opt: true) 默认自动打开（Dreamina opt 默认 false）',
        '⑥ 团队实时双向对话与免绑卡高速传文件：组长↔组员实时问答直调 bam_talk_to_agent（0 轮询同步拿回复），同时派多名组员优先单次调用 bam_dispatch_to_group 传 targets/items 实现 0ms 全并发，回执接口 bam_report_revision_result 已 <10ms 异步秒返零超时；跨账号传图片/音频/视频直调 bam_transfer_files（免绑卡 R2/DO SQLite 双引擎秒传，支持 sha256 与 consoleTaskId 0ms 秒享）',
        '⑦ 随时调 bam_get_schema 或 GET /api/v1/ai-docs 获取最新完整规范。'
      ];
      const quickDigest = quickParts.join('；');

      const manual = [
        `# 火狐多账户管理 · 远程与本机 AI 最新操作规范 (v${ver} 自动同步版)`,
        '',
        `> 本文档由用户电脑上的「火狐多账户管理 v${ver}」在启动或热更新后自动实时生成并同步至云端网关，始终反映当前已安装版本的最新功能与参数规范。`,
        '',
        '## 1. 核心调度与默认规则',
        '1. **Google Flow 双模块接口严格分离（防混用）**：',
        '   - **Flow 视频（仅视频）**：传 `platform: "flow"`，模型 `Omni 1.2 Flash`（8s=24点，0~4图）/ `Veo 3.1 - Lite`（固定8s=10点，0~3图），参数 `footage`（`"帧"`/`"素材"`）、`duration`（`"3秒"`~`"15秒"`）、`aspect`（`"9:16"`/`"16:9"`）、`resolution`（`"720p"`/`"360p"`）。用户未指定模型时须先确认。',
        '   - **Flow 生图（仅图片 / Nano Banana）**：传 `platform: "nanobanana"`，模型 `Nano Banana 3`（默认，取代原 Pro）/ `Nano Banana 2.1` / `Nano Banana 2 Lite`，参数 `copies`（1~4）、`resolution`（`"720"` 0点原图直下 / `"2k"`）、`aspect`（`"16:9"`/`"4:3"`/`"1:1"`/`"3:4"`/`"9:16"`），支持 0~4 张参考图，不使用 `footage`/`duration`。两者共用 Google 账号池但接口与队列完全独立。',
        '2. **H3 平台智能选择（Colab vs RunningHub）与默认优化规则**：',
        rhFreeOn
          ? '   - 先调 `bam_get_status` 查看各平台 `available` / `availableQuota`：若只有一边可用则直接提交不反问；两边均可用时请用户确认平台（RunningHub `plus: true` VIP 节点默认 `false`，未经用户明确要求严禁开启）。'
          : '   - RunningHub 当前开放积分通道（`multi` / `mv` / `inf`，默认 `multi`）；先调 `bam_get_status` 确认 `available` 与 `availableQuota`（RunningHub `plus: true` VIP 节点默认 `false`，未经用户明确要求严禁开启）。',
        '   - **H3 生成词优化默认已自动打开（`opt: true`）**：提交 Colab / RunningHub 的 H3 任务（`multi` 多参考与 `mv` 数字人）时，默认自动由本机内置 Gemini 结合外挂 H3 Skill 扩写六段式生成词，**无需反问用户是否开启优化**；仅当用户明确要求“原样锁定不优化”时才传 `opt: false`。',
        '   - **Colab 手动开关机保活与 G4/L4 双显卡模式**：需先由用户在本机「账号池 · Colab」手动点击「开机」连上 GPU（默认 `g4_auto_l4`：G4 10点/h 优先，缺卡自动降级 L4 ~2点/h Tela C++ `DMAD:0.8:fold`），提交任务不会自动启动未开机账号；可通过 `bam_get_status` 检查 `colab.available`。',
        '   - **工作流原生校色**：Colab 与 RunningHub 的 H3 工作流已在 ComfyUI 内置方案 B 色彩矫正节点，云端与本地成片均自动还原通透色彩。',
        '3. **ChatGPT (`platform: "gpt"`)**：单次固定出图 1 张（自动新开对话），支持 0~10 张参考图与 6 种画面比例（`自动` / `1:1` / `2:3` / `3:2` / `9:16` / `16:9`），本机与云端同步直出 `.png`。',
        ...(dmOn ? ['4. **Dreamina 双模型 (`platform: "dreamina"`, 纯积分模式)**：支持 `model: "seedance_26_flash"`（Seedance 2.6 Flash，默认，支持 `4~30` 秒整数、`720p`/`1080p`、最多 `10` 图、`15000` 字）与 `model: "seedance_20_fast"`（Seedance 2.0 Fast，支持 `4~15` 秒整数、`480p`/`720p`/`1080p`/`2k`/`4k`、最多 `9` 图、`5000` 字）；默认 `aspect: "9:16"`、`duration: 5`、`copies: 1..5`、`opt: false`。**100% 零自动登录**，由用户在本机侧边栏手动登录后方可调度，可用 `bam_get_status` 查看 `available` 与 `availableQuota`。'] : []),
        ...(hfOn ? ['4. **Higgsfield · Happy Wan (`platform: "higgsfield"`, `model: "happy_wan"`)**：首期仅开放 `Happy Wan` 模型，每号 1 次免费（`720p`/`480p`，`2~45s`），生成完 1 次自动标 `exhausted` 退出轮询；支持 `references`（0~10 张图 `≤30MB` + 0~1 个 `MP3/WAV` 音频 `2~45s` `≤15MB` 或内置 `tts`）与 `keyframes`（1~2 张首尾帧图），`opt: true` 默认开启自动优化并转换 `<<<image_N>>>` / `<<<audio_1>>>`。'] : []),
        '5. **Muses 批量视频池（`platform: "muses"`，兼容别名 `"muse"`）与 Muse 生图（`platform: "muses_image"`）**：仅从侧边栏 `Muses` 分组容器按序正常轮询（与审片台 `Muse` 分组物理隔离），**不做自动登录**（手动登录后勾选参与即可），同时运行数**共用右上角主设置**，**不做生成词优化**；视频支持 `4~30` 秒（默认 `10` 秒）、`9:16 / 16:9`（默认 `9:16`）、`0~8` 张参考图、`0~3` 个参考音频（MP3/WAV/M4A/OGG ≤20MB 或内置 `tts` 合成）；`muses_image` 与视频共用账号池但维护独立 `imageQuota`，必填 `prompt`、可选 `0~8` 张图（0 图自动 `text_to_image`，1+ 图自动 `image_edit`）。',
        '6. **HeyGen 数字人口播（`platform: "heygen"`）**：免费账号每号每月 3 条额度，每段强制必填 `image`（人物图）+ `audio`（≤60 秒音频），严禁回退官方公共头像或内置 TTS；默认 `mode: "standard"`、`expressiveMotion: true`（支持单段覆盖）、`aspect: "9:16"`（可选 `"16:9"`），可用 `bam_get_status` 查看 `available` 与 `availableQuota`。',
        '7. **语音转换/音色克隆 MCP 接口（ElevenLabs Key 池）与平台额度查询**：',
        '   - 查询可用状态与配额：先调 `bam_get_status()`（返回 `{ ok, online, ready, platforms, tts }`：含精确余量的平台 `flow`/`vids`/`runninghub`/`dreamina`/`heygen`/`higgsfield`/`tts.elevenlabs` 返回 `available` + `availableQuota` + `quotaUnit`；无精确余量的平台 `nanobanana`/`flow_paid`/`gpt`/`muses`/`muses_image`/`colab`/`dola`/`tts.gemini` 仅返回 `available`）。',
        '   - 查询可用音色与剩余字符：调 `bam_list_voices()`（返回 `{ ok, available, availableQuota, quotaUnit: "chars", premadeVoices, customVoices, ttsModels, stsModels }`）；静态内置官方 Premade 音色包括 `Brian`、`George`、`Charlie`、`Liam`、`Will`、`Adam`、`Harry`、`Lily`、`Sarah`、`Bill`。',
        '   - 执行本地配音 + 自动生成 SRT 字幕：调 `bam_elevenlabs_tts({ text|items, voice?, model_id?, language_code?, seed?, stripAudioTags?, stability?, generateSrt?, seamlessSrt?, saveLocal?, batchFolder? })`（默认 `eleven_v3`，支持 `eleven_v4`（129语种含越语/高棉语，1.0x）、`eleven_v4_turbo`（0.5x）、`eleven_multilingual_v2`、`eleven_flash_v2_5`；全程在用户本机后台进行 Key 池轮询、自动切号与时间戳直出 `.srt`，默认自动剥离 `[tag]` 情绪标签，不依赖远程中转）。',
        '   - 执行语音转换/锁音：调 `bam_voice_lock({ engine: "elevenlabs", inputPath|audio|segments, voice?, model_id?, seed?, stability?, similarity_boost?, style?, apply_eq?, eq_filter?, outputPath?, outputDir? })`。纯接口透传，所有音色与参数由调用方自由决定。',
        '',
        '## 2. 当前版本各平台实时参数规范（自动从 Schema 提取）',
        ...platLines,
        '## 3. 远程素材、长任务看护与容错规程',
        '1. **远程素材铁律**：远程模式仅传 `https://` 直链、`gdrive://<id>`（或 Google Drive 分享链接）或 `data:` Base64，严禁传 `C:\\...` 本机路径。',
        '2. **交付与归档**：远程默认 `deliveryMode: "cloud"`，生成完毕调 `bam_get_tasks({ batchId, waitSeconds: 15 })` 获取 `cloudVideoUrl`（45分钟直链）或 `driveViewUrl`。',
        '3. **长任务自动看护**：多段批量优先调 `bam_create_long_task({ mode: "mission", maxRetries: 2, batches: [...] })`，网络抖动自动重试、自动唤醒 Colab。',
        '4. **Gemini 429 秒级续跑**：若遇 `errorCategory === "gemini_quota_exhausted"`（0 积分损耗），AI 可自行按 H3 Skill 扩写完整词并调 `bam_manage_tasks({ action: "setPrompt", id, prompt: "...", opt: false, retry: true })` 直接续跑。',
        '5. **实时参数自发现与 MCP 零泄露边界**：任何时候不确定最新字段，直接调用 `bam_get_schema` 读取实时 JSON Schema。MCP 通道已收紧最小权限并暂时关闭审片台接口（`review_api_disabled`），严禁暴露账号数、密钥数、容器 ID 或本机路径；`bam_manage_tasks` 仅放行单任务/批次控制（`retry`/`retryBatch`/`redownload`/`redo`/`cancel`/`cancelBatch`/`pause`/`unpause`/`resume`/`setPrompt`/`uploadDrive`）；团队派单 `bam_dispatch_to_group` 仅限已配置团队工作组，支持直接传成员代号（如 `"1组 1号"`，严格锁定不转移，组长严禁自派给自己），省略 `targetAccountId` 仅传 `targetGroup` 时自动按非组长成员池（`least_busy`/`round_robin`）调度。',
        '',
        '## 4. 团队实时双向对话与免绑卡跨账户高速传文件',
        '1. **实时双向对话（`bam_talk_to_agent`）**：',
        '   - 适用场景：组员中途向组长请示/反问、组长与组员多轮协商确认、或组员之间直接沟通。',
        '   - 调用方式：`bam_talk_to_agent({ target: "组长" | "1组 1号", message: "...", fileUrls?: [...], mode?: "sync_chat" | "async_task", dispatchId?: "..." })`。',
        '   - 实时机制：默认 `mode: "sync_chat"` 将全文与文件直链一步推入对方实时对话窗口，并**同步原路返回对方完整回复**（`{ ok, from, to, targetLabel, replyText, receipt, dispatchId, elapsedMs }`，0 信箱拉取、0 轮询）；同目标并发提问自动 FIFO 串行排队防撞车，且内置 MCP 工具在途防截断锁，多步调用工具期间绝不假结单。',
        '   - 身份识别：支持专属连接参数 `/mcp?agent=<称呼或槽位>` 或请求头 `X-BAM-Agent` 自动识别发起身份，免手填防幻觉。',
        '2. **免绑卡跨账户高速传文件（`bam_transfer_files`）**：',
        '   - 适用场景：组长与组员之间跨账号互传参考图、音频、视频等文件，彻底替代绕道慢速 Google 网盘。',
        '   - 调用方式：`bam_transfer_files({ files: [{ name, mimeType?, sha256?, consoleTaskId? }] })`（单次支持 1~50 个文件批量签发）。',
        '   - 双引擎极速机制：优先走火云 R2 边缘存储，未绑卡/无 R2 时自动走 DO SQLite 800MB 分块流式兜底；返回 `uploadUrl`、`downloadUrl`（支持 Range 分片与 86400s 边缘缓存）与一行 `curlCommand`。若命中相同 `sha256` 或传入控制台已有 `consoleTaskId`，直接返回 `alreadyExists: true` 实现 **0ms 秒传直享**（传输文件 72 小时自动清理）。',
        '3. **0ms 全并发派单与 `<10ms` 异步秒返零超时回执闭环（`bam_dispatch_to_group` + `bam_report_revision_result`）**：',
        '   - **0ms 全并发派多名组员**：同时派多名组员时，优先**单次调用** `bam_dispatch_to_group` 传 `targets: ["1组 1号", "1组 2号", ...]` 或 `items: [{ targetAccountId, payload, fileUrls?, ... }]` 实现 `0ms` 零错峰全并发启动，`<1.5s` 一次性返回全部 `dispatchId` / `dispatches`（即使异步降级也不丢单号）。',
        '   - **回执 `<10ms` 异步秒返零超时**：组员完成后调用 `bam_report_revision_result`（须传有效 `dispatchId`；当前版本已关闭审片台纯 `REV-*` 回执）在 `<10ms` 内立即异步秒返成功（绝不等待组长网页空闲，彻底消除 20s 超时死锁），并更新组长派单日志；若组长空闲则 `0ms` 直推、若组长仍在忙碌则于空闲第 `0ms` 自动合并为 1 条汇总消息直推回组长实时对话窗口；可通过 `bam_get_dispatch_status` 实时查询本机与云端双源合并状态。'
      ].join('\n');

      const h3SkillGuide = [
        `# H3 导演生成词外挂规范 (客户端 v${ver} 实时同步)`,
        '',
        multiSkill ? `## 一、H3 多参考 (multi) 规范\n\n${multiSkill.trim()}` : '',
        mvSkill ? `## 二、H3 数字人 (mv) 规范\n\n${mvSkill.trim()}` : ''
      ].filter(Boolean).join('\n\n') || manual;

      return {
        ok: true,
        version: ver,
        updatedAt: Date.now(),
        aiNotes: schema.aiNotes,
        quickDigest,
        manual,
        h3SkillGuide
      };
    }

    return { COMMON_STATUS_MODEL, buildPlatformSchemas, handleGetSchema, handleGetAiDocs };
  }

  root.BAMAiModules.createSchemaDocs = createSchemaDocs;
})();
