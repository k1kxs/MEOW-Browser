// Per-profile extra Chromium command line arguments, matching Octo's
// launch_args field. Values are validated so a profile cannot inject malformed
// or multi-line arguments.
const MAX_ARGS = 20;
const MAX_LENGTH = 200;

function cleanChromiumArgs(input) {
  if (input === null || input === undefined) return null;
  const list = Array.isArray(input) ? input : String(input).split(/\r?\n/);
  const result = [];
  for (const entry of list) {
    if (typeof entry !== 'string') throw new Error('Аргумент должен быть строкой');
    const value = entry.trim();
    if (!value) continue;
    if (value.length > MAX_LENGTH) throw new Error(`Аргумент длиннее ${MAX_LENGTH} символов`);
    if (!value.startsWith('--')) throw new Error('Аргумент должен начинаться с «--»');
    if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error('Аргумент содержит управляющие символы');
    if (!result.includes(value)) result.push(value);
  }
  if (!result.length) return null;
  if (result.length > MAX_ARGS) throw new Error(`Не больше ${MAX_ARGS} аргументов`);
  return result;
}

module.exports = { MAX_ARGS, MAX_LENGTH, cleanChromiumArgs };
