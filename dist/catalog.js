const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// IDs also become config strings. Keep model namespaces and adapter suffixes,
// but refuse expressions, traversal, control characters and object keys.
const segment = /^[\p{L}\p{N}_@][\p{L}\p{N}._+:@-]*$/u;

function byId(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Invalid model list');
  const index = new Map();
  for (const row of rows) {
    const id = row?.id;
    if (!record(row) || typeof id !== 'string' || id.length > 256 ||
        !id.split('/').every(part => segment.test(part) && part !== 'prototype' && !Object.hasOwn(Object.prototype, part))) {
      throw new TypeError('Invalid model ID');
    }
    if (index.has(id)) throw new TypeError('Duplicate model ID');
    index.set(id, row);
  }
  return index;
}

const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// pi-ai rc.5 rejects both an empty map and one offering only "off".
function declaredEfforts(values) {
  const offered = new Set(values);
  if (!levels.some(level => offered.has(level))) return false;
  const result = offered.has('none') ? {off: 'none'} : {};
  for (const level of levels) {
    if (offered.has(level)) result[level] = level;
  }
  return result;
}

function efforts(caps, extra, previous) {
  for (const source of [caps, extra]) {
    if (source.reasoning === false) return false;
    if (source.reasoning_efforts !== undefined) return declaredEfforts(source.reasoning_efforts);
  }
  return declaredEfforts(Object.values(previous ?? {}));
}

const nonChat = ['embedding', 'rerank', 'classify', 'image_generation', 'video_generation',
  'audio_generation', 'shape_generation'];
const taskKinds = [...nonChat, 'embed', 'embeddings', 'reranker', 'asr', 'stt', 'tts',
  'transcribe', 'transcription', 'forcedaligner', 'speech_to_text', 'text_to_speech'];
const taskKindSet = new Set(taskKinds);
const taskNamePattern = new RegExp(`_(?:${taskKinds.join('|')})_`);
const modalityKinds = new Set(['image', 'video', 'audio', 'speech']);
const flags = ['chat', 'image', 'reasoning', ...nonChat];

function capabilities(model) {
  const caps = model?.capabilities ?? {};
  const values = caps.reasoning_efforts;
  if (!record(caps) || flags.some(key => caps[key] != null && typeof caps[key] !== 'boolean') ||
      (values != null && (!Array.isArray(values) || values.some(level => typeof level !== 'string')))) {
    throw new TypeError('Invalid model capabilities');
  }
  return caps;
}

export function chatSupport(row, caps = row?.capabilities ?? {}) {
  // Radiance reports chat:true even for Qwen3-ASR. Match a task token in
  // the model name, not its namespace or the generic audio input flag.
  const kind = typeof row?.kind === 'string' ? row.kind.toLowerCase().replaceAll('-', '_') : '';
  if (taskKindSet.has(kind)) return false;
  const id = typeof row?.id === 'string' ? row.id : '';
  const name = '_' + id.slice(id.lastIndexOf('/') + 1).toLowerCase().replace(/[-.:]/g, '_') + '_';
  if (taskNamePattern.test(name)) return false;
  if (caps.chat != null) return caps.chat;
  if (modalityKinds.has(kind) || nonChat.some(key => caps[key] === true)) return false;
}

function outputLimits(model, caps) {
  return [model?.max_output_tokens, model?.max_completion_tokens, caps.max_output_tokens, caps.max_completion_tokens]
    .filter(n => n != null);
}

function budget(contextWindow, limits = []) {
  if (!Number.isSafeInteger(contextWindow) || contextWindow < 4 ||
      limits.some(n => !Number.isSafeInteger(n) || n <= 0)) {
    throw new TypeError('Invalid model capacity');
  }
  return Math.min(256000, Math.floor(contextWindow / 4), ...limits);
}

export function mapModels(listing, fleet, previous = []) {
  if (!record(listing) || listing.error != null || (listing.object !== undefined && listing.object !== 'list')) {
    throw new TypeError('Invalid model listing');
  }
  if (fleet != null && (!record(fleet) || fleet.error != null)) throw new TypeError('Invalid fleet');
  const models = byId(listing.data);
  const details = byId(fleet == null ? [] : fleet.models);
  if (listing.has_more || listing.next_cursor || (listing.total != null && listing.total !== models.size)) {
    throw new TypeError('Incomplete model listing');
  }
  // Stale manual IDs aren't part of the new listing and must not veto it.
  const saved = new Map(previous.map(row => [row?.id, row]));
  const result = [];
  for (const [id, model] of models) {
    const detail = details.get(id);
    const caps = capabilities(model);
    const extra = capabilities(detail);
    if ((chatSupport(model, caps) ?? chatSupport(detail, extra)) === false) continue;
    const old = model.state === 'resident' ? undefined : saved.get(id);
    const contextWindow = model.max_model_len ?? detail?.max_model_len ?? old?.contextWindow;
    let limits = outputLimits(model, caps);
    if (!limits.length) limits = outputLimits(detail, extra);
    // A previous quarter-window budget is not evidence of a provider cap.
    if (!limits.length && old?.maxTokens != null && old.maxTokens !== budget(old.contextWindow)) {
      limits.push(old.maxTokens);
    }
    const maxTokens = budget(contextWindow, limits);
    const image = caps.image ?? extra.image ?? old?.input?.includes('image');
    result.push({id, name: id, contextWindow, maxTokens,
      input: image ? ['text', 'image'] : ['text'], reasoningEfforts: efforts(caps, extra, old?.reasoningEfforts)});
  }
  return result.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
