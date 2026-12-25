export const APP_NAME = "Chartheart" as const;

export const SERVICE_IDS = ["web", "server", "worker", "pinets-worker"] as const;

export type ServiceId = (typeof SERVICE_IDS)[number];

export function isServiceId(value: string): value is ServiceId {
  return (SERVICE_IDS as readonly string[]).includes(value);
}
