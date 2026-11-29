/* All cloud requests originate in the Android app. The offline HTML can keep its
   own history in a separate IndexedDB using the same file interface. */
const BackupTransport = (() => {
  'use strict';
  const pending = new Map();
  // UTF-16 offsets mirror Android's String length; individual calls remain
  // small even when a full history or a manual export is many MiB.
  const CHUNK = 32 * 1024, MAX_WIRE = 128 * 1024 * 1024;
  const AGGREGATE = 24 * 1024 * 1024, MAX_PENDING = 12, TRANSFER_MS = 120000;
  let receivingChars = 0, queuedChars = 0, uploadTail = Promise.resolve();
  const local = {id: 'local', provider: 'local', label: '本机历史'};
  let database;
  let requestNumber = 0;
  const session = crypto.getRandomValues(new Uint32Array(2)).join('-');
  const hasNative = () => typeof window.ShijiNative?.backupRequest === 'function';
  const error = (message, status = 0) => Object.assign(new Error(message), {status});

  function cleanup(wait) {
    clearTimeout(wait.sendTimer);
    releaseSend(wait);
    if (wait.receive) {
      clearTimeout(wait.receive.timer);
      receivingChars -= wait.receive.total;
      wait.receive = null;
    }
  }
  function releaseSend(wait) {
    if (wait.sendReserved) queuedChars -= wait.sendReserved;
    wait.sendReserved = 0;
    wait.sendText = null;
  }
  window.ShijiBackupReply = (id, ok, value) => {
    const wait = pending.get(String(id));
    if (!wait) return;
    pending.delete(String(id));
    cleanup(wait);
    if (ok) wait.resolve(value);
    else wait.reject(error(value?.message || '备份操作未成功。', Number(value?.status) || 0));
  };
  function abort(id, wait, message, status = 409, cancelNative = false) {
    if (pending.get(id) !== wait) return;
    pending.delete(id); cleanup(wait);
    if (cancelNative) try { window.ShijiNative?.backupCancelTransfer?.(id); } catch (_) {}
    wait.reject(error(message, status));
  }
  const high = code => code >= 0xd800 && code <= 0xdbff;
  const low = code => code >= 0xdc00 && code <= 0xdfff;
  function validPiece(offset, total, piece) {
    if (!Number.isInteger(offset) || !Number.isInteger(total) || total <= CHUNK ||
        total > MAX_WIRE || offset < 0 || offset >= total || typeof piece !== 'string' ||
        !piece || piece.length > CHUNK || piece.length > total - offset ||
        (offset + piece.length < total && piece.length < CHUNK - 1)) return false;
    for (let i = 0; i < piece.length; i++) {
      const code = piece.charCodeAt(i);
      if (high(code)) {
        if (++i >= piece.length || !low(piece.charCodeAt(i))) return false;
      } else if (low(code)) return false;
    }
    return true;
  }
  const now = () => typeof performance !== 'undefined' ? performance.now() : Date.now();
  // Native only sends the next part after evaluateJavascript returns true.
  // Reassemble inert JSON, never execute the contents received from disk.
  window.ShijiBackupChunk = (rawId, ok, offset, total, piece) => {
    const id = String(rawId), wait = pending.get(id);
    if (!wait) return false;
    const invalid = () => {
      abort(id, wait, '备份传输顺序或字符有误，请重试。');
      return false;
    };
    if (typeof ok !== 'boolean' || !validPiece(offset, total, piece)) return invalid();
    let receive = wait.receive;
    if (offset === 0) {
      if (receive || (total > AGGREGATE ? receivingChars !== 0 : receivingChars + total > AGGREGATE)) return invalid();
      receive = {ok, total, offset:0, parts:[], expires:now() + TRANSFER_MS};
      receivingChars += total;
      wait.receive = receive;
      receive.timer = setTimeout(() => abort(id, wait, '备份文件接收超时，请重试。', 503, true), TRANSFER_MS);
    }
    if (!receive || receive.total !== total || receive.ok !== ok ||
        receive.offset !== offset || now() >= receive.expires) return invalid();
    receive.parts.push(piece);
    receive.offset += piece.length;
    if (receive.offset === total) {
      try {
        const value = JSON.parse(receive.parts.join(''));
        window.ShijiBackupReply(id, ok, value);
      } catch (_) { return invalid(); }
    }
    return true;
  };

  async function sendChunks(id, op, wait) {
    if (pending.get(id) !== wait || !wait.sendText) return;
    const text = wait.sendText;
    try {
      for (let offset = 0; offset < text.length;) {
        if (pending.get(id) !== wait) return;
        if (now() >= wait.sendExpires) throw error('备份文件发送超时，请重试。', 503);
        let end = Math.min(text.length, offset + CHUNK);
        if (end < text.length && high(text.charCodeAt(end - 1)) && low(text.charCodeAt(end))) end--;
        const piece = text.slice(offset, end);
        if (!window.ShijiNative.backupRequestChunk(id, op, offset, text.length, piece)) {
          throw error('无法安全传输备份：文件过大、设备内存不足或其他备份尚在传输。', 413);
        }
        offset = end;
        if (offset < text.length) await new Promise(done=>setTimeout(done, 0));
      }
    } catch (err) {
      abort(id, wait, err?.message || '备份传输未完成。', err?.status || 500, true);
    } finally {
      clearTimeout(wait.sendTimer);
      wait.sendTimer = null;
      releaseSend(wait);
    }
  }

  function call(op, args = {}) {
    if (!hasNative()) return offline(op, args);
    const id = session + '-' + (++requestNumber);
    return new Promise((resolve, reject) => {
      const wait = {resolve, reject}, native = window.ShijiNative;
      try {
        const text = JSON.stringify(args);
        const chunkCapable = typeof native.backupRequestChunk === 'function';
        if (chunkCapable && (text.length > MAX_WIRE || pending.size >= MAX_PENDING))
          throw error('备份请求过大或任务过多，请稍后重试。', 413);
        pending.set(id, wait);
        if (chunkCapable && text.length > CHUNK) {
          if (text.length > AGGREGATE ? queuedChars !== 0 : queuedChars + text.length > AGGREGATE)
            throw error('其他大文件正在传输，请稍后重试。', 429);
          wait.sendText = text; wait.sendReserved = text.length; queuedChars += text.length;
          wait.sendExpires = now() + TRANSFER_MS;
          wait.sendTimer = setTimeout(() => abort(id, wait, '备份文件发送超时，请重试。', 503, true), TRANSFER_MS);
          uploadTail = uploadTail.then(()=>sendChunks(id, op, wait));
        } else native.backupRequest(id, op, text); // small requests and old mocks
      } catch (err) {
        pending.delete(id); cleanup(wait); reject(err);
      }
    });
  }

  function db() {
    if (database) return database;
    database = new Promise((resolve, reject) => {
      const open = indexedDB.open('shiji-backup-files-v1', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('files');
      open.onsuccess = () => {
        open.result.onversionchange = () => { open.result.close(); database = null; };
        resolve(open.result);
      };
      open.onerror = () => { database = null; reject(open.error); };
      open.onblocked = () => { database = null; reject(error('请关闭另一个食记页面后重试。')); };
    });
    return database;
  }

  async function transaction(mode, work) {
    const store = await db();
    return new Promise((resolve, reject) => {
      const tx = store.transaction('files', mode);
      let result, failure;
      const putResult = value => { result = value; };
      const fail = err => { failure = err; tx.abort(); };
      try { work(tx.objectStore('files'), putResult, fail); } catch (err) { fail(err); }
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(failure || tx.error || error('无法访问本机备份。'));
    });
  }

  function pathOf(raw = '') {
    if (typeof raw !== 'string' || raw.startsWith('/') || raw.includes('\\') ||
        (raw && raw.split('/').some(part => !part || part === '.' || part === '..' || /[\u0000-\u001f]/.test(part)))) {
      throw error('备份路径无效。', 400);
    }
    return raw;
  }

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
  }

  async function offline(op, args) {
    if (op === 'config') {
      let device = localStorage.getItem('shiji.backup.installation.v1');
      if (!device) {
        device = 'device-' + uuid();
        localStorage.setItem('shiji.backup.installation.v1', device);
      }
      return {device, targets: [local]};
    }
    if (args.target !== 'local' || ['setup','forget'].includes(op)) {
      throw error('请在安卓食记中连接网盘。');
    }
    const path = pathOf(args.path);
    if (op === 'test' || op === 'mkdir') { await db(); return {}; }
    if (op === 'list') {
      return transaction('readonly', (table, done) => {
        const prefix = path ? path + '/' : '';
        const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
        const items = new Map(), request = table.openKeyCursor(range);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) { done([...items.values()]); return; }
          const suffix = String(cursor.key).slice(prefix.length);
          const [name, ...nested] = suffix.split('/');
          if (name) items.set(name, {name, isDir: nested.length > 0});
          cursor.continue();
        };
      });
    }
    if (!path) throw error('请选择备份文件。', 400);
    if (op === 'read') {
      return transaction('readonly', (table, done, fail) => {
        const req = table.get(path);
        req.onsuccess = () => {
          const entry = req.result;
          if (!entry) { fail(error('找不到备份文件。', 404)); return; }
          if (args.ifNoneMatch && args.ifNoneMatch === entry.etag) { fail(error('索引仍是最新的。', 304)); return; }
          done(entry);
        };
      });
    }
    if (op === 'write') {
      const bytes = new TextEncoder().encode(args.text);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const sha256 = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
      const body = {text: args.text, etag: '"' + uuid() + '"', size: bytes.length, sha256};
      return transaction('readwrite', (table, done, fail) => {
        const req = table.get(path);
        req.onsuccess = () => {
          const prev = req.result;
          if ((args.ifMatch && args.ifMatch !== prev?.etag) || (args.ifNoneMatch && prev)) {
            fail(error('备份目录已被修改，请刷新后重试。', 412)); return;
          }
          table.put(body, path);
          done({etag: body.etag, size: body.size, sha256});
        };
      });
    }
    if (op === 'remove') {
      return transaction('readwrite', (table, done) => { table.delete(path); done({}); });
    }
    throw error('无法识别备份操作。', 400);
  }

  function io(target) {
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(target)) throw error('备份连接编号无效。');
    const cacheDir = '_app/cache/' + target;
    function cachePath(name) {
      if (!/^[a-zA-Z0-9_.-]{1,240}$/.test(name) || name.includes('..')) throw error('缓存文件名无效。');
      return cacheDir + '/' + name;
    }
    return {
      cacheKey: 'shiji.v1.' + target,
      verifiedWrites: true,
      cacheRead: async name => {
        try { return (await call('read', {target:'local',path:cachePath(name)})).text; }
        catch (err) { if (err.status === 404) return null; throw err; }
      },
      cacheWrite: async (name, text) => {
        const path = cachePath(name);
        await call('mkdir', {target:'local',path:cacheDir});
        await call('write', {target:'local',path,text});
      },
      read: (path, options = {}) => call('read', {target, path, ...options}),
      write: (path, text, options = {}) => call('write', {target, path, text, ...options}),
      list: path => call('list', {target, path}),
      mkdir: path => call('mkdir', {target, path}),
      remove: path => call('remove', {target, path})
    };
  }
  return {call, io, uuid};
})();
