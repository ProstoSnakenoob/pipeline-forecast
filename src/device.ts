// Thin wrapper over the on-device HTTP API (http://localhost/api/...).
import type { DisplayElement } from './types.js';

const API = 'http://localhost/api';

function expectOk(res: Response, what: string): void {
  if (!res.ok) throw new Error(what + ' HTTP ' + String(res.status));
}

export async function drawElements(
  appId: string,
  priority: number,
  elements: DisplayElement[],
  ledColor: string | null,
): Promise<void> {
  const body: Record<string, unknown> = { application_name: appId, priority, elements };
  if (ledColor) body.led_notification_color = ledColor;
  const res = await fetch(API + '/display/draw', { method: 'POST', body: JSON.stringify(body) });
  expectOk(res, 'draw');
}

export async function clearApp(appId: string): Promise<void> {
  const res = await fetch(API + '/display/draw?application_name=' + encodeURIComponent(appId), {
    method: 'DELETE',
  });
  expectOk(res, 'clear');
}

/** Play a firmware sound ("shared/..." stock path). Failures are the caller's to handle. */
export async function playStock(appId: string, stockPath: string): Promise<void> {
  const res = await fetch(API + '/audio/play', {
    method: 'POST',
    body: JSON.stringify({ application_name: appId, stock_path: stockPath }),
  });
  expectOk(res, 'audio');
}

/** Returns the settings `values` object, or {} when unavailable. */
export async function readSettings(appId: string): Promise<Record<string, unknown>> {
  try {
    const res = await fetch(API + '/apps/settings?app_id=' + encodeURIComponent(appId));
    if (!res.ok) return {};
    const data = (await res.json()) as { values?: Record<string, unknown> } | null;
    return (data && data.values) || {};
  } catch (e) {
    console.error(appId + ': settings: ' + (e instanceof Error ? e.message : String(e)));
    return {};
  }
}
