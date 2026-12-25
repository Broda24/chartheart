export const PINETS_WORKER_SERVICE_ID = "pinets-worker" as const;

export interface PineWorkerStatus {
  readonly service: typeof PINETS_WORKER_SERVICE_ID;
  readonly optional: true;
  readonly enabledByDefault: false;
}

export function getPineWorkerStatus(): PineWorkerStatus {
  return {
    service: PINETS_WORKER_SERVICE_ID,
    optional: true,
    enabledByDefault: false,
  };
}
