/* Same-origin RunningHub transport. Auth stays in its Firefox container page.
 * No consumer API key, cookie export, key reset or automatic create retry. */
(root => {
  'use strict';
  const APP = '2121527037570850817';
  const IMAGE_NODES = ['150', '164', '241', '242', '243', '244', '253', '254', '255'];
  const URL_APP = 'https://www.runninghub.ai/runow/home?mode=video&model=grp_5947bf0b6892';
  const URL_COMFY = `https://www.runninghub.ai/ai-detail/${APP}`;
  const QC_H3 = {
    groupKey: 'grp_5947bf0b6892',
    fallbackGroupKey: 'grp_accab2bb26ef',
    multi: { bindingId: '2083002667300921345', skuId: '2133100000000504201', name: 'Minimax H3-RH Enhanced 多模态参考' },
    i2v: { bindingId: '2082876967445176321', skuId: '2133100000000504203', name: 'Minimax H3-RH Enhanced 图生视频' },
    t2v: { bindingId: '2082877522762637313', skuId: '2133100000000504202', name: 'Minimax H3-RH Enhanced 文生视频' }
  };
  function pickOption(field, preferred) {
    const rawOpts = Array.isArray(field?.options) ? field.options : [];
    const opts = rawOpts.map(o => ({
      value: String(o?.value ?? o ?? '').trim(),
      label: String(o?.label ?? o?.name ?? o?.value ?? o ?? '').trim()
    })).filter(o => o.value);
    if (!opts.length) return preferred;
    const pref = String(preferred || '').trim().toLowerCase();
    if (pref) {
      const exactVal = opts.find(o => o.value.toLowerCase() === pref);
      if (exactVal) return exactVal.value;
      const exactLbl = opts.find(o => o.label.toLowerCase() === pref);
      if (exactLbl) return exactLbl.value;
      const prefixHit = opts.find(o => o.value.toLowerCase().startsWith(pref) || o.label.toLowerCase().startsWith(pref));
      if (prefixHit) return prefixHit.value;
      const inclHit = opts.find(o => o.label.toLowerCase().includes(pref) || o.value.toLowerCase().includes(pref));
      if (inclHit) return inclHit.value;
    }
    const def = field?.defaultValue != null ? String(field.defaultValue).trim() : '';
    if (def && opts.some(o => o.value === def)) return def;
    return opts[opts.length - 1]?.value || opts[0].value;
  }
  function qcCreateRequest(d, imageUrls = [], audioUrls = [], prompt = '', liveModel = null) {
    const imgs = (Array.isArray(imageUrls) ? imageUrls : []).filter(Boolean).slice(0, 9);
    const auds = (Array.isArray(audioUrls) ? audioUrls : []).filter(Boolean).slice(0, 3);
    const isMulti = imgs.length > 0 || auds.length > 0;
    const preset = isMulti ? QC_H3.multi : QC_H3.t2v;
    const bindingId = String(liveModel?.bindingId || preset.bindingId);
    const skuId = String(liveModel?.skuId || preset.skuId);
    const fields = Array.isArray(liveModel?.fields) ? liveModel.fields : [];
    const keyOf = f => String(f?.mappedApiParamKey || f?.fieldKey || '').trim();
    const findField = re => fields.find(f => re.test(keyOf(f)));
    const resField = findField(/^resolution$/i);
    const durField = findField(/^duration$/i);
    const ratioField = findField(/^(ratio|aspectRatio|aspect_ratio)$/i);
    const imgField = findField(/^(imageUrls|images|refImages)$/i);
    const audField = findField(/^(audioUrls|audios|driveAudio)$/i);

    // 分辨率统一固定锁定 1080p，不向用户开放降级选择
    const resolution = resField ? pickOption(resField, '1080p') : '1080p';
    const durNum = Math.min(15, Math.max(5, Math.round(Number(d?.duration) || Number(durField?.defaultValue) || 10)));
    const duration = durField ? pickOption(durField, String(durNum)) : String(durNum);
    const rawRatio = String(d?.aspect || d?.ratio || ratioField?.defaultValue || '9:16').trim() || '9:16';
    const ratio = ratioField ? pickOption(ratioField, rawRatio) : rawRatio;

    const params = {
      prompt: String(prompt || ''),
      [keyOf(resField) || 'resolution']: resolution,
      [keyOf(durField) || 'duration']: duration,
      [keyOf(ratioField) || 'ratio']: ratio
    };
    if (isMulti) {
      if (imgs.length) {
        const refImgFields = fields.filter(f => /^refImage\d+$/i.test(keyOf(f)));
        if (refImgFields.length) {
          imgs.forEach((url, idx) => {
            const targetKey = keyOf(refImgFields[idx]) || `refImage${idx + 1}`;
            params[targetKey] = url;
          });
        } else {
          params[keyOf(imgField) || 'imageUrls'] = imgs;
        }
      }
      if (auds.length) {
        const ak = keyOf(audField) || 'audioUrls';
        params[ak] = audField?.multipleInputs === false ? auds[0] : auds;
      }
    }
    // 自动补齐模型定义中的其他必填字段（如 Minimax H3-RH Enhanced 的 audioMode 等），避免 code 4436 缺参
    for (const f of fields) {
      const k = keyOf(f);
      if (!k || params[k] !== undefined) continue;
      if (!f.required) continue;
      if (f.fieldType === 'IMAGE' || f.fieldType === 'VIDEO' || f.fieldType === 'AUDIO') continue;
      if (f.defaultValue !== undefined && f.defaultValue !== null && String(f.defaultValue) !== '') {
        params[k] = String(f.defaultValue);
      } else if (Array.isArray(f.options) && f.options.length) {
        const firstVal = String(f.options[0]?.value ?? f.options[0] ?? '').trim();
        if (firstVal) params[k] = firstVal;
      }
    }
    return {
      categoryId: 'VIDEO',
      bindingId,
      skuId,
      generateCount: 1,
      clientRequestId: (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : ('qc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10)),
      params
    };
  }
  // 各功能对应的 RunningHub 应用（节点以应用页面的 inputNodes 为准，2026-11-17 实查并支持 /api/webapp/detail 动态自适应）
  const APPS = { multi: APP, mv: '2121528882910674946', inf: '2121529985767948290' };
  const appOf = module => APPS[module] || '';
  // Inf数字人（2121529985767948290）：180 图片 / 6 音频 / 114 生成词
  function infInputs(image, audio, prompt) {
    const field = (nodeId, nodeName, fieldName, fieldValue, description) => ({ nodeId, nodeName, fieldName, fieldValue, description });
    return [field('180', 'LoadImage', 'image', image || '', '图片'),
      field('6', 'LoadAudio', 'audio', audio || '', '音频'),
      field('114', 'WanVideoTextEncode', 'positive_prompt', prompt || '', '生成词')];
  }
  // H3多参考（2121527037570850817）：150/164/241..244/253..255 图片1~9 / 247 生成词(JjkText.text) / 115 比例与分辨率 / 132 时长
  function inputs(d, uploaded, prompt) {
    const field = (nodeId, nodeName, fieldName, fieldValue, description) => ({ nodeId, nodeName, fieldName, fieldValue, description });
    return [field('247', 'JjkText', 'text', prompt, '生成词'),
      ...IMAGE_NODES.map((id, i) => field(id, 'LoadImage', 'image', uploaded[i] || '', `图片${i + 1}`)),
      field('115', 'ResolutionSelector', 'megapixels', Number(d.res), '分辨率'),
      field('132', 'PrimitiveFloat', 'value', Number(d.duration), '时长'),
      field('115', 'ResolutionSelector', 'aspect_ratio', ASPECT_LABEL[d.aspect] || ASPECT_LABEL['9:16'], '比例')];
  }
  // 动态节点自适应：若上游应用作者重新保存工作流导致 nodeId 或节点类名变更，按实时 /api/webapp/detail 的 inputNodes 自动对齐
  function adaptInputs(module, staticInputs, liveNodes, vals) {
    if (!Array.isArray(liveNodes) || !liveNodes.length || !vals) return staticInputs;
    const uploaded = vals.uploaded || [];
    const aspectStr = ASPECT_LABEL[vals.aspect] || ASPECT_LABEL['9:16'];
    const imgNodes = liveNodes.filter(n => n && (n.fieldType === 'IMAGE' || n.nodeName === 'LoadImage' || n.fieldName === 'image'));
    let imgCursor = 0;
    const mapped = [];
    for (const n of liveNodes) {
      if (!n || !n.nodeId || !n.fieldName) continue;
      const desc = String(n.description || n.descriptionCn || '').trim();
      let val = undefined;
      if (n.fieldType === 'IMAGE' || n.nodeName === 'LoadImage' || n.fieldName === 'image') {
        const mSlot = desc.match(/(?:图片|图|image|pic|slot|ref)[_\s#-]*(\d+)|^(\d+)$/i);
        const slot = mSlot ? Math.max(0, Number(mSlot[1] || mSlot[2]) - 1) : imgCursor;
        imgCursor++;
        val = uploaded[slot] || '';
      } else if (n.fieldType === 'AUDIO' || n.nodeName === 'LoadAudio' || n.fieldName === 'audio') {
        val = vals.audio || '';
      } else if (n.fieldName === 'aspect_ratio' || /比例|aspect/i.test(desc)) {
        val = aspectStr;
      } else if (n.fieldName === 'megapixels' || /分辨率|megapixel/i.test(desc)) {
        val = Number(vals.res);
      } else if (n.fieldName === 'start_index' || /起点|起始|start/i.test(desc)) {
        val = Number(vals.start) || 0;
      } else if (n.fieldName === 'duration' || /时长|长度|duration/i.test(desc)) {
        val = Number(vals.duration);
      } else if (n.fieldType === 'STRING' || n.fieldName === 'positive_prompt' || n.nodeName === 'JjkText' || n.nodeName === 'PrimitiveStringMultiline' || /生成词|提示词|prompt/i.test(desc)) {
        val = vals.prompt ?? '';
      }
      if (val === undefined) {
        const fb = (staticInputs || []).find(s => String(s.nodeId) === String(n.nodeId) && s.fieldName === n.fieldName);
        val = fb ? fb.fieldValue : n.fieldValue;
      }
      mapped.push({
        nodeId: String(n.nodeId),
        nodeName: n.nodeName || '',
        fieldName: n.fieldName,
        fieldValue: val,
        description: desc || n.fieldName
      });
    }
    return (mapped.length && (!uploaded.some(Boolean) || imgNodes.length > 0)) ? mapped : staticInputs;
  }
  // Serialized into a trusted RunningHub top frame, never exposed as a page message listener.
  // IMPORTANT: Every helper/constant referenced inside pageRequest MUST live inside pageRequest (because pageRequest.toString() is injected standalone).
  async function pageRequest(arg) {
    const CODE_MSG = {
      301: '工作流参数或节点已变更（PARAMS_INVALID）',
      307: '生成词包含敏感词，被平台拦截',
      308: '图片或生成词未通过平台内容审核',
      403: 'RunningHub 鉴权被拒或登录失效，请重新登录该账号',
      412: 'RunningHub 登录已过期，请重新登录该账号',
      414: '该账号积分不足以运行当前工作流（TASK_CREATE_FAILED_BY_NOT_ENOUGH_POWER_VALUE）',
      423: '该账号无权使用当前算力模式（如 Plus 高显存或会员专属队列需会员权限）',
      424: '该账号远端并发任务已达上限',
      433: '该账号积分或第三方钱包余额不足',
      460: '工作流模型需要激活，请先在网页端运行一次激活',
      461: '工作流模型需要激活，请先在网页端运行一次激活',
      4430: '提交过于频繁，触发平台限流，请稍后重试',
      4436: '缺少必填工作流参数',
      4437: '计费校验未通过',
      4438: '该账号积分或钱包余额不足'
    };
    if (location.origin !== 'https://www.runninghub.ai') return { error: '请先打开 RunningHub 网页', rejected: true };
    const routes = {
      balance: '/uc/getUserInfo',
      detail: '/api/webapp/detail',
      upload: '/upload/image',
      create: '/task/webapp/create',
      list: '/task/list',
      history: '/api/output/v2/history',
      cancel: '/task/cancel',
      failedReason: '/task/failedReason',
      qcModels: '/qc-service/api/qc/v2/models',
      qcPrepare: '/qc-service/task/quick-creation/prepare',
      qcCommit: '/qc-service/task/quick-creation/commit',
      qcBatchStatus: '/qc-service/task/quick-creation/batchStatus',
      qcList: '/qc-service/task/quick-creation/list',
      qcUpload: '/api/storage/getCredentials'
    };
    if (!routes[arg.action]) return { error: '未知网页操作', rejected: true };
    const ck = k => { const m = (document.cookie || '').match(new RegExp('(?:^|;\\s*)' + k + '=([^;]+)')); return m ? decodeURIComponent(m[1]) : ''; };
    // 与 RunningHub 前端拦截器保持一致：优先取最新 Cookie 中的 Rh-Accesstoken，避免跨标签重新登录后读到旧 localStorage
    const readAuthKey = k => localStorage.getItem(k) || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(k) : '') || ck(k);
    const readTok = () => ck('Rh-Accesstoken') || localStorage.getItem('Rh-Accesstoken') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('Rh-Accesstoken') : '') || '';
    const realm = window.wrappedJSObject || window;
    const F = realm.fetch.bind(realm);
    async function tryRefreshToken() {
      const ref = ck('Rh-Refreshtoken') || localStorage.getItem('Rh-Refreshtoken');
      if (!ref) return '';
      try {
        const o = { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ref, client: 'WEB', 'X-RH-Lang': 'zh-CN', 'User-Language': 'zh_CN' }, body: '{}', credentials: 'include' };
        const r = await F('/uc/token/refresh', typeof cloneInto === 'function' ? cloneInto(o, realm) : o);
        const j = await r.json().catch(() => null);
        const nt = j && Number(j.code) === 0 && (j.data?.access_token || j.data?.accessToken || (typeof j.data === 'string' ? j.data : ''));
        if (nt) { try { localStorage.setItem('Rh-Accesstoken', nt); } catch (_) {} return nt; }
      } catch (_) {}
      return '';
    }
    let tok = readTok();
    if (!tok && arg.action !== 'detail') {
      // 等待 SPA 水合写入 Rh-Accesstoken（最多 3 秒），仍无时尝试刷新令牌
      const deadline = Date.now() + 3000;
      while (!tok && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 250));
        tok = readTok();
      }
      if (!tok) tok = await tryRefreshToken();
    }
    if (tok && localStorage.getItem('Rh-Accesstoken') !== tok) { try { localStorage.setItem('Rh-Accesstoken', tok); } catch (_) {} }
    for (const k of ['Rh-Comfy-Auth', 'Rh-Identify']) {
      const cv = ck(k) || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(k) : '');
      if (!localStorage.getItem(k) && cv) { try { localStorage.setItem(k, cv); } catch (_) {} }
    }
    const teamId = localStorage.getItem('currentTeamId');
    const teamHdr = (teamId && teamId !== '0' && teamId !== 'null') ? { 'X-Team-Id': teamId } : {};
    // Diagnostics only: which login items exist (yes/no), never their values.
    const env = `页面 ${location.pathname}；Accesstoken:${tok ? '有' : '无'} Comfy-Auth:${readAuthKey('Rh-Comfy-Auth') ? '有' : '无'} Identify:${readAuthKey('Rh-Identify') ? '有' : '无'}`;
    if (!tok && arg.action !== 'detail') return { error: 'RunningHub 未登录，请在这个账号的网页中登录', code: 412, rejected: true, env };
    // 余额：和网页右上角一致。旧计费（OLD）看 getUserInfo.totalCoin，新计费（NEW）看 point/summary.balancePoint；另记钱包余额。
    // 读用户信息这一步同时会领取当天（北京时间 0 点后）的登录赠送积分。
    if (arg.action === 'balance') {
      try {
        let uid = '';
        try { const b64 = tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); uid = String(JSON.parse(atob(b64 + '='.repeat((4 - b64.length % 4) % 4))).sub || ''); } catch (_) {}
        const post = async (p, b, curTok) => {
          const H = Object.assign({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + curTok, client: 'WEB', 'X-RH-Lang': 'zh-CN', 'User-Language': 'zh_CN' }, teamHdr);
          const ac = new realm.AbortController();
          const tid = setTimeout(() => ac.abort(), 15000);
          try {
            const o = { method: 'POST', headers: H, credentials: 'include' };
            const opt = typeof cloneInto === 'function' ? cloneInto(o, realm) : o;
            opt.body = JSON.stringify(b || {});
            opt.signal = ac.signal;
            const r = await F(p, opt);
            return r.json();
          } finally {
            clearTimeout(tid);
          }
        };
        const n = v => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
        let points = null, wallet = null, billing = '', tries = 0;
        for (; tries < 3; tries++) {
          if (tries) await new Promise(r => setTimeout(r, 2000));
          let [u, s] = await Promise.all([post('/uc/getUserInfo', uid ? { userId: uid } : {}, tok), post('/uc/point/summary', {}, tok)]);
          if ((Number(u?.code) === 412 || Number(s?.code) === 412) && tries === 0) {
            const nt = await tryRefreshToken();
            if (nt) {
              tok = nt;
              [u, s] = await Promise.all([post('/uc/getUserInfo', uid ? { userId: uid } : {}, tok), post('/uc/point/summary', {}, tok)]);
            }
          }
          if (Number(u?.code) === 412 || (Number(u?.code) !== 0 && Number(s?.code) === 412)) return { error: 'RunningHub 登录已过期，请重新登录该账号', code: 412, rejected: true, env };
          billing = String(s?.data?.billingVersion || '');
          const coin = n(u?.data?.totalCoin), pts = n(s?.data?.balancePoint);
          points = billing === 'NEW' ? (pts ?? coin) : (coin ?? pts);
          wallet = n(u?.data?.walletInfo?.balance);
          const justGifted = !!u?.data?.loginCoinTriggered;
          if (!((points != null && points <= 0 && !(wallet > 0)) || (justGifted && tries === 0))) break;
        }
        return { data: { points, wallet, billing }, trace: `${env}；余额 ${points}（${billing || '未知计费'}，读 ${Math.min(tries + 1, 3)} 次）` };
      } catch (e) { return { error: '读取积分失败：' + String(e && e.message || e).slice(0, 120), rejected: true, env }; }
    }
    if (arg.action === 'qcUpload') {
      // ai-generator (qc-service) S3/OSS direct upload using /api/storage/getCredentials (scene: "qc") + AWS SigV4 PUT
      try {
        const toHex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
        const sha256Hex = async data => {
          const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
          return toHex(await crypto.subtle.digest('SHA-256', bytes));
        };
        const hmac = async (key, msg) => {
          const kBytes = typeof key === 'string' ? new TextEncoder().encode(key) : key;
          const ck2 = await crypto.subtle.importKey('raw', kBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          return new Uint8Array(await crypto.subtle.sign('HMAC', ck2, new TextEncoder().encode(msg)));
        };
        const getCreds = async curTok => {
          const H = Object.assign({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + curTok, client: 'WEB', 'X-RH-Lang': 'zh-CN', 'User-Language': 'zh_CN' }, teamHdr);
          const o = { method: 'POST', headers: H, credentials: 'include', body: JSON.stringify({ scene: 'qc' }) };
          const r = await F('/api/storage/getCredentials', typeof cloneInto === 'function' ? cloneInto(o, realm) : o);
          return r.json();
        };
        let cr = await getCreds(tok);
        if (Number(cr?.code) === 412) {
          const nt = await tryRefreshToken();
          if (nt) { tok = nt; cr = await getCreds(tok); }
        }
        if (Number(cr?.code) !== 0 || !cr?.data?.accessKey || !cr?.data?.bucket) {
          return { error: `获取 RunningHub 存储凭证失败（code ${cr?.code ?? '未知'}）`, code: cr?.code, rejected: true, env };
        }
        const c = cr.data;
        const rawBytes = Uint8Array.from(atob(arg.file.data), ch => ch.charCodeAt(0));
        const ext = (String(arg.file.name || '').match(/(\.[a-zA-Z0-9]+)$/) || [, '.png'])[1].toLowerCase();
        const nowD = new Date();
        const pad2 = x => String(x).padStart(2, '0');
        const dateStamp = `${nowD.getUTCFullYear()}${pad2(nowD.getUTCMonth() + 1)}${pad2(nowD.getUTCDate())}`;
        const amzDate = `${dateStamp}T${pad2(nowD.getUTCHours())}${pad2(nowD.getUTCMinutes())}${pad2(nowD.getUTCSeconds())}Z`;
        const payloadHash = await sha256Hex(rawBytes);
        let jwtUser = '';
        try {
          const b64 = tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
          const parsed = JSON.parse(atob(b64 + '='.repeat((4 - b64.length % 4) % 4)));
          if (typeof parsed?.username === 'string') jwtUser = parsed.username;
        } catch (_) {}
        const keyPrefix = jwtUser ? `${jwtUser}/uploads` : 'uploads';
        const key = `${keyPrefix}/${payloadHash}${ext}`;
        const ep = String(c.endpoint || '').replace(/\/+$/, '');
        const epUrl = new URL(ep.startsWith('http') ? ep : ('https://' + ep));
        const isPathStyle = c.type === 'minio' || epUrl.hostname.includes(c.bucket);
        const host = isPathStyle ? epUrl.host : `${c.bucket}.${epUrl.host}`;
        const canonicalUri = isPathStyle ? `/${c.bucket}/${key}` : `/${key}`;
        const putUrl = `${epUrl.protocol}//${host}${canonicalUri}`;
        const contentType = arg.file.type || 'application/octet-stream';
        const region = c.region || 'us-east-1';
        const signedHdrs = c.sessionToken
          ? 'content-type;host;x-amz-acl;x-amz-content-sha256;x-amz-date;x-amz-security-token'
          : 'content-type;host;x-amz-acl;x-amz-content-sha256;x-amz-date';
        const canonicalHdrs =
          `content-type:${contentType}\nhost:${host}\nx-amz-acl:public-read\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n` +
          (c.sessionToken ? `x-amz-security-token:${c.sessionToken}\n` : '');
        const canonicalReq = `PUT\n${canonicalUri}\n\n${canonicalHdrs}\n${signedHdrs}\n${payloadHash}`;
        const scope = `${dateStamp}/${region}/s3/aws4_request`;
        const strToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${await sha256Hex(canonicalReq)}`;
        const kDate = await hmac('AWS4' + c.secretKey, dateStamp);
        const kRegion = await hmac(kDate, region);
        const kService = await hmac(kRegion, 's3');
        const kSigning = await hmac(kService, 'aws4_request');
        const sig = toHex(await hmac(kSigning, strToSign));
        const putHeaders = {
          'Content-Type': contentType,
          'x-amz-acl': 'public-read',
          'x-amz-content-sha256': payloadHash,
          'x-amz-date': amzDate,
          Authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKey}/${scope}, SignedHeaders=${signedHdrs}, Signature=${sig}`
        };
        if (c.sessionToken) putHeaders['x-amz-security-token'] = c.sessionToken;
        const putOpts = { method: 'PUT', headers: putHeaders, credentials: 'omit' };
        const clonedPut = typeof cloneInto === 'function' ? cloneInto(putOpts, realm) : putOpts;
        clonedPut.body = typeof cloneInto === 'function' ? cloneInto(rawBytes, realm) : rawBytes;
        const putRes = await F(putUrl, clonedPut);
        if (!putRes.ok) {
          const errTxt = await putRes.text().catch(() => '');
          return { error: `上传到 RunningHub 存储失败（HTTP ${putRes.status}）${errTxt.slice(0, 120)}`, rejected: true, env };
        }
        const finalUrl = c.cdnDomain ? `https://${String(c.cdnDomain).replace(/^https?:\/\//, '').replace(/\/+$/, '')}/${key}` : putUrl;
        return { data: { url: finalUrl, key }, trace: `qcUpload 成功 -> ${finalUrl}` };
      } catch (e) {
        return { error: 'qcUpload 异常：' + String(e && e.message || e).slice(0, 160), rejected: true, env };
      }
    }
    const controller = new realm.AbortController();
    const timer = setTimeout(() => controller.abort(), arg.action === 'upload' ? 300000 : 90000);
    let path = routes[arg.action];
    let fetchSent = false;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const headers = Object.assign({ client: 'WEB', 'X-RH-Lang': 'zh-CN', 'User-Language': 'zh_CN' }, teamHdr);
        if (tok) headers.Authorization = 'Bearer ' + tok;
        let body;
        path = routes[arg.action];
        if (arg.action === 'upload') {
          const bytes = Uint8Array.from(atob(arg.file.data), c => c.charCodeAt(0));
          body = new realm.FormData();
          const chunks = typeof cloneInto === 'function' ? cloneInto([bytes], realm) : [bytes];
          const blobOptions = typeof cloneInto === 'function' ? cloneInto({ type: arg.file.type }, realm) : { type: arg.file.type };
          body.append('image', new realm.Blob(chunks, blobOptions), arg.file.name);
          const q = new URLSearchParams();
          for (const key of ['Rh-Comfy-Auth', 'Rh-Identify']) { const value = readAuthKey(key); if (value) { q.set(key, value); headers[key] = value; } }
          if (q.size) path += '?' + q.toString();
        } else {
          headers['Content-Type'] = 'application/json';
          const payload = Object.assign({}, arg.body || {});
          if (arg.action === 'create') {
            let clientId = sessionStorage.getItem('clientIdGlobal');
            if (!clientId) { clientId = crypto.randomUUID(); sessionStorage.setItem('clientIdGlobal', clientId); }
            payload.clientId = clientId;
            if (payload.usePersonalQueue === undefined) payload.usePersonalQueue = false;
          }
          body = JSON.stringify(payload);
        }
        const opts = { method: 'POST', headers, credentials: 'include', redirect: 'error' };
        const options = typeof cloneInto === 'function' ? cloneInto(opts, realm) : opts;
        options.body = body; options.signal = controller.signal;
        fetchSent = true;
        const res = await F(path, options);
        // Task identifiers exceed JS's safe integer range. Preserve digit strings before parsing.
        const text = await res.text();
        const redact = s => String(s || '').replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED]').replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]').replace(/("(?:access_?token|refresh_?token|apiKey|secretKey|sessionToken)"\s*:\s*")[^"]+"/gi, '$1[REDACTED]"');
        const safeText = redact(text);
        const trace = `${env}；${path.split('?')[0]} → HTTP ${res.status}；返回：${safeText.slice(0, 400)}`;
        let j;
        try { j = JSON.parse(text.replace(/("(?:taskId|id|fromId|prompt_id)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"')); }
        catch (_) { return { error: `RunningHub 返回非 JSON（HTTP ${res.status}）`, rejected: res.status >= 400 && res.status < 500, trace }; }
        // Auto-refresh token once on 412 / 401 (412/401 is an explicit pre-execution auth rejection).
        if ((Number(j?.code) === 412 || res.status === 401) && attempt === 0) {
          const nt = await tryRefreshToken();
          if (nt) { tok = nt; fetchSent = false; continue; }
        }
        // The site's own upload call uses directReturn: the body has no code, only data {name, subfolder, is_zip, extracted_folder}.
        if (arg.action === 'upload' && res.ok) {
          const d = j && j.data && typeof j.data === 'object' ? j.data : j;
          if (d && (d.name || d.extracted_folder) && (j.code === undefined || j.code === null || Number(j.code) === 0 || Number(j.code) === 200)) return { data: d, trace };
        }
        if (!res.ok || Number(j.code) !== 0) {
          const codeNum = j?.code !== undefined && j?.code !== null ? Number(j.code) : undefined;
          const friendly = codeNum != null && CODE_MSG[codeNum] ? CODE_MSG[codeNum] : '';
          const rawMsg = String((j && (j.msg || j.message || j.error)) || '').slice(0, 120);
          const detail = [friendly, rawMsg && rawMsg !== friendly ? rawMsg : ''].filter(Boolean).join('：');
          const sample = detail ? '' : '；返回：' + safeText.slice(0, 160);
          return { error: `RunningHub 拒绝请求（${arg.action}，HTTP ${res.status}，code ${j.code ?? '未知'}${detail ? '，' + detail : ''}${sample}）`, code: j.code, rejected: true, trace };
        }
        return { data: j.data, trace };
      }
      return { error: 'RunningHub 登录已失效（412）', code: 412, rejected: true, env };
    } catch (e) {
      if (!fetchSent) return { error: 'RunningHub 提交前参数准备异常：' + String(e && e.message || e).slice(0, 160), rejected: true, trace: env };
      return { error: 'RunningHub 网页请求超时或连接中断，提交结果可能尚未返回', trace: `${env}；${path.split('?')[0]} 异常：${String(e && e.message || e).slice(0, 200)}` };
    }
    finally { clearTimeout(timer); }
  }
  function createTransport(api, log = () => {}) {
    const opening = new Map();
    const workerTabIds = new Set();
    const openingTabIds = new Set();
    const inUseCounts = new Map();
    const isTabBusy = id => openingTabIds.has(id) || (inUseCounts.get(id) || 0) > 0 || Boolean(root.BAMRhLoginBusyTab?.(id));
    root.BAMRhBusyTab = isTabBusy;

    if (api.tabs?.onRemoved?.addListener) {
      api.tabs.onRemoved.addListener(id => {
        workerTabIds.delete(id);
        openingTabIds.delete(id);
        inUseCounts.delete(id);
      });
    }
    if (api.tabs?.onActivated?.addListener) {
      api.tabs.onActivated.addListener(({ tabId }) => {
        if (!isTabBusy(tabId)) workerTabIds.delete(tabId);
      });
    }

    const isRhUrl = u => /^https?:\/\/([a-z0-9-]+\.)*runninghub\.ai(\/|$)/i.test(String(u || ''));
    const isComfyUrl = u => /^https:\/\/www\.runninghub\.ai\/(?:[a-z]{2}(?:-[a-z]{2})\/)?ai-detail\//i.test(String(u || ''));
    const isNetErrorTab = t => Boolean(t && (
      /^(about:neterror|about:certerror|about:blocked)/i.test(String(t.url || '')) ||
      /页面加载出错|找不到服务器|连接超时|无法连接|安全连接失败|Problem loading page|Server Not Found|Unable to connect|The connection has timed out|Secure Connection Failed/i.test(String(t.title || ''))
    ));
    const isOtherPlatformBusyTab = id => Boolean(
      root.BAMFlowBusyTab?.(id) ||
      root.BAMFlowWorkerTabs?.has?.(id) ||
      root.BAMNbBusyTab?.(id) ||
      root.BAMGptBusyTab?.(id) ||
      root.BAMDreaminaBusyTab?.(id) ||
      root.BAMRhLoginBusyTab?.(id)
    );

    async function isWorkerTab(t) {
      if (!t || t.id == null) return false;
      if (workerTabIds.has(t.id)) return true;
      const v = await api.sessions?.getTabValue?.(t.id, 'bamWorker').catch(() => null);
      if (v) {
        if (isRhUrl(t.url)) workerTabIds.add(t.id);
        return true;
      }
      return false;
    }

    async function safeRemoveWorkerTab(id) {
      if (id == null || isTabBusy(id) || isOtherPlatformBusyTab(id) || !api.tabs?.remove) return false;
      const cur = api.tabs.get ? await api.tabs.get(id).catch(() => null) : { id, active: false, pinned: false };
      if (!cur) { workerTabIds.delete(id); return false; }
      if (cur.active || cur.pinned) return false;
      workerTabIds.delete(id);
      await api.tabs.remove(id).catch(() => {});
      return true;
    }

    async function tab(account, needComfy = false, skipIds = null) {
      const tabs = await api.tabs.query({ cookieStoreId: account });
      const matchesTarget = t => needComfy ? isComfyUrl(t.url) : isRhUrl(t.url);
      const usable = tabs.filter(t =>
        matchesTarget(t) &&
        !isNetErrorTab(t) &&
        (!skipIds || !skipIds.has(t.id)) &&
        (t.status == null || t.status === 'complete')
      );
      const old = usable.find(t => workerTabIds.has(t.id)) || usable[0];
      if (old) return old;

      const openKey = `${account}:${needComfy ? 'comfy' : 'qc'}`;
      if (opening.has(openKey)) return opening.get(openKey);
      const targetUrl = needComfy ? URL_COMFY : URL_APP;
      const p = (async () => {
        let t = null;
        for (const cand of tabs) {
          if (cand.pinned || cand.active || isTabBusy(cand.id) || isOtherPlatformBusyTab(cand.id)) continue;
          if (!isRhUrl(cand.url) && !workerTabIds.has(cand.id)) continue;
          if (await isWorkerTab(cand)) { t = cand; break; }
        }
        if (t && api.tabs.update) {
          openingTabIds.add(t.id);
          workerTabIds.add(t.id);
          await api.tabs.update(t.id, { url: targetUrl }).catch(() => { t = null; });
        } else {
          t = null;
        }
        if (!t) {
          t = await api.tabs.create({ url: targetUrl, cookieStoreId: account, active: false });
          openingTabIds.add(t.id);
          workerTabIds.add(t.id);
        }
        if (api.sessions?.setTabValue) api.sessions.setTabValue(t.id, 'bamWorker', '1').catch(() => {});
        if (api.tabs.hide) api.tabs.hide([t.id]).catch(() => {});
        Promise.resolve(api.tabs.update?.(t.id, { autoDiscardable: false })).catch(() => {});
        try {
          let sawNetError = 0;
          for (let n = 0; n < 45; n++) {
            const current = await api.tabs.get(t.id).catch(() => null);
            if (!current) throw Object.assign(Error('Invalid tab ID: RunningHub 网页在打开过程中被关闭'), { rejected: true });
            if ((current.status == null || current.status === 'complete') && isNetErrorTab(current)) {
              sawNetError++;
              if (sawNetError >= 2) {
                throw Object.assign(Error('无法连接 RunningHub 服务器（www.runninghub.ai 页面加载出错，请检查网络或代理）'), { rejected: true });
              }
            } else if ((current.status == null || current.status === 'complete') && isRhUrl(current.url)) {
              return current;
            }
            await new Promise(r => setTimeout(r, 1000));
          }
          throw Object.assign(Error('RunningHub 页面加载超时，请检查网络或打开账号完成登录'), { rejected: true });
        } catch (err) {
          openingTabIds.delete(t.id);
          await safeRemoveWorkerTab(t.id);
          throw err;
        } finally {
          if (t?.id != null) openingTabIds.delete(t.id);
        }
      })().finally(() => opening.delete(openKey));
      opening.set(openKey, p); return p;
    }
    // "Invalid tab ID" / "Missing host permission for the tab" (Firefox about:neterror):
    // the request never reached the page, so clean up broken worker tabs and retry once safely without double-submit risk.
    const gone = e => /invalid tab id|no tab with id|tab .*(closed|not found)|could not establish connection/i.test(String(e && e.message || e));
    const hostPerm = e => /missing host permission|host permission for the tab|about:neterror|error page/i.test(String(e && e.message || e));
    const COMFY_ACTIONS = new Set(['upload', 'create', 'detail', 'list', 'history', 'cancel']);
    async function request(account, action, body, file) {
      const size = file ? `，文件 ${file.name} ${file.type} ${Math.round(file.data.length * 0.75 / 1024)}KB` : '';
      const needComfy = COMFY_ACTIONS.has(action);
      const skipIds = new Set();
      let result, t;
      for (let round = 0; ; round++) {
        try {
          t = await tab(account, needComfy, skipIds);
          inUseCounts.set(t.id, (inUseCounts.get(t.id) || 0) + 1);
          const execTimeoutMs = action === 'upload' ? 320000 : 105000;
          let execTimer = null;
          try {
            [result] = await Promise.race([
              api.tabs.executeScript(t.id, { code: `(${pageRequest.toString()})(${JSON.stringify({ action, body, file })})`, frameId: 0, runAt: 'document_end' }),
              new Promise((_, rej) => { execTimer = setTimeout(() => rej(Error(`RunningHub 页面响应超时 (${Math.round(execTimeoutMs / 1000)}s)`)), execTimeoutMs); })
            ]).finally(() => { if (execTimer) clearTimeout(execTimer); });
          } finally {
            const left = (inUseCounts.get(t.id) || 1) - 1;
            if (left <= 0) inUseCounts.delete(t.id);
            else inUseCounts.set(t.id, left);
          }
          break;
        } catch (e) {
          log('warn', `${action}${size}：没能在账号网页里执行 ${String(e && e.message || e).slice(0, 200)}${t ? '（标签 ' + t.url + '）' : ''}`);
          if (hostPerm(e)) {
            if (t?.id != null) {
              skipIds.add(t.id);
              if (await isWorkerTab(t)) await safeRemoveWorkerTab(t.id);
            }
            if (round < 1) { await new Promise(r => setTimeout(r, 800)); continue; }
            throw Object.assign(Error('无法连接 RunningHub 服务器（www.runninghub.ai 页面加载出错，请检查网络或代理）'), { rejected: true });
          }
          if (gone(e) && round < 1) { await new Promise(r => setTimeout(r, 800)); continue; }
          if (gone(e)) throw Object.assign(Error('这个账号的 RunningHub 网页被关闭了，没能发送请求（没有提交）'), { rejected: true });
          throw e;
        }
      }
      log(result && !result.error ? 'info' : 'warn', `${action}${size}：${result ? (result.error ? result.error + '；' : '成功；') + (result.trace || result.env || '') : '网页没有返回结果'}`);
      if (!result || result.error) throw Object.assign(Error(result?.error || '网页没有返回结果'), { code: result?.code, rejected: !!result?.rejected });
      return result.data;
    }
    async function close(account) {
      if (!account || !api.tabs?.query || !api.tabs?.remove) return;
      try {
        const tabs = await api.tabs.query({ cookieStoreId: account }).catch(() => []);
        const ids = [];
        for (const t of tabs) {
          if (!t || t.pinned || t.active || isTabBusy(t.id) || isOtherPlatformBusyTab(t.id)) continue;
          if (!isRhUrl(t.url) && !workerTabIds.has(t.id)) continue;
          if (await isWorkerTab(t)) ids.push(t.id); // 只关插件自己开的、不在前台的 RunningHub 工作网页；用户自己开的或正在看的不动
        }
        if (ids.length) {
          for (const id of ids) workerTabIds.delete(id);
          await api.tabs.remove(ids).catch(() => {});
        }
      } catch (_) {}
    }
    async function closeIdle(keepAccounts = new Set()) {
      if (!api.tabs?.query || !api.tabs?.remove) return;
      try {
        const tabs = await api.tabs.query({}).catch(() => []);
        const keptPerAcct = new Map();
        const ids = [];
        for (const t of tabs) {
          if (!t || t.pinned || t.active || isTabBusy(t.id) || isOtherPlatformBusyTab(t.id)) continue;
          const blankOrErr = Boolean(t.hidden && /^(about:blank|about:neterror|about:certerror)/i.test(String(t.url || '')));
          if (!isRhUrl(t.url) && !workerTabIds.has(t.id) && !blankOrErr) continue;
          if (!(await isWorkerTab(t))) continue;
          if (!keepAccounts.has(t.cookieStoreId)) {
            ids.push(t.id);
            continue;
          }
          // 即使账号仍在运行任务，也清理错误页标签与多余重复泄漏的隐藏工作标签（每个活跃账号最多保留 1 个 comfy 与 1 个普通健康工作标签）
          if (isNetErrorTab(t) || !isRhUrl(t.url)) {
            ids.push(t.id);
            continue;
          }
          const slotKey = `${t.cookieStoreId}:${isComfyUrl(t.url) ? 'comfy' : 'qc'}`;
          if (keptPerAcct.has(slotKey)) {
            ids.push(t.id);
          } else {
            keptPerAcct.set(slotKey, t.id);
          }
        }
        if (ids.length) {
          for (const id of ids) workerTabIds.delete(id);
          await api.tabs.remove(ids).catch(() => {});
        }
      } catch (_) {}
    }
    return { request, tab, close, closeIdle };
  }
  // H3数字人（2121528882910674946，一次提交一段）：图片 36/91/92/93/94/95（保留空位）、34 音频、87 生成词、97 音频起点、96 音频时长、
  // 61 ResolutionSelector 的 aspect_ratio（选项带英文说明）和 megapixels
  const MV_IMAGE_NODES = ['36', '91', '92', '93', '94', '95'];
  const ASPECT_LABEL = { '1:1': '1:1 (Square)', '2:3': '2:3 (Portrait Photo)', '3:2': '3:2 (Photo)', '3:4': '3:4 (Portrait Standard)', '4:3': '4:3 (Standard)', '9:16': '9:16 (Portrait Widescreen)', '16:9': '16:9 (Widescreen)', '21:9': '21:9 (Ultrawide)' };
  function mvInputs(d, uploaded, audio, prompt) {
    const field = (nodeId, nodeName, fieldName, fieldValue, description) => ({ nodeId, nodeName, fieldName, fieldValue, description });
    return [...MV_IMAGE_NODES.map((id, i) => field(id, 'LoadImage', 'image', uploaded[i] || '', `图片${i + 1}`)),
      field('34', 'LoadAudio', 'audio', audio || '', '音频'),
      field('87', 'PrimitiveStringMultiline', 'value', prompt || '', '生成词'),
      field('97', 'PrimitiveFloat', 'value', Number(d.start) || 0, '音频起点'),
      field('96', 'PrimitiveFloat', 'value', Number(d.duration), '音频时长'),
      field('61', 'ResolutionSelector', 'aspect_ratio', ASPECT_LABEL[d.aspect] || ASPECT_LABEL['9:16'], '比例'),
      field('61', 'ResolutionSelector', 'megapixels', Number(d.res), '分辨率')];
  }
  root.BAMRhWeb = { APP, APPS, QC_H3, appOf, IMAGE_NODES, MV_IMAGE_NODES, ASPECT_LABEL, URL_APP, inputs, infInputs, mvInputs, qcCreateRequest, adaptInputs, pageRequest, createTransport };
})(globalThis);
