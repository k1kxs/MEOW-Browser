const fs = require('node:fs');
const path = require('node:path');

function readIfPresent(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

class Store {
  constructor(directory, crypto, filename = 'profiles.enc') {
    this.directory = directory; this.crypto = crypto; this.file = path.join(directory, filename);
    this.profiles = []; this.folders = []; this.trash = []; this.startupImport = null;
  }
  load() {
    fs.mkdirSync(this.directory, { recursive: true });
    const committed = readIfPresent(this.file);
    const temporary = `${this.file}.tmp`;
    const bytes = committed ?? readIfPresent(temporary);
    if (bytes === null) return;

    const data = JSON.parse(this.crypto.decryptString(bytes));
    const legacy = Array.isArray(data);
    if (!legacy && !(Array.isArray(data?.profiles) && Array.isArray(data.folders) &&
        (data.version === 2 || (data.version === 3 && Array.isArray(data.trash))))) {
      throw new Error('Повреждено хранилище профилей');
    }
    if (committed === null) fs.renameSync(temporary, this.file);
    this.profiles = legacy ? data : data.profiles;
    this.folders = legacy ? [] : data.folders;
    this.trash = data.version === 3 ? data.trash : [];
    this.startupImport = data.version === 3 ? data.startupImport ?? null : null;
  }
  commit(profiles, folders = this.folders, trash = this.trash, startupImport = this.startupImport) {
    if (!this.crypto.isEncryptionAvailable()) throw new Error('Шифрование Windows недоступно. Сохранение отменено.');
    const temporary = `${this.file}.tmp`;
    const data = startupImport || trash.length ? { version: 3, profiles, folders, trash, startupImport: startupImport ?? undefined } :
      folders.length ? { version: 2, profiles, folders } : profiles;
    const encrypted = this.crypto.encryptString(JSON.stringify(data));
    try {
      fs.writeFileSync(temporary, encrypted, { flush: true });
      fs.renameSync(temporary, this.file);
    } catch (error) {
      // A rejected write must not be mistaken for an interrupted first save on restart.
      try { fs.unlinkSync(temporary); } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') {
          throw new AggregateError([error, cleanupError], 'Не удалось сохранить данные и очистить временный файл');
        }
      }
      throw error;
    }
    this.profiles = profiles;
    this.folders = folders;
    this.trash = trash;
    this.startupImport = startupImport;
  }
  put(profile) {
    this.putAll([profile]);
  }
  putAll(entries, startupImport = this.startupImport) {
    const byId = new Map(this.profiles.map(profile => [profile.id, profile]));
    for (const entry of entries) byId.set(entry.id, entry);
    this.commit([...byId.values()], this.folders, this.trash, startupImport);
  }
  remove(id) {
    this.commit(this.profiles.filter(p => p.id !== id));
  }
}
module.exports = { Store };
