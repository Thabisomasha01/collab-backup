const express = require('express');

const {
    createProjectCollaborationUpdate,
    getProjectCollaborationUpdates,
    withdrawProjectHelpRequest
} = require('../controllers/projectCollaborationController');
const {
    createProject,
    getProjects,
    getProject,
    updateProject,
    submitProjectSprint,
    reviewProjectSprint,
    deleteProject
} = require('../controllers/projectController');
const {
    addProjectSprintAttachments,
    createProjectSprint,
    deleteProjectSprint,
    getProjectSprintAttachment,
    getProjectSprints
} = require('../controllers/sprintController');
const {
    listProjectInvitations,
    revokeInvitation
} = require('../controllers/invitationController');
const {
    createProjectTask,
    createProjectTaskComment,
    deleteProjectTask,
    getProjectTaskDependencies,
    getProjectTaskComments,
    getProjectTaskDetails,
    getProjectTaskAttachment,
    getProjectTaskSubmissionAttachment,
    addProjectTaskAttachments,
    deleteProjectTaskAttachmentForUser,
    getProjectTasks,
    reviewProjectTaskSubmission,
    submitProjectTaskForReview,
    updateProjectTaskDependencies,
    updateProjectTaskAssignee,
    updateProjectTask,
    updateProjectTaskStatus
} = require('../controllers/taskController');
const {
    createMeetingChatMessage,
    createProjectMeetingActionItem,
    createMeeting,
    dispatchProjectMeetingActionItem,
    deleteMeeting,
    endProjectMeeting,
    getProjectMeetingActionItems,
    getProjectMeetingLiveStatus,
    getProjectMeetingNotes,
    getMeetingChatMessages,
    getMeetings,
    getMeteredMeetingToken,
    saveProjectMeetingNotes,
    updateProjectMeetingScreenShare
} = require('../controllers/meetingController');
const {
    createProjectReminder,
    getProjectReminders
} = require('../controllers/reminderController');
const {
    createProjectResource,
    deleteProjectResource,
    updateProjectResource,
    getProjectResources
} = require('../controllers/resourceController');
const {
    getProjectScratchpad,
    saveProjectScratchpad
} = require('../controllers/scratchpadController');
const {
    createProjectStickyNote,
    deleteProjectStickyNote,
    getProjectStickyNotes,
    updateProjectStickyNote
} = require('../controllers/projectStickyNoteController');
const {
    createProjectBoard,
    getBoard,
    getProjectBoards,
    inviteBoardMembers,
    deleteBoard,
    updateBoardSettings,
    saveBoard,
    toggleBoardNoteReaction
} = require('../controllers/brainstormController');

const {
    requireFirebaseAuth
} = require('../middleware/requireFirebaseAuth');

const router = express.Router();

router.use(requireFirebaseAuth);


router.post(
    '/',
    createProject
);

router.get(
    '/',
    getProjects
);

router.get('/:projectId/invitations', listProjectInvitations);
router.delete('/:projectId/invitations/:invitationId', revokeInvitation);
router.get('/:projectId/sprints', getProjectSprints);
router.post('/:projectId/sprints/:sprintId/attachments', addProjectSprintAttachments);
router.get(
    '/:projectId/sprints/:sprintId/attachments/:attachmentIndex',
    getProjectSprintAttachment
);
router.post('/:projectId/sprints', createProjectSprint);
router.delete('/:projectId/sprints/:sprintId', deleteProjectSprint);
router.get('/:projectId/tasks', getProjectTasks);
router.post('/:projectId/tasks', createProjectTask);
router.post('/:projectId/tasks/:taskId/submit-for-review', submitProjectTaskForReview);
router.post('/:projectId/tasks/:taskId/review-submission', reviewProjectTaskSubmission);
router.post('/:projectId/sprints/:sprintName/submit', submitProjectSprint);
router.post('/:projectId/sprints/:sprintName/complete', submitProjectSprint);
router.post('/:projectId/sprints/:sprintName/review', reviewProjectSprint);
router.get('/:projectId/tasks/:taskId/attachments/:attachmentIndex', getProjectTaskAttachment);
router.get('/:projectId/tasks/:taskId/submission-attachments/:attachmentIndex', getProjectTaskSubmissionAttachment);
router.post('/:projectId/tasks/:taskId/attachments', addProjectTaskAttachments);
router.delete('/:projectId/tasks/:taskId/attachments/:attachmentSource/:attachmentId', deleteProjectTaskAttachmentForUser);
router.get('/:projectId/tasks/:taskId', getProjectTaskDetails);
router.get('/:projectId/tasks/:taskId/comments', getProjectTaskComments);
router.post('/:projectId/tasks/:taskId/comments', createProjectTaskComment);
router.get('/:projectId/collaboration-updates', getProjectCollaborationUpdates);
router.post('/:projectId/collaboration-updates', createProjectCollaborationUpdate);
router.delete('/:projectId/collaboration-updates/:updateId', withdrawProjectHelpRequest);
router.get('/:projectId/tasks/:taskId/dependencies', getProjectTaskDependencies);
router.put('/:projectId/tasks/:taskId/dependencies', updateProjectTaskDependencies);
router.patch('/:projectId/sprints/:sprintId/tasks/:taskId/assignee', updateProjectTaskAssignee);
router.patch('/:projectId/tasks/:taskId/status', updateProjectTaskStatus);
router.put('/:projectId/tasks/:taskId', updateProjectTask);
router.delete('/:projectId/tasks/:taskId', deleteProjectTask);
router.get('/:projectId/meetings', getMeetings);
router.post('/:projectId/meetings', createMeeting);
router.post('/:projectId/meetings/:meetingId/token', getMeteredMeetingToken);
router.get('/:projectId/meetings/:meetingId/live-status', getProjectMeetingLiveStatus);
router.post('/:projectId/meetings/:meetingId/screen-share', updateProjectMeetingScreenShare);
router.post('/:projectId/meetings/:meetingId/end', endProjectMeeting);
router.get('/:projectId/meetings/:meetingId/messages', getMeetingChatMessages);
router.post('/:projectId/meetings/:meetingId/messages', createMeetingChatMessage);
router.get('/:projectId/meetings/:meetingId/notes', getProjectMeetingNotes);
router.put('/:projectId/meetings/:meetingId/notes', saveProjectMeetingNotes);
router.get('/:projectId/meetings/:meetingId/action-items', getProjectMeetingActionItems);
router.post('/:projectId/meetings/:meetingId/action-items', createProjectMeetingActionItem);
router.post('/:projectId/meetings/:meetingId/action-items/:actionItemId/dispatch', dispatchProjectMeetingActionItem);
router.delete('/:projectId/meetings/:meetingId', deleteMeeting);
router.get('/:projectId/reminders', getProjectReminders);
router.post('/:projectId/reminders', createProjectReminder);
router.get('/:projectId/resources', getProjectResources);
router.post('/:projectId/resources', createProjectResource);
router.put('/:projectId/resources/:resourceId', updateProjectResource);
router.delete('/:projectId/resources/:resourceId', deleteProjectResource);
router.get('/:projectId/scratchpad', getProjectScratchpad);
router.put('/:projectId/scratchpad', saveProjectScratchpad);
router.get('/:projectId/sticky-notes', getProjectStickyNotes);
router.post('/:projectId/sticky-notes', createProjectStickyNote);
router.put('/:projectId/sticky-notes/:noteId', updateProjectStickyNote);
router.delete('/:projectId/sticky-notes/:noteId', deleteProjectStickyNote);
router.get('/:projectId/brainstorm-boards', getProjectBoards);
router.post('/:projectId/brainstorm-boards', createProjectBoard);
router.get('/brainstorm-boards/:boardId', getBoard);
router.patch('/brainstorm-boards/:boardId', updateBoardSettings);
router.delete('/brainstorm-boards/:boardId', deleteBoard);
router.put('/brainstorm-boards/:boardId', saveBoard);
router.post('/brainstorm-boards/:boardId/notes/:noteId/reactions', toggleBoardNoteReaction);
router.post('/brainstorm-boards/:boardId/members', inviteBoardMembers);

router.get(
    '/:projectId',
    getProject
);

router.put(
    '/:projectId',
    updateProject
);
router.delete(
    '/:projectId',
    deleteProject
);


module.exports = router;