DELETE FROM notifications AS alert
USING project_collaboration_updates AS request
WHERE request.update_type = 'help_request'
  AND request.withdrawn_at IS NOT NULL
  AND alert.project_id = request.project_id
  AND (
        alert.related_collaboration_update_id = request.update_id
        OR (
            alert.related_collaboration_update_id IS NULL
            AND POSITION(request.body IN alert.detail) > 0
            AND (
                (alert.type = 'project_help_request' AND alert.created_at = request.created_at)
                OR (alert.type = 'project_help_request_withdrawn' AND alert.created_at = request.withdrawn_at)
            )
        )
  );

DELETE FROM project_collaboration_updates
WHERE update_type = 'help_request'
  AND withdrawn_at IS NOT NULL;

DELETE FROM notifications
WHERE type = 'project_help_request_withdrawn';