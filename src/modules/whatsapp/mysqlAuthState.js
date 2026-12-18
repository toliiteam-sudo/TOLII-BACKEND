const fs = require('fs');
const path = require('path');
const { getPool, withTransaction } = require('../../config/db');

function encodeKey(type, id) {
  return `${type}::${id}`;
}

async function migrateLegacyDiskSessionIfNeeded(sessionId, legacyDir, writeTx) {
  if (!legacyDir || !fs.existsSync(legacyDir)) return false;
  const credsPath = path.join(legacyDir, 'creds.json');
  if (!fs.existsSync(credsPath)) return false;

  const files = fs.readdirSync(legacyDir).filter((f) => f.endsWith('.json'));
  if (files.length === 0) return false;

  for (const file of files) {
    const raw = fs.readFileSync(path.join(legacyDir, file), 'utf8');
    if (file === 'creds.json') {
      await writeTx('creds', raw);
    } else {
      const base = file.slice(0, -'.json'.length);
      const knownPrefixes = [
        'app-state-sync-key',
        'app-state-sync-version',
        'sender-key-memory',
        'sender-key',
        'identity-key',
        'pre-key',
        'session',
        'lid-mapping',
        'device-list',
        'tctoken',
      ];
      let matched = false;
      for (const prefix of knownPrefixes) {
        if (base.startsWith(`${prefix}-`)) {
          let id = base.slice(prefix.length + 1);
          if (prefix === 'sender-key') id = id.replace(/--/g, '::');
          if (prefix === 'app-state-sync-key') id = id.replace(/__/g, '/');
          await writeTx(encodeKey(prefix, id), raw);
          matched = true;
          break;
        }
      }
      if (!matched) {
        const dashIdx = base.indexOf('-');
        if (dashIdx > 0) {
          const type = base.slice(0, dashIdx);
          const id = base.slice(dashIdx + 1);
          await writeTx(encodeKey(type, id), raw);
        }
      }
    }
  }
  return true;
}

async function clearMySQLAuthState(sessionId) {
  await getPool().execute('DELETE FROM whatsapp_auth_state WHERE session_id = ?', [sessionId]);
}

async function hasSavedAuthState(sessionId, legacyDir = null) {
  const [rows] = await getPool().execute(
    'SELECT data_value FROM whatsapp_auth_state WHERE session_id = ? AND data_key = ? LIMIT 1',
    [sessionId, 'creds']
  );
  if (rows.length > 0) return true;
  if (legacyDir && fs.existsSync(path.join(legacyDir, 'creds.json'))) return true;
  return false;
}

async function useMySQLAuthState(sessionId, { BufferJSON, initAuthCreds, proto, legacySessionDir = null }) {
  const pool = getPool();

  // Preload all auth rows for this session in ONE query so handshake keys.get() is 0ms
  const cache = new Map();
  const loadAllIntoCache = async () => {
    cache.clear();
    const [rows] = await pool.execute(
      'SELECT data_key, data_value FROM whatsapp_auth_state WHERE session_id = ?',
      [sessionId]
    );
    for (const row of rows) {
      cache.set(row.data_key, JSON.parse(row.data_value, BufferJSON.reviver));
    }
  };

  await loadAllIntoCache();

  if (!cache.has('creds') && legacySessionDir) {
    try {
      const migrated = await withTransaction(async (conn) => {
        const [existing] = await conn.execute(
          'SELECT 1 FROM whatsapp_auth_state WHERE session_id = ? AND data_key = ? LIMIT 1 FOR UPDATE',
          [sessionId, 'creds']
        );
        if (existing.length > 0) return false;
        return migrateLegacyDiskSessionIfNeeded(sessionId, legacySessionDir, async (k, rawJson) => {
          await conn.execute(
            `INSERT INTO whatsapp_auth_state (session_id, data_key, data_value)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE data_value = VALUES(data_value)`,
            [sessionId, k, rawJson]
          );
        });
      });
      if (migrated) {
        await loadAllIntoCache();
        console.log(`Migrated legacy disk WhatsApp session (${sessionId}) into MySQL.`);
      }
    } catch (err) {
      console.warn('Legacy disk WhatsApp session migration warning:', err.message);
    }
  }

  const writeData = async (dataKey, value, conn = null) => {
    const executor = conn || pool;
    const serialized = JSON.stringify(value, BufferJSON.replacer);
    cache.set(dataKey, value);
    await executor.execute(
      `INSERT INTO whatsapp_auth_state (session_id, data_key, data_value)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE data_value = VALUES(data_value), updated_at = CURRENT_TIMESTAMP(3)`,
      [sessionId, dataKey, serialized]
    );
  };

  const removeData = async (dataKey, conn = null) => {
    const executor = conn || pool;
    cache.delete(dataKey);
    await executor.execute(
      'DELETE FROM whatsapp_auth_state WHERE session_id = ? AND data_key = ?',
      [sessionId, dataKey]
    );
  };

  let creds = cache.get('creds');
  if (!creds) {
    creds = initAuthCreds();
    await writeData('creds', creds);
  }

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          if (!ids || ids.length === 0) return data;
          for (const id of ids) {
            const key = encodeKey(type, id);
            let value = cache.get(key);
            if (type === 'app-state-sync-key' && value && proto?.Message?.AppStateSyncKeyData) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            if (value !== null && value !== undefined) {
              data[id] = value;
            }
          }
          return data;
        },
        set: async (data) => {
          await withTransaction(async (conn) => {
            for (const category of Object.keys(data || {})) {
              const entries = data[category] || {};
              for (const id of Object.keys(entries)) {
                const value = entries[id];
                const key = encodeKey(category, id);
                if (value) {
                  await writeData(key, value, conn);
                } else {
                  await removeData(key, conn);
                }
              }
            }
          });
        },
        clear: async () => {
          for (const k of Array.from(cache.keys())) {
            if (k !== 'creds') cache.delete(k);
          }
          await pool.execute(
            'DELETE FROM whatsapp_auth_state WHERE session_id = ? AND data_key <> ?',
            [sessionId, 'creds']
          );
        },
        list: async function* (type) {
          const prefix = `${type}::`;
          for (const [k, rawVal] of cache.entries()) {
            if (!k.startsWith(prefix)) continue;
            const id = k.slice(prefix.length);
            let value = rawVal;
            if (type === 'app-state-sync-key' && value && proto?.Message?.AppStateSyncKeyData) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            if (value !== null && value !== undefined) {
              yield [id, value];
            }
          }
        },
        listIds: async function* (type) {
          const prefix = `${type}::`;
          for (const k of cache.keys()) {
            if (k.startsWith(prefix)) {
              yield k.slice(prefix.length);
            }
          }
        },
      },
    },
    saveCreds: async () => {
      await writeData('creds', creds);
    },
  };
}

module.exports = {
  useMySQLAuthState,
  clearMySQLAuthState,
  hasSavedAuthState,
};
