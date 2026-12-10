/**
 * 知识库检索（L2 文档层）
 * ------------------------------------------------------------------
 * 有 embedding 模型时用余弦；没有就退化成中文二元词重合度。
 * 两条路都不需要额外依赖，个人规模（几百到几千片）够用。
 */

const DEFAULT_SIZE = 300;
const DEFAULT_OVERLAP = 50;

/** 按段落拼，超长段落用句子边界滑窗切开 */
export function chunkText(text, options = {}) {
  const size = options.size || DEFAULT_SIZE;
  const overlap = options.overlap || DEFAULT_OVERLAP;
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];

  const paras = clean.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const chunks = [];
  let buf = '';

  for (const p of paras) {
    if (p.length > size) {
      if (buf) {
        chunks.push(buf);
        buf = '';
      }
      let i = 0;
      while (i < p.length) {
        let end = Math.min(i + size, p.length);
        if (end < p.length) {
          const slice = p.slice(i, end);
          const stop = Math.max(
            slice.lastIndexOf('。'),
            slice.lastIndexOf('！'),
            slice.lastIndexOf('？'),
            slice.lastIndexOf('\n')
          );
          if (stop > size * 0.4) end = i + stop + 1;
        }
        const piece = p.slice(i, end).trim();
        if (piece) chunks.push(piece);
        i = Math.max(end - overlap, i + 1);
      }
      continue;
    }

    const merged = buf ? buf + '\n' + p : p;
    if (merged.length <= size) {
      buf = merged;
    } else {
      if (buf) chunks.push(buf);
      buf = p;
    }
  }

  if (buf) chunks.push(buf);
  return chunks;
}

/** 中文按二元词切，英文数字按整词 */
export function tokenize(s) {
  const text = String(s || '').toLowerCase();
  const set = new Set();
  const han = text.replace(/[^\u4e00-\u9fa5a-z0-9]+/g, '');
  for (let i = 0; i < han.length - 1; i += 1) set.add(han.slice(i, i + 2));
  (text.match(/[a-z0-9]{2,}/g) || []).forEach((w) => set.add(w));
  return set;
}

function overlapScore(a, b) {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  a.forEach((t) => {
    if (b.has(t)) hit += 1;
  });
  return hit / Math.sqrt(a.size * b.size);
}

export function toBuffer(vec) {
  const f = new Float32Array(vec);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}

export function fromBuffer(buf) {
  if (!buf) return null;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

/** 调 OpenAI 兼容的 /v1/embeddings；拿不到就返回 null，让上层走关键词 */
export async function embedTexts(base, model, texts) {
  if (!base || !texts.length) return null;
  const res = await fetch(base.replace(/\/+$/, '') + '/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: texts })
  });
  if (!res.ok) return null;
  const json = await res.json();
  if (!json || !Array.isArray(json.data)) return null;
  return json.data.map((d) => d.embedding);
}

/**
 * 检索。调用方必须已经传了当前用户的片段（SQL 层已过滤），
 * 这里不做跨用户合并。
 */
export function rankChunks(chunks, query, queryVec, topK = 3) {
  const qset = tokenize(query);
  const scored = chunks.map((c) => {
    let score = 0;
    let mode = 'keyword';
    const vec = fromBuffer(c.embedding);
    if (queryVec && vec) {
      score = cosine(queryVec, vec);
      mode = 'vector';
    } else {
      score = overlapScore(qset, tokenize(c.text));
    }
    return { id: c.id, docId: c.doc_id, title: c.title, seq: c.seq, text: c.text, score, mode };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).filter((s) => s.score > 0);
}
