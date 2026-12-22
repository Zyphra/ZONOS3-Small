export type MicErrorKind = 'insecure' | 'denied' | 'unavailable';

const MESSAGES: Record<MicErrorKind, string> = {
  insecure: 'Microphone unavailable: open the studio on localhost (SSH port-forward) or https.',
  denied: 'Microphone access was denied: allow it in the browser’s site settings.',
  unavailable: 'No microphone found.',
};

export class MicError extends Error {
  constructor(readonly kind: MicErrorKind) {
    super(MESSAGES[kind]);
    this.name = 'MicError';
  }
}

/** A mono speech-tuned microphone stream. Throws MicError; a page that isn't a secure context fails first. */
export async function openMic(): Promise<MediaStream> {
  if (!window.isSecureContext) throw new MicError('insecure');
  if (!navigator.mediaDevices?.getUserMedia) throw new MicError('unavailable');
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (e) {
    const name = e instanceof DOMException ? e.name : '';
    throw new MicError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable');
  }
}

/** Stops every track of a stream (releases the mic indicator). */
export function closeMic(stream: MediaStream): void {
  for (const t of stream.getTracks()) t.stop();
}
