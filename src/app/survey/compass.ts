// Device compass heading (degrees clockwise from north) for the map's compass mode.
// Needs a real device sensor; iOS asks for permission and only from a user tap.
export type CompassStart =
  | { ok: true; stop: () => void }
  | { ok: false; reason: 'unsupported' | 'denied' };

type IosOrientation = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };

export function headingOf(e: DeviceOrientationEvent & { webkitCompassHeading?: number }): number | null {
  const ios = e.webkitCompassHeading;
  if (typeof ios === 'number' && Number.isFinite(ios)) return (ios + 360) % 360;
  // Android: only an absolute reading is relative to north; alpha counts counter-clockwise.
  if (e.absolute && typeof e.alpha === 'number' && Number.isFinite(e.alpha)) return (360 - e.alpha) % 360;
  return null;
}

export async function startCompass(onHeading: (deg: number) => void): Promise<CompassStart> {
  if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return { ok: false, reason: 'unsupported' };
  const api = window.DeviceOrientationEvent as IosOrientation;
  if (typeof api.requestPermission === 'function') {
    try {
      if ((await api.requestPermission()) !== 'granted') return { ok: false, reason: 'denied' };
    } catch {
      return { ok: false, reason: 'denied' };
    }
  }
  const handler = (e: Event) => {
    const h = headingOf(e as DeviceOrientationEvent);
    if (h != null) onHeading(h);
  };
  const names = ['deviceorientationabsolute', 'deviceorientation'] as const;
  for (const n of names) window.addEventListener(n, handler as EventListener, true);
  return { ok: true, stop: () => names.forEach((n) => window.removeEventListener(n, handler as EventListener, true)) };
}
