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

  const readData = async (dataKey) => {
    const [rows] = await pool.execute(
      'SELECT data_value FROM whatsapp_auth_state WHERE session_id = ? AND data_key = ? LIMIT 1',
      [sessionId, dataKey]
    );
    if (rows.length === 0) return null;
    return JSON.parse(rows[0].data_value, BufferJSON.reviver);
  };

  const writeData = async (dataKey, value, conn = null) => {
    const executor = conn || pool;
    const serialized = JSON.stringify(value, BufferJSON.replacer);
    await executor.execute(
      `INSERT INTO whatsapp_auth_state (session_id, data_key, data_value)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE data_value = VALUES(data_value), updated_at = CURRENT_TIMESTAMP(3)`,
      [sessionId, dataKey, serialized]
    );
  };

  const removeData = async (dataKey, conn = null) => {
    const executor = conn || pool;
    await executor.execute(
      'DELETE FROM whatsapp_auth_state WHERE session_id = ? AND data_key = ?',
      [sessionId, dataKey]
    );
  };

  let creds = await readData('creds');
  if (!creds && legacySessionDir) {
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
        creds = await readData('creds');
        console.log(`Migrated legacy disk WhatsApp session (${sessionId}) into MySQL.`);
      }
    } catch (err) {
      console.warn('Legacy disk WhatsApp session migration warning:', err.message);
    }
  }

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
          const keys = ids.map((id) => encodeKey(type, id));
          const placeholders = keys.map(() => '?').join(',');
          const [rows] = await pool.execute(
            `SELECT data_key, data_value FROM whatsapp_auth_state
             WHERE session_id = ? AND data_key IN (${placeholders})`,
            [sessionId, ...keys]
          );
          const prefixLen = `${type}::`.length;
          for (const row of rows) {
            const id = row.data_key.slice(prefixLen);
            let value = JSON.parse(row.data_value, BufferJSON.reviver);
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
          await pool.execute(
            'DELETE FROM whatsapp_auth_state WHERE session_id = ? AND data_key <> ?',
            [sessionId, 'creds']
          );
        },
        list: async function* (type) {
          const likePrefix = `${type}::%`;
          const [rows] = await pool.execute(
            'SELECT data_key, data_value FROM whatsapp_auth_state WHERE session_id = ? AND data_key LIKE ?',
            [sessionId, likePrefix]
          );
          const prefixLen = `${type}::`.length;
          for (const row of rows) {
            const id = row.data_key.slice(prefixLen);
            let value = JSON.parse(row.data_value, BufferJSON.reviver);
            if (type === 'app-state-sync-key' && value && proto?.Message?.AppStateSyncKeyData) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            if (value !== null && value !== undefined) {
              yield [id, value];
            }
          }
        },
        listIds: async function* (type) {
          const likePrefix = `${type}::%`;
          const [rows] = await pool.execute(
            'SELECT data_key FROM whatsapp_auth_state WHERE session_id = ? AND data_key LIKE ?',
            [sessionId, likePrefix]
          );
          const prefixLen = `${type}::`.length;
          for (const row of rows) {
            yield row.data_key.slice(prefixLen);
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
