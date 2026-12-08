const crypto = require('node:crypto');
const { pool, query } = require('../config/db');

const GOOGLE_API = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo';
const TIME_ZONE = 'Africa/Johannesburg';
const syncLocks = new Set();

function googleConfig() {
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI } = process.env;
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REDIRECT_URI) {
        throw new Error('Google Calendar OAuth is not configured on the backend.');
    }
    return { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET, redirectUri: GOOGLE_REDIRECT_URI };
}

function encryptionKey() {
    const value = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || process.env.TOKEN_ENCRYPTION_KEY || '';
    if (!/^[a-f0-9]{64}$/i.test(value)) {
        throw new Error('Google Calendar token encryption key must be 64 hexadecimal characters.');
    }
    return Buffer.from(value, 'hex');
}

function encryptToken(token) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function decryptToken(value) {
    const [version, ivText, tagText, ciphertextText] = String(value || '').split('.');
    if (version !== 'v1' || !ivText || !tagText || !ciphertextText) {
        throw new Error('Stored Google Calendar credentials are invalid. Reconnect Google Calendar.');
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivText, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    return Buffer.concat([
        decipher.update(Buffer.from(ciphertextText, 'base64url')),
        decipher.final()
    ]).toString('utf8');
}

const stateHash = (state) => crypto.createHash('sha256').update(state).digest('hex');

async function createAuthorizationUrl(firebaseUid) {
    const config = googleConfig();
    const state = crypto.randomBytes(32).toString('base64url');
    await query('DELETE FROM google_calendar_oauth_states WHERE expires_at < NOW()');
    await query(
        `INSERT INTO google_calendar_oauth_states (state_hash, firebase_uid, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '10 minutes')`,
        [stateHash(state), firebaseUid]
    );
    const params = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope: 'openid email https://www.googleapis.com/auth/calendar.events',
        access_type: 'offline',
        prompt: 'consent select_account',
        include_granted_scopes: 'true',
        state
    });
    return `${GOOGLE_AUTH}?${params.toString()}`;
}

async function consumeOAuthState(state) {
    if (typeof state !== 'string' || state.length < 32 || state.length > 200) return null;
    const result = await query(
        `DELETE FROM google_calendar_oauth_states
         WHERE state_hash = $1 AND expires_at > NOW()
         RETURNING firebase_uid`,
        [stateHash(state)]
    );
    return result.rows[0]?.firebase_uid || null;
}

async function postForm(url, params) {
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error_description || data.error || 'Google authorization request failed.');
        error.status = response.status;
        throw error;
    }
    return data;
}

async function finishAuthorization(code, firebaseUid) {
    const config = googleConfig();
    const tokens = await postForm(GOOGLE_TOKEN, {
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: 'authorization_code'
    });
    const profileResponse = await fetch(GOOGLE_USERINFO, {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
        signal: AbortSignal.timeout(10000)
    });
    if (!profileResponse.ok) throw new Error('Google account email could not be verified.');
    const profile = await profileResponse.json();
    if (!profile.email) throw new Error('Google did not return an account email.');
    const existing = await getConnection(firebaseUid);
    const encryptedRefreshToken = tokens.refresh_token
        ? encryptToken(tokens.refresh_token)
        : existing?.google_email === profile.email
            ? existing.encrypted_refresh_token
            : null;
    if (!encryptedRefreshToken) {
        throw new Error('Google did not provide offline access. Remove Collab from Google account access and reconnect.');
    }

    await query(
        `INSERT INTO google_calendar_connections (
            firebase_uid, google_email, encrypted_refresh_token, calendar_id, connected_at, updated_at
         ) VALUES ($1, $2, $3, 'primary', NOW(), NOW())
         ON CONFLICT (firebase_uid) DO UPDATE SET
            google_email = EXCLUDED.google_email,
            encrypted_refresh_token = COALESCE(EXCLUDED.encrypted_refresh_token, google_calendar_connections.encrypted_refresh_token),
            calendar_id = 'primary',
            updated_at = NOW()`,
        [firebaseUid, profile.email, encryptedRefreshToken]
    );
    return profile.email;
}

async function getConnection(firebaseUid) {
    const result = await query(
        `SELECT firebase_uid, google_email, encrypted_refresh_token, calendar_id, connected_at, updated_at
         FROM google_calendar_connections WHERE firebase_uid = $1`,
        [firebaseUid]
    );
    return result.rows[0] || null;
}

async function refreshAccessToken(connection) {
    const config = googleConfig();
    const refreshToken = decryptToken(connection.encrypted_refresh_token);
    const tokens = await postForm(GOOGLE_TOKEN, {
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
    });
    if (tokens.refresh_token) {
        await query(
            `UPDATE google_calendar_connections
             SET encrypted_refresh_token = $2, updated_at = NOW()
             WHERE firebase_uid = $1`,
            [connection.firebase_uid, encryptToken(tokens.refresh_token)]
        );
    }
    return tokens.access_token;
}

async function googleRequest(accessToken, url, method = 'GET', body) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        let response;
        try {
            response = await fetch(url, {
                method,
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    ...(body ? { 'Content-Type': 'application/json' } : {})
                },
                ...(body ? { body: JSON.stringify(body) } : {}),
                signal: AbortSignal.timeout(15000)
            });
        } catch (error) {
            if (attempt === 2) throw error;
            await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
            continue;
        }
        if (response.status === 404) return { notFound: true };
        if ((response.status === 429 || response.status >= 500) && attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
            continue;
        }
        const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
        if (!response.ok) {
            const error = new Error(data.error?.message || `Google Calendar API returned ${response.status}.`);
            error.status = response.status;
            throw error;
        }
        return data;
    }
    throw new Error('Google Calendar API request failed after retries.');
}

function dateOnly(value) {
    if (!value) return null;
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    const result = String(value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(result) ? result : null;
}

function nextDate(dateKey) {
    const [year, month, day] = dateKey.split('-').map(Number);
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    return next.toISOString().slice(0, 10);
}

function addMinutesToTime(dateKey, time, minutesToAdd) {
    const [hours, minutes] = time.split(':').map(Number);
    const total = hours * 60 + minutes + minutesToAdd;
    const dayOffset = Math.floor(total / (24 * 60));
    const endDate = dayOffset ? nextDate(dateKey) : dateKey;
    const endMinutes = total % (24 * 60);
    return {
        date: endDate,
        time: `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`
    };
}

function timedValue(time) {
    const value = String(time || '').slice(0, 8);
    return /^\d{2}:\d{2}(?::\d{2})?$/.test(value) ? value.slice(0, 5) : null;
}

function makeEvent({ id, type, projectName, title, description = '', date, startTime, endTime, location = '' }) {
    const dateKey = dateOnly(date);
    if (!dateKey || !title) return null;
    const summary = `${projectName} — ${title}`.slice(0, 1024);
    const event = {
        summary,
        description: [`Collab ${type}`, `Project: ${projectName}`, description].filter(Boolean).join('\n'),
        extendedProperties: { private: { collabItemType: type, collabItemId: id } }
    };
    const start = timedValue(startTime);
    const end = timedValue(endTime);
    if (start) {
        const computedEnd = end && end > start
            ? { date: dateKey, time: end }
            : addMinutesToTime(dateKey, start, type === 'reminder' ? 30 : 60);
        event.start = { dateTime: `${dateKey}T${start}:00`, timeZone: TIME_ZONE };
        event.end = { dateTime: `${computedEnd.date}T${computedEnd.time}:00`, timeZone: TIME_ZONE };
    } else {
        event.start = { date: dateKey };
        event.end = { date: nextDate(dateKey) };
    }
    if (location) event.location = String(location).slice(0, 2048);
    return { key: `${type}:${id}`, type, id: String(id), event };
}

async function loadCollabEvents(firebaseUid) {
    const projectResult = await query(
        `SELECT project_id, name, start_date::text, due_date::text
         FROM projects p
         WHERE p.creator_firebase_uid = $1
            OR EXISTS (
                SELECT 1 FROM project_invitations i
                WHERE i.project_id = p.project_id
                  AND i.invited_firebase_uid = $1
                  AND i.status = 'accepted'
            )`,
        [firebaseUid]
    );
    const projects = projectResult.rows;
    if (!projects.length) return [];
    const projectIds = projects.map((project) => project.project_id);
    const projectById = new Map(projects.map((project) => [project.project_id, project]));

    const [meetings, reminders, tasks, sprints] = await Promise.all([
        query(
            `SELECT meeting_id::text AS id, project_id, title, meeting_date::text AS date,
                    to_char(start_time, 'HH24:MI') AS start_time,
                    to_char(end_time, 'HH24:MI') AS end_time, location, notes, host_name
             FROM project_meetings WHERE project_id = ANY($1::text[])`, [projectIds]
        ),
        query(
            `SELECT reminder_id::text AS id, project_id, title, reminder_date::text AS date,
                    to_char(reminder_time, 'HH24:MI') AS reminder_time, priority
             FROM project_reminders WHERE project_id = ANY($1::text[])`, [projectIds]
        ),
        query(
            `SELECT task_id::text AS id, project_id, title, description, status,
                    due_date::text AS due_date
             FROM project_tasks WHERE project_id = ANY($1::text[]) AND due_date IS NOT NULL`, [projectIds]
        ),
        query(
            `SELECT sprint_id::text AS id, project_id, name, description,
                    start_date::text AS start_date, due_date::text AS due_date, status
             FROM project_sprints WHERE project_id = ANY($1::text[])
               AND (start_date IS NOT NULL OR due_date IS NOT NULL)`, [projectIds]
        )
    ]);

    const events = [];
    meetings.rows.forEach((row) => {
        const project = projectById.get(row.project_id);
        const item = makeEvent({
            id: row.id, type: 'meeting', projectName: project.name, title: row.title,
            description: `Host: ${row.host_name || 'Project member'}\n${row.notes || ''}`,
            date: row.date, startTime: row.start_time, endTime: row.end_time, location: row.location
        });
        if (item) events.push(item);
    });
    reminders.rows.forEach((row) => {
        const item = makeEvent({
            id: row.id, type: 'reminder', projectName: projectById.get(row.project_id).name,
            title: row.title, description: `Priority: ${row.priority}`, date: row.date, startTime: row.reminder_time
        });
        if (item) events.push(item);
    });
    tasks.rows.forEach((row) => {
        const item = makeEvent({
            id: row.id, type: 'task', projectName: projectById.get(row.project_id).name,
            title: row.title, description: `Status: ${row.status}\n${row.description || ''}`, date: row.due_date
        });
        if (item) events.push(item);
    });
    projects.forEach((project) => {
        if (project.due_date) {
            const item = makeEvent({
                id: project.project_id, type: 'project-deadline', projectName: project.name,
                title: `${project.name} deadline`, description: 'Project deadline', date: project.due_date
            });
            if (item) events.push(item);
        }
    });
    sprints.rows.forEach((row) => {
        const projectName = projectById.get(row.project_id).name;
        if (row.start_date) {
            const item = makeEvent({
                id: `${row.id}:start`, type: 'sprint-milestone', projectName,
                title: `${row.name} starts`, description: row.description, date: row.start_date
            });
            if (item) events.push(item);
        }
        if (row.due_date) {
            const item = makeEvent({
                id: `${row.id}:due`, type: 'sprint-milestone', projectName,
                title: `${row.name} due`, description: `${row.description}\nStatus: ${row.status}`, date: row.due_date
            });
            if (item) events.push(item);
        }
    });
    return events;
}

function hashEvent(event) {
    return crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex');
}

async function withGoogleSyncLock(firebaseUid, fn) {
    if (syncLocks.has(firebaseUid)) {
        const error = new Error('A Google Calendar sync is already running for this account.');
        error.status = 409;
        throw error;
    }
    syncLocks.add(firebaseUid);
    let client;
    let locked = false;
    try {
        client = await pool.connect();
        const result = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [`google-calendar:${firebaseUid}`]);
        locked = result.rows[0]?.locked;
        if (!locked) {
            const error = new Error('A Google Calendar sync is already running for this account.');
            error.status = 409;
            throw error;
        }
        return await fn();
    } finally {
        if (locked && client) await client.query('SELECT pg_advisory_unlock(hashtext($1))', [`google-calendar:${firebaseUid}`]).catch(() => {});
        if (client) client.release();
        syncLocks.delete(firebaseUid);
    }
}

async function syncGoogleCalendar(firebaseUid) {
    return withGoogleSyncLock(firebaseUid, async () => {
        const connection = await getConnection(firebaseUid);
        if (!connection) {
            const error = new Error('Connect a Google Calendar account first.');
            error.status = 409;
            throw error;
        }
        const events = await loadCollabEvents(firebaseUid);
        const token = await refreshAccessToken(connection);
        const mappingResult = await query(
            `SELECT collab_item_type, collab_item_id, google_calendar_id, google_event_id, source_hash
             FROM google_calendar_event_mappings WHERE firebase_uid = $1`, [firebaseUid]
        );
        const mappings = new Map(mappingResult.rows.map((row) => [`${row.collab_item_type}:${row.collab_item_id}`, row]));
        const currentKeys = new Set(events.map((item) => item.key));
        const stats = { created: 0, updated: 0, deleted: 0, unchanged: 0, failed: 0, errors: [] };

        for (const item of events) {
            const hash = hashEvent(item.event);
            const mapping = mappings.get(item.key);
            if (mapping?.source_hash === hash) {
                stats.unchanged += 1;
                continue;
            }
            const calendarId = mapping?.google_calendar_id || connection.calendar_id || 'primary';
            const base = `${GOOGLE_API}/calendars/${encodeURIComponent(calendarId)}/events`;
            try {
                let result;
                if (mapping) {
                    result = await googleRequest(token, `${base}/${encodeURIComponent(mapping.google_event_id)}`, 'PATCH', item.event);
                    if (result.notFound) result = await googleRequest(token, base, 'POST', item.event);
                } else {
                    result = await googleRequest(token, base, 'POST', item.event);
                }
                const eventId = result.id || mapping?.google_event_id;
                if (!eventId) throw new Error('Google Calendar did not return an event ID.');
                await query(
                    `INSERT INTO google_calendar_event_mappings (
                        firebase_uid, collab_item_type, collab_item_id, google_calendar_id,
                        google_event_id, source_hash, last_synced_at, sync_status
                     ) VALUES ($1,$2,$3,$4,$5,$6,NOW(),'synced')
                     ON CONFLICT (firebase_uid, collab_item_type, collab_item_id)
                     DO UPDATE SET google_calendar_id = EXCLUDED.google_calendar_id,
                        google_event_id = EXCLUDED.google_event_id, source_hash = EXCLUDED.source_hash,
                        last_synced_at = NOW(), sync_status = 'synced'`,
                    [firebaseUid, item.type, item.id, calendarId, eventId, hash]
                );
                if (mapping) stats.updated += 1;
                else stats.created += 1;
            } catch (error) {
                stats.failed += 1;
                stats.errors.push(`${item.type} ${item.id}: ${error.message}`);
            }
        }

        for (const [key, mapping] of mappings) {
            if (currentKeys.has(key)) continue;
            try {
                const calendarId = mapping.google_calendar_id || connection.calendar_id || 'primary';
                const result = await googleRequest(
                    token,
                    `${GOOGLE_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(mapping.google_event_id)}`,
                    'DELETE'
                );
                if (result.notFound || !result) {
                    // A successful Google DELETE has no response body.
                }
                await query(
                    `DELETE FROM google_calendar_event_mappings
                     WHERE firebase_uid = $1 AND collab_item_type = $2 AND collab_item_id = $3`,
                    [firebaseUid, mapping.collab_item_type, mapping.collab_item_id]
                );
                stats.deleted += 1;
            } catch (error) {
                stats.failed += 1;
                stats.errors.push(`delete ${key}: ${error.message}`);
            }
        }
        return { ...stats, total: events.length, googleEmail: connection.google_email };
    });
}

async function getGoogleCalendarStatus(firebaseUid) {
    const connection = await getConnection(firebaseUid);
    return connection ? {
        connected: true,
        email: connection.google_email,
        connectedAt: connection.connected_at,
        calendarId: connection.calendar_id
    } : { connected: false, email: null };
}

async function disconnectGoogleCalendar(firebaseUid) {
    const connection = await getConnection(firebaseUid);
    if (!connection) return;
    try {
        await postForm(GOOGLE_REVOKE, { token: decryptToken(connection.encrypted_refresh_token) });
    } catch {
        // Remove local credentials and mappings even if Google's revoke endpoint is unavailable.
    }
    await query('DELETE FROM google_calendar_connections WHERE firebase_uid = $1', [firebaseUid]);
}

async function syncAllConnectedGoogleCalendars() {
    const result = await query('SELECT firebase_uid FROM google_calendar_connections');
    for (const row of result.rows) {
        try {
            await syncGoogleCalendar(row.firebase_uid);
        } catch (error) {
            if (error.status !== 409) console.error('Background Google Calendar sync failed:', error.message);
        }
    }
}

module.exports = {
    createAuthorizationUrl,
    consumeOAuthState,
    finishAuthorization,
    getGoogleCalendarStatus,
    disconnectGoogleCalendar,
    syncGoogleCalendar,
    syncAllConnectedGoogleCalendars
};
