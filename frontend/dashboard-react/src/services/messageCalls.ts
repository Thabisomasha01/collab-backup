import { api } from './api';

const conversationCallPath = (conversationId: string, callId?: string) => {
  const path = `/messages/conversations/${encodeURIComponent(conversationId)}/calls`;
  return callId ? `${path}/${encodeURIComponent(callId)}` : path;
};

export const messageCallsApi = {
  start(conversationId: string, callType: 'audio' | 'video') {
    return api.post(conversationCallPath(conversationId), { callType });
  },

  getActive() {
    return api.get('/messages/calls/active');
  },

  getHistory(conversationId: string, limit = 100) {
    return api.get(`${conversationCallPath(conversationId)}?limit=${limit}`);
  },

  markHistoryRead(conversationId: string) {
    return api.patch(`${conversationCallPath(conversationId)}/read`, {});
  },

  accept(conversationId: string, callId: string) {
    return api.post(`${conversationCallPath(conversationId, callId)}/accept`, {});
  },

  decline(conversationId: string, callId: string) {
    return api.post(`${conversationCallPath(conversationId, callId)}/decline`, {});
  },

  join(conversationId: string, callId: string) {
    return api.post(`${conversationCallPath(conversationId, callId)}/join`, {});
  },

  invite(conversationId: string, callId: string, payload: {
    projectId?: string | null;
    participantFirebaseUids: string[];
  }) {
    return api.post(`${conversationCallPath(conversationId, callId)}/invite`, payload);
  },

  end(conversationId: string, callId: string) {
    return api.post(`${conversationCallPath(conversationId, callId)}/end`, {});
  },

  markMissed(conversationId: string, callId: string) {
    return api.post(`${conversationCallPath(conversationId, callId)}/missed`, {});
  },

  leave(callId: string) {
    return api.post(`/messages/calls/${encodeURIComponent(callId)}/leave`, {});
  }
};