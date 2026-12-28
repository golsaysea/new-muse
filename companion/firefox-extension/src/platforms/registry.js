/* Platform registry. A platform is registered by its own meta file (src/platforms/<id>/meta.js);
 * this file only lists them. "more" is a placeholder so the page can show "coming soon". */
(root => {
  'use strict';
  const reg = root.BAMPlatforms = root.BAMPlatforms || {};
  if (!reg.vids) reg.vids = { id: 'vids', name: 'Vids', ready: true, fields: [], fixed: {}, cost: () => 1 };
  const PLACEHOLDER = { id: 'more', name: '更多平台', ready: false, fields: [], fixed: {}, cost: () => null };
  const isEnabled = id => {
    if (id === 'dola') return root.BAM_FEATURES?.dola !== false;
    if (id === 'higgsfield') return root.BAM_FEATURES?.higgsfield !== false;
    if (id === 'dreamina') return root.BAM_FEATURES?.dreamina !== false;
    if (id === 'vids') return root.BAM_FEATURES?.vids !== false;
    return true;
  };
  Object.defineProperties(reg, {
    list: { enumerable: false, value: () => Object.values(reg).filter(p => p && p.id && p.id !== 'more' && p.id !== 'flow_paid' && isEnabled(p.id)) },
    get: { enumerable: false, value: id => (id === 'more' ? PLACEHOLDER : (isEnabled(id) ? (reg[id] || null) : null)) }
  });
})(typeof window !== 'undefined' ? window : globalThis);
