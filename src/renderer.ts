// Diffing sender: one HTTP request in flight, unchanged elements are never resent
// (so firmware-side text scrolling is not restarted).
import type { DisplayElement, Frame, SceneName } from './types.js';
import { COLOR, PRIORITY, SCREEN } from './config.js';
import { BACK_H, BACK_W } from './back.js';
import { clearApp, drawElements } from './device.js';

/**
 * A vanished element is "parked" instead of deleted: a 1x1 rectangle outside its display (outside the
 * bounds nothing is drawn). It must carry `border_width: 0` (the default border is white) and the
 * display of the element it replaces (back-display ids start with `k`).
 */
const parkElement = (id: string, isText: boolean): DisplayElement => {
  const back = id.charAt(0) === 'k';
  const x = back ? BACK_W : SCREEN.w;
  const y = back ? BACK_H : SCREEN.h;
  // The firmware refuses to change an element's type under the same id (HTTP 400), so a vanished text
  // is parked as an off-screen blank text and a vanished rectangle as an off-screen rectangle.
  if (isText) {
    return { id, type: 'text', display: back ? 'back' : undefined, align: 'top_left', x, y, text: ' ', font: 'small', color: COLOR.clear };
  }
  return {
    id, type: 'rectangle', display: back ? 'back' : undefined, align: 'top_left', x, y, width: 1, height: 1,
    fill: 'solid', fill_colors: [COLOR.clear], border_width: 0,
  };
};

export interface Renderer {
  submit(frame: Frame): void;
  dispose(): void;
}

export function createRenderer(appId: string, ledEnabled: boolean): Renderer {
  let desired: DisplayElement[] | null = null;
  let sent: Record<string, string> = {}; // id -> JSON of what the display currently shows
  let busy = false;
  let needClear = true;
  let lastScene: SceneName | null = null;
  let lastLed: string | null = null;
  let ledNext: string | null = null;
  let ledOk = ledEnabled;
  let disposed = false;

  function diff(target: DisplayElement[]): DisplayElement[] {
    const out: DisplayElement[] = [];
    const ids: Record<string, true> = {};
    for (const el of target) {
      ids[el.id] = true;
      if (sent[el.id] !== JSON.stringify(el)) out.push(el);
    }
    for (const id of Object.keys(sent)) {
      // Element vanished inside a scene (e.g. fewer sprite rectangles): park it invisibly.
      if (ids[id]) continue;
      const prev = sent[id] ?? '';
      const park = parkElement(id, prev.indexOf('"type":"text"') >= 0);
      if (prev !== JSON.stringify(park)) out.push(park);
    }
    return out;
  }

  async function pump(): Promise<void> {
    if (busy || disposed || !desired) return;
    const target = desired;
    busy = true;
    try {
      if (needClear) {
        await clearApp(appId);
        sent = {};
        needClear = false;
      }
      let batch = diff(target);
      // LED changed without a visible change: carry it on a harmless re-send of one element.
      if (batch.length === 0 && ledNext && ledOk && target[0]) batch = [target[0]];
      if (batch.length > 0) {
        const led = ledOk ? ledNext : null;
        try {
          await drawElements(appId, PRIORITY, batch, led);
        } catch (e) {
          if (!led) throw e;
          ledOk = false; // firmware rejected the LED field: never try again
          await drawElements(appId, PRIORITY, batch, null);
        }
        ledNext = null;
        for (const el of batch) sent[el.id] = JSON.stringify(el);
      }
    } catch (e) {
      console.error(appId + ': draw: ' + (e instanceof Error ? e.message : String(e))); // retried next tick
    } finally {
      busy = false;
      if (!disposed && desired !== target) void pump();
    }
  }

  return {
    submit(frame: Frame): void {
      if (frame.scene !== lastScene) {
        lastScene = frame.scene;
        needClear = true; // new scene -> start from a clean canvas
      }
      // The LED keeps its colour until told otherwise, so every change (incl. "off") is sent.
      if (frame.led !== lastLed) {
        lastLed = frame.led;
        ledNext = frame.led;
      }
      desired = frame.elements;
      void pump();
    },
    dispose(): void {
      disposed = true;
      desired = null;
    },
  };
}
