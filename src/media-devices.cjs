const COUNTS = Object.freeze({ microphones: 'micros', cameras: 'webcams', speakers: 'speakers' });
const MODES = ['generated', 'manual', 'real'];
function cleanMedia(input, previous) {
  const source = input === undefined ? previous || { mode: 'generated' } : input;
  if (!source || typeof source !== 'object' || Array.isArray(source) || !MODES.includes(source.mode)) {
    throw new Error('Неверный режим медиаустройств');
  }
  for (const key of Object.keys(source)) {
    if (key !== 'mode' && !Object.hasOwn(COUNTS, key)) throw new Error('Неизвестный параметр медиаустройств');
  }
  const result = { mode: source.mode };
  for (const key of Object.keys(COUNTS)) {
    const count = source[key] === undefined ? previous?.[key] ?? 1 : source[key];
    if (!Number.isInteger(count) || count < 0 || count > 5) throw new Error('Количество медиаустройств должно быть целым числом от 0 до 5');
    result[key] = count;
  }
  return result;
}
function mediaBase(config) {
  return Object.fromEntries(Object.entries(config).filter(([key]) => key.startsWith('mediaDevices:')));
}
function applyMedia(config, media, base) {
  const result = { ...config };
  for (const key of Object.keys(result)) if (key.startsWith('mediaDevices:')) delete result[key];
  if (media.mode === 'real') return { ...result, 'mediaDevices:enabled': false };
  Object.assign(result, base);
  if (media.mode === 'generated') return result;
  result['mediaDevices:enabled'] = true;
  for (const [key, property] of Object.entries(COUNTS)) result[`mediaDevices:${property}`] = media[key];
  // Keep the engine-generated labels/groups aligned for available devices.
  // Additional devices use the engine's native defaults, not invented brands.
  for (const [prefix, count] of [['microphone', media.microphones], ['webcam', media.cameras], ['speaker', media.speakers]]) {
    for (const suffix of ['Labels', 'Groups']) {
      const key = `mediaDevices:${prefix}${suffix}`;
      if (Array.isArray(result[key])) result[key] = result[key].slice(0, count);
    }
  }
  return result;
}
module.exports = { COUNTS, cleanMedia, mediaBase, applyMedia };
