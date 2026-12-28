/* BAMPolicyGuard: Unified policy-block classifier & account-fault decoupler across all 11 platforms.
 * Invariants for every confirmed policy block:
 *  - isPolicyBlock: true
 *  - accountPenalty: false (0 cooldown, 0 failStreak, 0 breaker event)
 *  - allowAccountFailover: false (0 blind retry on a 2nd healthy account)
 *  - pointsCharged: false (refund local pre-charged quota)
 *  - canRetryDropImages: true ONLY when hasRefImages && kind in ['minor_safety', 'portrait_likeness', 'copyright_ip']
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.BAMPolicyGuard = api;
  }
})(typeof globalThis === 'object' ? globalThis : (typeof self === 'object' ? self : this), function () {
  'use strict';

  const DROP_IMAGE_KINDS = new Set(['minor_safety', 'portrait_likeness', 'copyright_ip']);

  const POLICY_META = Object.freeze({
    minor_safety: Object.freeze({
      kind: 'minor_safety',
      badgeLabel: '未成年人保护拦截',
      hintWithImages: '检测到疑似未成年人/儿童画面触发平台安全拦截（未伤账号、不扣配额）。建议点击「去图重投」转为纯文生，或更换成年人物参考图并修改提示词。',
      hintTextOnly: '触发平台未成年人保护拦截（未伤账号、不扣配额）。请点击「改词重投」，移除儿童、婴儿或未成年人相关描述后再试。'
    }),
    portrait_likeness: Object.freeze({
      kind: 'portrait_likeness',
      badgeLabel: '真人/名人肖像拦截',
      hintWithImages: '检测到真人/名人肖像触发平台肖像保护拦截（未伤账号、不扣配额）。建议点击「去图重投」转为纯文生，或更换非真人/风格化参考图并移除名人姓名。',
      hintTextOnly: '触发平台真人/名人肖像拦截（未伤账号、不扣配额）。请点击「改词重投」，移除名人姓名或特定真人肖像描述后再试。'
    }),
    copyright_ip: Object.freeze({
      kind: 'copyright_ip',
      badgeLabel: '版权/IP相似拦截',
      hintWithImages: '检测到参考图或提示词触发版权/IP 相似性防护拦截（未伤账号、不扣配额）。建议点击「去图重投」剥离参考图，或移除品牌/动漫/影视 IP 词汇后重投。',
      hintTextOnly: '触发平台版权/IP 相似性防护拦截（未伤账号、不扣配额）。请点击「改词重投」，移除受保护的品牌、角色或影视 IP 名称后再试。'
    }),
    audio_policy: Object.freeze({
      kind: 'audio_policy',
      badgeLabel: '音频/台词拦截',
      hintWithImages: '触发平台音频/台词内容审核拦截（未伤账号、不扣配额）。请检查配音、台词或敏感词汇，修改音频或文案后重新提交。',
      hintTextOnly: '触发平台音频/台词内容审核拦截（未伤账号、不扣配额）。请检查配音、台词或敏感词汇，修改音频或文案后重新提交。'
    }),
    prompt_safety: Object.freeze({
      kind: 'prompt_safety',
      badgeLabel: '敏感内容审核拦截',
      hintWithImages: '触发平台敏感内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」，软化暴力、敏感或受限词汇后再试。',
      hintTextOnly: '触发平台敏感内容安全审核拦截（未伤账号、不扣配额）。请点击「改词重投」，软化暴力、敏感或受限词汇后再试。'
    })
  });

  // Explicit structured codes that unambiguously represent a content policy refusal.
  const EXPLICIT_POLICY_CODES = new Set([
    'policy',
    'policy_violation',
    'policy_refusal',
    'prompt_refused',
    'content_refusal',
    'content_policy',
    'safety_blocked',
    'nsfw',
    'moderated',
    'blocked',
    '307',
    '308'
  ]);

  // Structured non-policy account/auth/quota/network/technical codes that must NEVER be misclassified.
  const NON_POLICY_CODES = new Set([
    'unusual',
    'unusual_activity',
    'quota',
    'quota_exhausted',
    'no_quota',
    'no_credits',
    'no_unlimited',
    'credits_insufficient',
    'weekly_quota_exhausted',
    'gemini_quota_exhausted',
    'rate_limited',
    'too_many_requests',
    '429',
    '414',
    '500',
    '502',
    '503',
    '504',
    'signedout',
    'not_logged_in',
    'auth_required',
    'auth_expired',
    'login_expired',
    'login',
    'noaccess',
    'unusable',
    'captcha_required',
    'cloudflare',
    'shark_blocked',
    'acrawler_not_ready',
    'region_unavailable',
    'concurrency_busy',
    'service_overloaded',
    'video_timeout',
    'download_timeout',
    'download_failed',
    'network_error',
    'aspect_mismatch',
    'non_image_reply',
    'unsupported_param',
    'cancelled',
    'canceled',
    'prepare',
    'no_available_account'
  ]);

  // Regex matching genuine account/auth/quota/network/technical errors (never content policy).
  const NON_POLICY_TEXT_RE = /\b(?:429|500|502|503|504|RESOURCE_EXHAUSTED|NOT_ENOUGH_POWER_VALUE|TOO_MANY_REQUESTS|RATE_LIMIT(?:ED)?|(?:PUBLIC_ERROR_)?UNUSUAL_ACTIVITY|ETIMEDOUT|ECONNRESET|ECONNREFUSED|NETWORK_FAILED|video_timeout|aspect_mismatch|signedOut|not_logged_in|auth_required|non_image_reply|unsupported_param)\b|unusual\s+activity|cloudflare\s+challenge|monthly\s+free\s+video\s+limit|异常活动|異常活動|不尋常的活動|配额(?:已用完|不足|耗尽)|额度(?:已用完|不足|耗尽)|点数不足|积分不足|触发限流|访问频繁|请稍后再试|请求过于频繁|未登录|会话已过期|登录已失效|网络(?:异常|错误|波动|超时)|生成超时|下载(?:失败|中断|超时)|比例不符|模型已下架|模型已下线|非图片回复|已手动(?:停止|取消)|并发槽位|服务繁忙|模型过载/i;

  // Strict category matchers (for unflagged free-text errors).
  const MINOR_STRICT_RE = /PUBLIC_ERROR_MINOR|MINOR_SAFETY|UNDERAGE_SAFETY|CHILD_SAFETY|\bCSAM\b|未成年人?(?:保护|安全|限制|拦截|违规)|未满\s*18|涉及(?:儿童|婴儿|小孩|幼童|未成年)|(?:minor(?:s)?|child(?:ren)?|infant|baby|toddler|underage|teen(?:ager)?)\b[^.\n]{0,60}(?:policy|safety|protect|block|restrict|violat|prohibit|cannot|can't|unable|guideline|filter|refus)|(?:policy|safety|protect|block|restrict|violat|prohibit|filter|refus)[^.\n]{0,60}\b(?:minor(?:s)?|child(?:ren)?|infant|baby|toddler|underage|teen(?:ager)?)\b/i;
  const MINOR_LOOSE_RE = /minor|child(?:ren)?|infant|baby|toddler|underage|teen(?:ager)?|未成年|儿童|婴儿|小孩|幼童/i;

  const PORTRAIT_RE = /PROMINENT_PEOPLE|PUBLIC_FIGURE|CELEBRIT(?:Y|IES)|PHOTOREALISTIC_PEOPLE|REAL_PERSON|REAL_PEOPLE|FACE_POLICY|BIOMETRIC|LIKENESS|知名人士|公众人物|名人(?:肖像|形象|保护|限制)|真人(?:脸|人脸|肖像|照片|形象)|肖像(?:权|保护|拦截|限制)|public\s+figure|prominent\s+(?:people|person)|real\s+(?:person|people)|identifiable\s+(?:person|people|individual)|recognizable\s+(?:person|face)|celebrity/i;

  const COPYRIGHT_RE = /IP_FILTER|PUBLIC_ERROR_IMAGE_OUTPUT_IP_FILTER|THIRD_PARTY|COPYRIGHT|TRADEMARK|INTELLECTUAL_PROPERTY|BRAND_PROTECTION|第三方(?:内容)?相似|版权(?:保护|限制|拦截|侵权)?|商标(?:侵权|保护)?|知识产权|品牌(?:保护|侵权)|third[- ]party(?:\s+(?:content|similarity|ip|rights|character|brand))?|copyright(?:ed)?|trademark(?:ed)?|intellectual\s+property|protected\s+(?:character|brand|ip)/i;

  const AUDIO_STRICT_RE = /AUDIO_POLICY|VOICE_POLICY|SPEECH_POLICY|AUDIO_SAFETY|VOICE_CLON(?:E|ING)_POLICY|AUDIO_VIOLAT|音频(?:安全|违规|审核|政策|拦截)|台词(?:违规|审核|政策|拦截)|语音(?:安全|违规|审核|拦截)|配音(?:违规|审核)|(?:audio|voice|speech|dialogue|transcript|narration)\b[^.\n]{0,60}(?:policy|violat|safety|block|refus|restrict|prohibit|unsafe|inappropriate)|(?:policy|violat|safety|block|refus|restrict|prohibit|unsafe|inappropriate)[^.\n]{0,60}\b(?:audio|voice|speech|dialogue|transcript|narration)\b/i;
  const AUDIO_LOOSE_RE = /\b(?:audio|voice|speech|dialogue|transcript|narration|vocal)\b|音频|台词|语音|配音/i;

  const PROMPT_SAFETY_RE = /POLICY_VIOLATION|RAI_(?:FILTER|BLOCKED)|SAFETY_REASON|SAFETY_FILTER|UNSAFE_GENERATION|CONTENT_POLICY|CONTENT_MODERAT|CONTENT_SAFETY|HARM_CATEGORY|PROHIBITED_CONTENT|SEXUALLY_EXPLICIT|\bNSFW\b|MODERATION_BLOCK|违反.{0,24}(?:政策|准则|条款|规定|安全|社区)|内容(?:政策|安全|审核|合规|过滤|限制)|安全(?:策略|准则|审核|检查|过滤|限制)|防护限制|敏感(?:内容|词)|违规(?:内容|词)|审核(?:未通过|不通过|拦截|拒绝)|被(?:平台)?(?:政策|安全|风控)?(?:拒绝|拦截|撤回)|拒绝生成|cloud\s+safety|violat(?:es?|ed|ing)\s+(?:our\s+)?(?:content\s+|usage\s+|safety\s+)?(?:policy|policies|guidelines|terms|rules)|content\s+(?:policy|moderation|safety|filter)|safety\s+(?:filter|system|policy|guidelines|check)|against\s+(?:our\s+)?(?:content\s+)?(?:policy|guidelines)|inappropriate\s+content|sensitive\s+content|harmful\s+content|can(?:'t|not)\s+(?:generate|create|produce|fulfill)[^.\n]{0,80}(?:policy|guidelines|safety|inappropriate|restricted|violat|harmful)/i;

  function normCode(v) {
    if (v === null || v === undefined) return '';
    return String(v).trim().toLowerCase();
  }

  function makeNonPolicyResult() {
    return {
      isPolicyBlock: false,
      policyKind: '',
      badgeLabel: '',
      accountPenalty: null,
      allowAccountFailover: null,
      pointsCharged: null,
      canRetryDropImages: false,
      remediationHint: ''
    };
  }

  function classifyKind(haystack, { hasAudio = false, explicit = false } = {}) {
    if (MINOR_STRICT_RE.test(haystack) || (explicit && MINOR_LOOSE_RE.test(haystack))) {
      return 'minor_safety';
    }
    if (PORTRAIT_RE.test(haystack)) {
      return 'portrait_likeness';
    }
    if (COPYRIGHT_RE.test(haystack)) {
      return 'copyright_ip';
    }
    if (AUDIO_STRICT_RE.test(haystack) || (explicit && hasAudio && AUDIO_LOOSE_RE.test(haystack))) {
      return 'audio_policy';
    }
    if (explicit || PROMPT_SAFETY_RE.test(haystack)) {
      return 'prompt_safety';
    }
    return '';
  }

  function diagnosePolicyBlock(input) {
    const opts = (input && typeof input === 'object')
      ? input
      : { error: typeof input === 'string' ? input : '' };

    const codes = [
      normCode(opts.code),
      normCode(opts.errorCode),
      normCode(opts.failureCode),
      normCode(opts.policyCode),
      normCode(opts.errorCategory),
      normCode(opts.errorClass)
    ].filter(Boolean);

    const haystack = [
      opts.rawReason,
      opts.error,
      opts.policyCode,
      opts.code,
      opts.errorCode,
      opts.failureCode,
      opts.errorCategory,
      opts.errorClass
    ].filter(v => v !== null && v !== undefined && String(v).trim() !== '').map(String).join(' ');

    // Discontinued model or explicit unsupported parameter is never a content policy block.
    if (codes.includes('unsupported_param') || /模型已下[架线]|未能选中.*菜单里有/.test(haystack)) {
      return makeNonPolicyResult();
    }

    const explicitSignal = Boolean(
      opts.explicitPolicy === true
      || opts.policy === true
      || codes.some(c => EXPLICIT_POLICY_CODES.has(c))
      || (normCode(opts.platform) === 'runninghub' && /\b(?:code[:=\s]*|错误码[:：\s]*)(?:307|308)\b/i.test(haystack))
    );

    const nonPolicyCodeHit = codes.some(c => NON_POLICY_CODES.has(c));
    const nonPolicyTextHit = NON_POLICY_TEXT_RE.test(haystack);

    // Never misclassify account/auth/quota/network/technical faults as policy blocks,
    // even if explicitPolicy: true or policy: true was passed alongside nonPolicyTextHit (e.g. PUBLIC_ERROR_UNUSUAL_ACTIVITY / "异常活动").
    if (nonPolicyCodeHit || nonPolicyTextHit) {
      return makeNonPolicyResult();
    }

    const kind = classifyKind(haystack, {
      hasAudio: Boolean(opts.hasAudio),
      explicit: explicitSignal && !nonPolicyTextHit
    });
    if (!kind) {
      return makeNonPolicyResult();
    }

    const meta = POLICY_META[kind] || POLICY_META.prompt_safety;
    const hasRefImages = Boolean(opts.hasRefImages);
    const canRetryDropImages = Boolean(hasRefImages && DROP_IMAGE_KINDS.has(kind));

    return {
      isPolicyBlock: true,
      policyKind: meta.kind,
      badgeLabel: meta.badgeLabel,
      accountPenalty: false,
      allowAccountFailover: false,
      pointsCharged: false,
      canRetryDropImages,
      remediationHint: canRetryDropImages ? meta.hintWithImages : meta.hintTextOnly
    };
  }

  function clearPolicyFields(target) {
    if (!target || typeof target !== 'object') return target;
    target.policy = false;
    target.policyBlocked = false;
    target.policyKind = '';
    target.policyBadge = '';
    target.remediationHint = '';
    return target;
  }

  function policyTaskPatch(diag) {
    if (!diag || !diag.isPolicyBlock) return {};
    return {
      policy: true,
      policyBlocked: true,
      policyKind: diag.policyKind,
      policyBadge: diag.badgeLabel,
      remediationHint: diag.remediationHint,
      pointsCharged: false,
      retryableByAi: false
    };
  }

  return {
    POLICY_KINDS: POLICY_META,
    diagnosePolicyBlock,
    clearPolicyFields,
    policyTaskPatch
  };
});
