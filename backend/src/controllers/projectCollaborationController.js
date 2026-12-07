const { randomUUID } = require('node:crypto');
const { pool } = require('../config/db');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const allowedTypes = new Set(['blocker', 'help_request', 'project_update', 'date_change_request']);
const titles = {
    blocker: 'Project blocker reported',
    help_request: 'Project help requested',
    project_update: 'Project update posted',
    date_change_request: 'Deadline change suggested'
};

const getProjectAccess = async (client, projectId, firebaseUid) => {
    const result = await client.query(
        `
            SELECT project_id, name, creator_firebase_uid
            FROM projects p
            WHERE p.project_id = $1
              AND (
                    p.creator_firebase_uid = $2
                    OR EXISTS (
                        SELECT 1 FROM project_invitations invitation
                        WHERE invitation.project_id = p.project_id
                          AND invitation.invited_firebase_uid = $2
                          AND invitation.status = 'accepted'
                    )
              )
        `,
        [projectId, firebaseUid]
    );
    return result.rows[0] || null;
};

const getProjectCollaborationUpdates = async (req, res) => {
    let client;
    try {
        client = await pool.connect();
        const project = await getProjectAccess(client, req.params.projectId, req.firebaseUid);
        if (!project) {
            return res.status(404).json({ success: false, message: 'Project not found.' });
        }
        const result = await client.query(
            `
                SELECT collaboration_update.update_id, collaboration_update.project_id,
                       collaboration_update.task_id, collaboration_update.update_type,
                       collaboration_update.body, collaboration_update.requested_due_date,
                       collaboration_update.created_at, collaboration_update.recipient_firebase_uid,
                       collaboration_update.withdrawn_at,
                       collaboration_update.author_firebase_uid,
                       COALESCE(
                           NULLIF(profile.full_name, ''),
                           NULLIF(author_invitation.invited_name, ''),
                           NULLIF(profile.email, ''),
                           NULLIF(author_invitation.invited_email, ''),
                           CASE
                               WHEN collaboration_update.author_firebase_uid = project.creator_firebase_uid
                               THEN COALESCE(NULLIF(project.creator_name, ''), NULLIF(project.creator_email, ''))
                           END,
                           'Project member'
                       ) AS author_name,
                       task.title AS task_title
                FROM project_collaboration_updates collaboration_update
                JOIN projects project ON project.project_id = collaboration_update.project_id
                LEFT JOIN user_profiles profile
                  ON profile.firebase_uid = collaboration_update.author_firebase_uid
                                LEFT JOIN LATERAL (
                                        SELECT invited_name, invited_email
                                        FROM project_invitations
                                        WHERE project_id = collaboration_update.project_id
                                            AND invited_firebase_uid = collaboration_update.author_firebase_uid
                                            AND status = 'accepted'
                                        ORDER BY responded_at DESC NULLS LAST, created_at DESC
                                        LIMIT 1
                                ) author_invitation ON TRUE
                LEFT JOIN project_tasks task ON task.task_id = collaboration_update.task_id
                WHERE collaboration_update.project_id = $1
                  AND (
                        collaboration_update.recipient_firebase_uid IS NULL
                        OR collaboration_update.recipient_firebase_uid = $2
                        OR collaboration_update.author_firebase_uid = $2
                  )
                ORDER BY collaboration_update.created_at DESC
                LIMIT 10
            `,
            [project.project_id, req.firebaseUid]
        );
        return res.status(200).json({ success: true, data: { updates: result.rows } });
    } catch (error) {
        console.error('Get project collaboration updates error:', error);
        return res.status(500).json({ success: false, message: 'Project updates could not be loaded.' });
    } finally {
        client?.release();
    }
};

const withdrawProjectHelpRequest = async (req, res) => {
    if (!uuidPattern.test(req.params.updateId)) {
        return res.status(400).json({ success: false, message: 'The help request ID is invalid.' });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const project = await getProjectAccess(client, req.params.projectId, req.firebaseUid);
        if (!project) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Project not found.' });
        }

        const withdrawn = await client.query(
            `
                UPDATE project_collaboration_updates
                SET withdrawn_at = NOW()
                WHERE update_id = $1::uuid
                  AND project_id = $2
                  AND author_firebase_uid = $3
                  AND update_type = 'help_request'
                  AND withdrawn_at IS NULL
                RETURNING update_id, withdrawn_at, recipient_firebase_uid
            `,
            [req.params.updateId, project.project_id, req.firebaseUid]
        );
        if (!withdrawn.rowCount) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Active help request not found.' });
        }

        const update = withdrawn.rows[0];
        await client.query(
            `
                DELETE FROM notifications AS notification_to_delete
                WHERE notification_to_delete.project_id = $2
                  AND (
                        notification_to_delete.related_collaboration_update_id = $1::uuid
                        OR (
                            notification_to_delete.related_collaboration_update_id IS NULL
                            AND EXISTS (
                                SELECT 1
                                FROM project_collaboration_updates request
                                WHERE request.update_id = $1::uuid
                                  AND POSITION(request.body IN notification_to_delete.detail) > 0
                                  AND (
                                      (notification_to_delete.type = 'project_help_request'
                                          AND notification_to_delete.created_at = request.created_at)
                                      OR (notification_to_delete.type = 'project_help_request_withdrawn'
                                          AND notification_to_delete.created_at = request.withdrawn_at)
                                  )
                            )
                        )
                  )
            `,
            [update.update_id, project.project_id]
        );
        await client.query('COMMIT');
        return res.status(200).json({
            success: true,
            data: { update: { update_id: update.update_id, withdrawn_at: update.withdrawn_at } }
        });
    } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        console.error('Withdraw project help request error:', error);
        return res.status(500).json({ success: false, message: 'The help request could not be withdrawn.' });
    } finally {
        client?.release();
    }
};

const createProjectCollaborationUpdate = async (req, res) => {
    const type = typeof req.body?.type === 'string' ? req.body.type : '';
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    const taskId = typeof req.body?.taskId === 'string' ? req.body.taskId : null;
    const recipientFirebaseUid = typeof req.body?.recipientFirebaseUid === 'string'
        ? req.body.recipientFirebaseUid.trim() || null
        : null;
    const requestedDueDate = typeof req.body?.requestedDueDate === 'string'
        ? req.body.requestedDueDate
        : null;
    const parsedRequestedDate = requestedDueDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDueDate)
        ? new Date(`${requestedDueDate}T00:00:00.000Z`)
        : null;
    const validRequestedDate = Boolean(
        parsedRequestedDate &&
        !Number.isNaN(parsedRequestedDate.getTime()) &&
        parsedRequestedDate.toISOString().slice(0, 10) === requestedDueDate
    );
    if (!allowedTypes.has(type) || !body || body.length > 2000 ||
        (taskId && !uuidPattern.test(taskId)) ||
        (['blocker', 'date_change_request'].includes(type) && !taskId) ||
        (type === 'date_change_request' && !validRequestedDate) ||
        (type !== 'date_change_request' && requestedDueDate) ||
        (type === 'help_request' && recipientFirebaseUid && recipientFirebaseUid.length > 128) ||
        (type !== 'help_request' && recipientFirebaseUid)) {
        return res.status(400).json({
            success: false,
            message: 'The project update details are invalid.'
        });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const project = await getProjectAccess(client, req.params.projectId, req.firebaseUid);
        if (!project) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Project not found.' });
        }

        let taskTitle = null;
        if (taskId) {
            const task = await client.query(
                'SELECT title FROM project_tasks WHERE project_id = $1 AND task_id = $2::uuid',
                [project.project_id, taskId]
            );
            if (!task.rowCount) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, message: 'Task not found in this project.' });
            }
            taskTitle = task.rows[0].title;
        }

        if (recipientFirebaseUid) {
            const member = await client.query(
                `
                    SELECT 1
                    FROM projects
                    WHERE project_id = $1 AND creator_firebase_uid = $2
                    UNION
                    SELECT 1
                    FROM project_invitations
                    WHERE project_id = $1
                      AND invited_firebase_uid = $2
                      AND status = 'accepted'
                    LIMIT 1
                `,
                [project.project_id, recipientFirebaseUid]
            );
            if (!member.rowCount || recipientFirebaseUid === req.firebaseUid) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, message: 'Choose another accepted project member.' });
            }
        }

        const authorName = req.firebaseUser?.name || req.firebaseUser?.displayName || req.firebaseEmail || 'A project member';
        const inserted = await client.query(
            `
                INSERT INTO project_collaboration_updates (
                    update_id, project_id, task_id, author_firebase_uid, recipient_firebase_uid,
                    update_type, body, requested_due_date
                )
                VALUES ($1, $2, $3::uuid, $4, $5, $6, $7, $8::date)
                RETURNING update_id, project_id, task_id, update_type, body,
                          requested_due_date, recipient_firebase_uid, author_firebase_uid, created_at
            `,
            [
                randomUUID(),
                project.project_id,
                taskId,
                req.firebaseUid,
                recipientFirebaseUid,
                type,
                body,
                requestedDueDate
            ]
        );
        const detail = `${authorName}: ${body}${taskTitle ? ` (Task: ${taskTitle})` : ''}${requestedDueDate ? ` (Suggested date: ${requestedDueDate})` : ''}`;
        await client.query(
            `
                INSERT INTO notifications (
                    recipient_firebase_uid, project_id, type, title, detail, avatar, tone_class,
                    related_collaboration_update_id
                )
                SELECT members.firebase_uid, $1, $2, $3, $4, '•', 'blue-bg', $7::uuid
                FROM (
                    SELECT creator_firebase_uid AS firebase_uid
                    FROM projects WHERE project_id = $1
                    UNION
                    SELECT invited_firebase_uid
                    FROM project_invitations
                    WHERE project_id = $1 AND status = 'accepted'
                ) members
                WHERE members.firebase_uid <> $5
                  AND ($6::text IS NULL OR members.firebase_uid = $6)
            `,
            [
                project.project_id,
                `project_${type}`,
                titles[type],
                detail,
                req.firebaseUid,
                recipientFirebaseUid,
                inserted.rows[0].update_id
            ]
        );
        await client.query('COMMIT');
        return res.status(201).json({
            success: true,
            data: {
                update: {
                    ...inserted.rows[0],
                    author_name: authorName,
                    task_title: taskTitle
                }
            }
        });
    } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        console.error('Create project collaboration update error:', error);
        return res.status(500).json({ success: false, message: 'Your project update could not be saved.' });
    } finally {
        client?.release();
    }
};

module.exports = {
    createProjectCollaborationUpdate,
    getProjectCollaborationUpdates,
    withdrawProjectHelpRequest
};
