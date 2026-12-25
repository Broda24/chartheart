export const WIDGET_CATALOG_SCHEMA_VERSION = 1 as const;

/**
 * Placeholder registry. Widget definitions are added with the dashboard
 * specification work; the MVP skeleton only owns the package boundary.
 */
export function listRegisteredWidgets(): readonly string[] {
  return Object.freeze([]);
}
