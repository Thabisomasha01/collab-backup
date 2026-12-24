export const CALL_AUDIO_STOP_EVENT = 'collab:call-audio-stop';

export function requestCallAudioStop(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CALL_AUDIO_STOP_EVENT));
  }
}