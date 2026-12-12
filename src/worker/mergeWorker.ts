import { mergeHeartRateIntoTcx } from './tcxEngine';
import type { MergeWorkerRequest, MergeWorkerResponse } from './types';

interface DedicatedWorkerScopeLike {
  onmessage: ((event: MessageEvent<MergeWorkerRequest>) => void) | null;
  postMessage(message: MergeWorkerResponse): void;
}

const workerScope = self as unknown as DedicatedWorkerScopeLike;

workerScope.onmessage = (event: MessageEvent<MergeWorkerRequest>) => {
  const payload = event.data;
  if (!payload || payload.type !== 'MERGE_REQUEST') {
    return;
  }

  try {
    const result = mergeHeartRateIntoTcx(
      payload.tcxContent,
      payload.hrJsonContent,
      payload.options
    );
    workerScope.postMessage({
      type: 'MERGE_SUCCESS',
      result,
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Unbekannter Fehler bei der Verarbeitung in der Worker-Engine.';
    workerScope.postMessage({
      type: 'MERGE_ERROR',
      error: message,
    });
  }
};
