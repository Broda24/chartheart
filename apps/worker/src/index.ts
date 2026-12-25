export const WORKER_SERVICE_ID = "worker" as const;

export interface WorkerPlaceholder {
  readonly service: typeof WORKER_SERVICE_ID;
  readonly status: "placeholder";
}

export function describeWorker(): WorkerPlaceholder {
  return {
    service: WORKER_SERVICE_ID,
    status: "placeholder",
  };
}
