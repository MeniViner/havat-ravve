import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Place } from '../../../types';
import { connectionCurrent, sections, type Point, type Trail } from '../../../survey/model';
import { AppScreen } from '../../core';
import { Icon } from '../../kit';
import { PlaceGlyph, type DrawnTrail } from './SurveyMap';
import { startCompass } from '../../../survey/compass';
import { findRoute, HERE, SNAP_METERS, type Here, type RouteMode } from '../../../survey/route';
import type { Base } from '../../../survey/background';
import './mapWorkspace.css';
import { useMapKeyboard } from './mapKeyboard';

type Layer = 'places' | 'walk' | 'vehicle' | 'unknown' | 'current';
type Selection = { kind: 'place' | 'trail'; id: string };
type MapUI = {
  selected?: string;
  selectedTrail?: string;
  base: Base;
  onPlace: (id: string) => void;
  onTrail: (id: string) => void;
  panelOpen: boolean;
  panelRef: RefObject<HTMLDivElement | null>;
  layers: Partial<Record<Layer, boolean>>;
  route?: Point[];
  routeAccess?: Point[];
  heading?: number | null;
  rotationLocked?: boolean;
  northToken?: number;
  onBearing?: (deg: number) => void;
  onManualRotate?: () => void;
  onManualPan?: () => void;
};
type Props = {
  places: Place[];
  trails: DrawnTrail[];
  online: boolean;
  isDemo?: boolean;
  editing?: boolean;
  onToggleEdit?: () => void;
  panel?: ReactNode;
  onClosePanel?: () => void;
  dock?: ReactNode;
  toolbar?: ReactNode;
  hint?: ReactNode;
  onEditPlace?: (place: Place) => void;
  onEditTrail?: (trail: Trail) => void;
  onFocus: (points: Point[]) => void;
  onHome: () => void;
  onLocate?: () => void;
  here?: Here | null;
  onLocationDetails?: () => void;
  onOpenTools?: () => void;
  locationLabel?: string;
  locationDetail?: string;
  notice?: ReactNode;
  renderMap: (ui: MapUI) => ReactNode;
};
const baseNames: Record<Base, string> = {
  osm: 'מפת דרכים',
  aerial: 'תצלום אוויר',
  satellite: 'לוויין',
};
const layerNames: Record<Layer, [string, string]> = {
  places: ['מקומות בחווה', 'מקום בחווה'],
  walk: ['שבילי הליכה', 'שביל הליכה'],
  vehicle: ['שבילים שמתאימים לרכב', 'שביל מתאים לרכב'],
  unknown: ['שבילים ללא התאמה מאושרת', 'התאמה טרם אושרה'],
  current: ['הסקר הנוכחי', 'הסקר הנוכחי'],
};
function Glyph({ kind, size = 22 }: { kind: 'layers' | 'fit' | 'target' | 'trail' | 'map' | 'route'; size?: number }) {
  const paths = {
    layers: 'm3 8 9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
    fit: 'M8 4H4v4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4',
    target:
      'M12 2v3 M12 19v3 M2 12h3 M19 12h3 M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0z M13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z',
    trail: 'M5 19c0-6 13-2 13-8 0-4-10-1-10-5 M7 3l2 3-2 2',
    route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M8 17h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6',
    map: 'm3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16',
  };
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[kind]} />
    </svg>
  );
}

// Locate icons follow Google Maps for Android 25.39+: dot with a ring. Dark by default, blue only while own location is active with a valid fix.
// Shapes: Material "navigation" arrow for heading mode (Apache-2.0, Google LLC).
const LOC_DOT = 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z';
const LOC_HALO = 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 2a8 8 0 1 1 0 16 8 8 0 0 1 0-16z';
const LOC_ARROW = 'M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z';
function LocateGlyph({ state }: { state: 'idle' | 'located' | 'compass' }) {
  const d = state === 'compass' ? LOC_ARROW : LOC_DOT + LOC_HALO;
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" data-locate-state={state}>
      <path d={d} fillRule="evenodd" />
    </svg>
  );
}

export function MapPanel({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [title]);
  return (
    <section className="fm-panel" aria-labelledby={titleId}>
      <span className="fm-handle" aria-hidden="true" />
      <header className="fm-panel-head">
        <h2 id={titleId} ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <button className="fm-icon" aria-label="סגירה" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="fm-panel-body">{children}</div>
    </section>
  );
}

function trailLength(path: DrawnTrail) {
  let length = 0;
  const radians = Math.PI / 180;
  for (const group of sections(path.points)) {
    for (let i = 1; i < group.length; i++) {
      const a = group[i - 1],
        b = group[i];
      const h =
        Math.sin(((b.lat - a.lat) * radians) / 2) ** 2 +
        Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin(((b.lng - a.lng) * radians) / 2) ** 2;
      length += 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
    }
  }
  return length >= 1000
    ? (length / 1000).toLocaleString('he-IL', { maximumFractionDigits: 1 }) + ' ק״מ'
    : Math.round(length) + ' מ׳';
}

const routeReasons = {
  same: 'המוצא והיעד זהים.',
  origin: 'אין מסלול מאושר ממקום המוצא. אפשר לבחור מוצא אחר.',
  destination: 'אין מסלול מאושר אל היעד. אפשר לבחור יעד אחר.',
  stale: 'המיקום לא עדכני. אפשר לנסות שוב בעוד רגע.',
  vehicle: 'לנסיעה אי אפשר להתחיל מהמיקום שלך. אפשר לבחור נקודת מוצא אחרת.',
  weak: 'דיוק המיקום נמוך. אפשר לנסות שוב בשטח פתוח או לבחור נקודת מוצא אחרת.',
  offtrail: 'לא נמצא מסלול מהמיקום שלך. אפשר לבחור נקודת מוצא אחרת.',
  disconnected: 'לא נמצא מסלול בין שני המקומות.',
} as const;
function RoutePanel(p: {
  places: Place[];
  here?: Here | null;
  onLocate?: () => void;
  from: string;
  to: string;
  mode: RouteMode;
  result: ReturnType<typeof findRoute> | null;
  shown: boolean;
  onFrom: (v: string) => void;
  onTo: (v: string) => void;
  onMode: (v: RouteMode) => void;
  onSwap: () => void;
  onShow: () => void;
  onClear: () => void;
}) {
  const list = p.places.filter((x) => !x.archived).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const length = (m: number) =>
    m >= 1000 ? (m / 1000).toLocaleString('he-IL', { maximumFractionDigits: 1 }) + ' ק״מ' : Math.round(m / 5) * 5 + ' מ׳';
  return (
    <div className="fm-stack fm-route">
      <div className="fm-od">
        <div className="fm-od-rail" aria-hidden="true">
          <span className="fm-od-from" />
          <span className="fm-od-dots" />
          <svg viewBox="0 0 24 24" width="18" height="18" className="fm-od-to"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" /></svg>
        </div>
        <div className="fm-od-fields">
          <label className="fm-od-row">
            <span>מוצא</span>
            <select aria-label="מוצא" value={p.from} onChange={(e) => p.onFrom(e.target.value)}>
              <option value="">בחירת מוצא</option>
              <option value={HERE}>המיקום שלי{p.here ? '' : ' (לא זמין עדיין)'}</option>
              {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          <label className="fm-od-row">
            <span>יעד</span>
            <select aria-label="יעד" value={p.to} onChange={(e) => p.onTo(e.target.value)}>
              <option value="">בחירת יעד</option>
              {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
        </div>
        <button type="button" className="fm-od-swap" aria-label="החלפת מוצא ויעד" onClick={p.onSwap} disabled={(!p.from && !p.to) || p.from === HERE}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M16 17.01V10h-2v7.01h-3L15 21l4-3.99h-3zM9 3 5 6.99h3V14h2V6.99h3L9 3z" /></svg>
        </button>
      </div>
      {p.from === HERE && <span className="fm-od-note">המיקום שלי יכול לשמש רק כמוצא, ולכן אי אפשר להחליף.</span>}
      {p.from === HERE && !p.here && (
        <div className="fm-route-none" role="status">
          <span>אין מיקום עדכני מהמכשיר. צריך לאשר גישה למיקום ולחכות לקליטה.</span>
          {p.onLocate && <button type="button" className="fm-btn" onClick={p.onLocate}>הפעלת המיקום שלי</button>}
        </div>
      )}
      <div className="fm-mode" role="radiogroup" aria-label="דרך התנועה">
        {(['walk', 'vehicle'] as RouteMode[]).map((m) => (
          <label key={m} className={p.mode === m ? 'fm-mode-on' : ''}>
            <input type="radio" name="fm-route-mode" aria-label={m === 'walk' ? 'הליכה' : 'רכב'} checked={p.mode === m} onChange={() => p.onMode(m)} />
            {m === 'walk' ? 'הליכה' : 'רכב'}
          </label>
        ))}
      </div>
      {p.result?.ok ? (
        <div className="fm-route-result" role="status">
          <b>{length(p.result.meters)}</b>
          <small>
            מרחק לאורך שבילים מאושרים, בלי הערכת זמן
          </small>
          {p.result.startGap != null && (
            <small className="fm-route-gap">
              המסלול מתחיל בנקודה על השביל, כ־{Math.max(1, Math.round(p.result.startGap))} מ׳ ממך. הקו המקווקו לא נבדק ולא נכלל במרחק.
            </small>
          )}
          <button type="button" className="fm-btn" onClick={p.onShow}>מיקוד במסלול</button>
        </div>
      ) : p.result ? (
        <p className="fm-route-none" role="status">
          {routeReasons[p.result.reason]}
          {p.result.reason === 'offtrail' && p.result.nearest != null && ' השביל הקרוב ביותר במרחק ' + Math.round(p.result.nearest) + ' מ׳.'}
        </p>
      ) : (
        <p className="fm-muted">בוחרים יעד, אחר כך מוצא (המיקום שלי או מקום אחר), ואז הליכה או רכב. על המפה יוצג רק המסלול שנבחר.</p>
      )}
      {(p.from || p.to || p.shown) && <button type="button" className="fm-swap" onClick={p.onClear}>ניקוי מסלול</button>}
    </div>
  );
}

function PlaceDetails({
  place,
  trails,
  onFocus,
  onRoute,
  onEdit,
  onTrail,
  showTrails,
}: {
  showTrails: boolean;
  place: Place;
  trails: DrawnTrail[];
  onFocus: () => void;
  onRoute: () => void;
  onEdit?: () => void;
  onTrail: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const linked = trails.filter(({ trail }) =>
    trail.connections?.some(
      (c) => c.target === 'place' && c.targetId === place.id && connectionCurrent(c, [place], [])
    )
  );
  return (
    <div className="fm-stack">
      <div className="fm-detail-kind">
        <span className="fm-key">
          <PlaceGlyph icon={place.icon || 'pin'} />
        </span>
        <b>מקום בחווה</b>
      </div>
      {place.photo && <img className="fm-place-photo" src={place.photo} alt={'תמונה של ' + place.name} />}
      {expanded && (
        <>
          <div>
            <small>נקודה במפה</small>
            <div className="fm-coordinates">
              <bdi>
                {place.lat.toFixed(5)}, {place.lng.toFixed(5)}
              </bdi>
            </div>
          </div>
          {!showTrails ? null : linked.length ? (
            <div>
              <small>שבילים שמתחברים למקום</small>
              {linked.map(({ trail }) => (
                <button className="fm-related" key={trail.id} onClick={() => onTrail(trail.id)}>
                  {trail.name}
                </button>
              ))}
            </div>
          ) : (
            <p className="fm-muted">אין חיבור שמור לקצה שביל.</p>
          )}
        </>
      )}
      <div className="fm-pair">
        <button className="fm-btn" onClick={onFocus}>
          <Glyph kind="target" />
          מיקוד במפה
        </button>
        <button className="fm-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Icon name="chevron-down" />
          {expanded ? 'פחות פרטים' : 'עוד פרטים'}
        </button>
      </div>
      <button className="fm-btn fm-primary" onClick={onRoute}>
        <Glyph kind="route" size={18} />
        מסלול לכאן
      </button>
      {onEdit && (
        <button className="fm-btn" onClick={onEdit}>
          <Icon name="edit" />
          עריכת המקום
        </button>
      )}
    </div>
  );
}

function TrailDetails({
  path,
  places,
  trails,
  onFocus,
  onEdit,
}: {
  path: DrawnTrail;
  places: Place[];
  trails: DrawnTrail[];
  onFocus: () => void;
  onEdit?: () => void;
}) {
  const { trail, points } = path;
  const linked = new Set<string>();
  const trailDocs = trails.map((t) => t.trail);
  for (const c of trail.connections ?? []) {
    if (!connectionCurrent(c, places, trailDocs)) continue;
    const target = (c.target === 'place' ? places : trailDocs).find((t) => t.id === c.targetId);
    if (target) linked.add(target.name);
  }
  return (
    <div className="fm-stack">
      {points.length ? (
        <div className="fm-metrics">
          <span>
            <b>{trailLength(path)}</b>
            <small>אורך התוואי</small>
          </span>
          <span>
            <b>{sections(points).length}</b>
            <small>מקטעים</small>
          </span>
        </div>
      ) : (
        <p className="fm-muted">נקודות השביל עדיין לא נטענו.</p>
      )}
      {(
        [
          'walk',
          'vehicle',
          ...(trail.modes?.includes('bike') || trail.unsuitableModes?.includes('bike') ? ['bike'] : []),
        ] as const
      ).map((mode) => (
        <div key={mode} className="fm-mode">
          <span>{mode === 'walk' ? 'הליכה' : mode === 'vehicle' ? 'רכב' : 'אופניים'}</span>
          <b>
            {trail.modes?.some((m) => m === mode)
              ? 'מתאים'
              : trail.unsuitableModes?.some((m) => m === mode)
                ? 'אינו מתאים'
                : 'טרם נקבע'}
          </b>
        </div>
      ))}
      <small>{linked.size ? 'מתחבר אל ' + [...linked].join(' · ') : 'אין חיבורים שמורים לקצות השביל.'}</small>
      <button className="fm-btn" disabled={!points.length} onClick={onFocus}>
        <Glyph kind="fit" />
        הצגת כל השביל
      </button>
      {onEdit && (
        <button className="fm-btn fm-primary" onClick={onEdit}>
          <Icon name="edit" />
          עריכת השביל
        </button>
      )}
    </div>
  );
}

function MapSearch({
  places,
  trails,
  onSelect,
}: {
  places: Place[];
  trails: DrawnTrail[];
  onSelect: (choice: Selection) => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const withTrails = trails.length > 0;
  const results = [
    ...places.map((p) => ({ id: p.id, name: p.name, kind: 'place' as const })),
    ...trails.map(({ trail }) => ({ id: trail.id, name: trail.name, kind: 'trail' as const })),
  ].filter((row) => row.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const choose = (choice: Selection) => {
    setOpen(false);
    setQuery('');
    setActive(-1);
    onSelect(choice);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.key !== '/' ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable]'))
      )
        return;
      e.preventDefault();
      setOpen(true);
      input.current?.focus();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (open && active >= 0)
      document.getElementById(resultsId + '-' + active)?.scrollIntoView({ block: 'nearest' });
  }, [active, open, resultsId]);
  return (
    <div
      className="fm-search"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <div className="fm-search-field">
        <Icon name="search" size={22} />
        <input
          ref={input}
          role="combobox"
          aria-autocomplete="list"
          aria-controls={resultsId}
          aria-expanded={open}
          aria-activedescendant={open && active >= 0 ? resultsId + '-' + active : undefined}
          aria-label={withTrails ? 'חיפוש מקום או שביל בחווה' : 'חיפוש מקום בחווה'}
          autoComplete="off"
          placeholder={withTrails ? 'חיפוש מקום או שביל בחווה' : 'חיפוש מקום בחווה'}
          value={query}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setOpen(false);
              input.current?.blur();
              return;
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOpen(true);
              setActive((a) =>
                results.length
                  ? a < 0
                    ? e.key === 'ArrowDown'
                      ? 0
                      : results.length - 1
                    : (a + results.length + (e.key === 'ArrowDown' ? 1 : -1)) % results.length
                  : -1
              );
            }
            if (e.key === 'Enter' && open && results.length) {
              e.preventDefault();
              choose(results[active] || results[0]);
            }
          }}
        />
        {query ? (
          <button
            className="fm-icon"
            aria-label="ניקוי החיפוש"
            onClick={() => {
              setQuery('');
              setActive(-1);
              input.current?.focus();
            }}
          >
            <Icon name="close" size={18} />
          </button>
        ) : (
          <kbd>/</kbd>
        )}
      </div>
      {open && (
        <div className="fm-results" id={resultsId} role="listbox" aria-label="תוצאות חיפוש">
          {results.map((r, i) => (
            <button
              role="option"
              aria-selected={active === i}
              id={resultsId + '-' + i}
              key={r.kind + r.id}
              tabIndex={-1}
              className="fm-result"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(r)}
            >
              <span className="fm-key">
                {r.kind === 'place' ? <Icon name="pin" size={19} /> : <Glyph kind="trail" />}
              </span>
              <span>
                <b>{r.name}</b>
                <small>{r.kind === 'place' ? 'מקום בחווה' : 'שביל בחווה'}</small>
              </span>
              <Icon name="chevron" size={16} />
            </button>
          ))}
          {!results.length && (
            <p className="fm-muted">
              {query.trim() ? withTrails ? 'לא נמצאו מקומות או שבילים בשם הזה.' : 'לא נמצא מקום בשם הזה.' : withTrails ? 'עדיין אין מקומות או שבילים להצגה.' : 'עדיין אין מקומות להצגה.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function MapWorkspace(p: Props) {
  useMapKeyboard();
  const [selection, setSelection] = useState<Selection | 'layers' | 'route' | null>(null);
  const [routeFrom, setRouteFrom] = useState('');
  const [routeTo, setRouteTo] = useState('');
  const [routeMode, setRouteMode] = useState<RouteMode>('walk');
  const [bearing, setBearing] = useState(0);
  const [heading, setHeading] = useState<number | null>(null);
  const [compass, setCompass] = useState(false);
  const [northToken, setNorthToken] = useState(0);
  const [compassNote, setCompassNote] = useState('');
  const locked = !!p.editing || !!p.dock;
  useEffect(() => {
    if (locked && compass) endCompass();
  }, [locked, compass]);
  // Only a tap the user made can leave a note (sensor refused, none available). It clears itself and on a tap.
  useEffect(() => {
    if (!compassNote) return;
    const id = window.setTimeout(() => setCompassNote(''), 4000);
    return () => window.clearTimeout(id);
  }, [compassNote]);
  const [locateStep, setLocateStep] = useState(0);
  const stopCompass = useRef<(() => void) | null>(null);
  const endCompass = () => {
    stopCompass.current?.();
    stopCompass.current = null;
    setCompass(false);
    setHeading(null);
  };
  useEffect(() => () => stopCompass.current?.(), []);
  useEffect(() => {
    if (!p.here && compass) endCompass();
  }, [p.here, compass]);
  // A hand turn or drag ends compass mode and following. The map stays where the user left it, nothing re-enters
  // by itself: the next location tap recenters and follows, the one after turns compass mode on again.
  const manualMove = () => {
    if (compass) endCompass();
    setLocateStep(0);
  };
  const locateClick = async () => {
    dismissHint();
    setCompassNote('');
    if (compass) { endCompass(); setLocateStep(1); return; }
    if (locateStep === 1 && p.here && locked) {
      setCompassNote('במצב עריכה המפה נשארת עם צפון למעלה, כדי שהנקודות יישמרו במקום המדויק.');
      return;
    }
    if (locateStep === 1 && p.here) {
      const started = await startCompass((deg) => setHeading(deg));
      if (!started.ok) {
        setCompassNote(started.reason === 'denied' ? 'לא אושרה גישה לחיישן הכיוון. אפשר לאשר בהגדרות המכשיר.' : 'במכשיר הזה אין חיישן כיוון זמין, אפשר לסובב את המפה בשתי אצבעות.');
        return;
      }
      stopCompass.current = started.stop;
      setCompass(true);
      setSelection(null);
      p.onLocate?.();
      return;
    }
    setLocateStep(1);
    run(p.onLocate);
  };
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    setTick(Date.now());
    if (selection !== 'route' && !routeFrom) return;
    const id = window.setInterval(() => setTick(Date.now()), 3000);
    return () => window.clearInterval(id);
  }, [selection, routeFrom, p.here]);
  // The trail network is routing data. It stays hidden unless an admin turns it on (or is editing).
  const admin = !!p.onToggleEdit;
  const [layers, setLayers] = useState<MapUI['layers']>({ walk: false, vehicle: false, unknown: false });
  const trailsOn = layers.walk === true || layers.vehicle === true || layers.unknown === true;
  const shownLayers = p.editing ? { ...layers, walk: true, vehicle: true, unknown: true } : layers;
  const [base,setBase] = useState<Base>(() => {
    try {
      const saved = localStorage.getItem('farm-map-background');
      return saved === 'osm' || saved === 'satellite' ? saved : 'aerial';
    } catch { return 'aerial'; }
  });
  const [hint,setHint] = useState(() => {
    try { return !localStorage.getItem('farm-map-location-hint'); } catch { return true; }
  });
  function chooseBase(value: Base) {
    setBase(value);
    try {localStorage.setItem('farm-map-background',value);} catch {}
  }
  function dismissHint() {
    setHint(false);
    try {localStorage.setItem('farm-map-location-hint','1');} catch {}
  }
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const place =
    selection && selection !== 'layers' && selection !== 'route' && selection.kind === 'place'
      ? p.places.find((q) => q.id === selection.id)
      : undefined;
  const path =
    selection && selection !== 'layers' && selection !== 'route' && selection.kind === 'trail'
      ? p.trails.find((q) => q.trail.id === selection.id)
      : undefined;
  const close = () => {
    if (!selection) p.onClosePanel?.();
    setSelection(null);
    if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
  };
  const pick = (choice: Selection) => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelection(choice);
    if (choice.kind === 'place') {
      const selectedPlace = p.places.find((v) => v.id === choice.id);
      if (selectedPlace) {
        setLayers((prev) => ({ ...prev, places: true }));
        p.onFocus([selectedPlace]);
      }
    } else {
      const selectedTrail = p.trails.find((v) => v.trail.id === choice.id);
      if (selectedTrail) {
        const key = selectedTrail.trail.modes?.includes('vehicle')
          ? 'vehicle'
          : selectedTrail.trail.modes?.includes('walk')
            ? 'walk'
            : 'unknown';
        setLayers((prev) => ({ ...prev, [key]: true }));
        if (selectedTrail.points.length) p.onFocus(selectedTrail.points);
      }
    }
  };
  const run = (act?: () => void) => {
    setSelection(null);
    act?.();
  };
  const layerKeys = Object.keys(layerNames) as Layer[];
  const routeResult = useMemo(
    () => (routeFrom && routeTo && !(routeFrom === HERE && !p.here) ? findRoute(p.places, p.trails, routeFrom, routeTo, routeMode, p.here, tick) : null),
    [p.places, p.trails, routeFrom, routeTo, routeMode, p.here, tick]
  );
  const shownRoute = routeResult?.ok ? routeResult : null;
  const routeKey = shownRoute ? JSON.stringify([shownRoute.points, shownRoute.access ?? null]) : '';
  const routePoints = useMemo(() => (shownRoute ? shownRoute.points : undefined), [routeKey]);
  const routeAccess = useMemo(() => (shownRoute ? shownRoute.access : undefined), [routeKey]);
  const panel =
    selection === 'route' ? (
      <MapPanel title="מסלול בחווה" onClose={close}>
        <RoutePanel
          places={p.places}
          here={p.here}
          onLocate={p.onLocate ? () => run(p.onLocate) : undefined}
          from={routeFrom}
          to={routeTo}
          mode={routeMode}
          result={routeResult}
          shown={!!routeResult?.ok}
          onFrom={(v) => { setRouteFrom(v); }}
          onTo={(v) => { setRouteTo(v); }}
          onMode={(v) => { setRouteMode(v); }}
          onSwap={() => { setRouteFrom(routeTo); setRouteTo(routeFrom); }}
          onShow={() => {
            if (routeResult?.ok) p.onFocus(routeResult.points);
            setSelection(null);
          }}
          onClear={() => { setRouteFrom(''); setRouteTo(''); }}
        />
      </MapPanel>
    ) : selection === 'layers' ? (
      <MapPanel title="שכבות המפה" onClose={close}>
        <div className="fm-base" role="radiogroup" aria-label="רקע המפה">
          {(['osm', 'aerial', 'satellite'] as Base[]).map((b) => (
            <label className={'fm-tile' + (base === b ? ' fm-tile-on' : '')} key={b}>
              <input
                type="radio"
                name="fm-base"
                aria-label={baseNames[b]}
                checked={base === b}
                onChange={() => chooseBase(b)}
              />
              <span className={'fm-tile-img fm-tile-' + b} aria-hidden="true" />
              <span className="fm-tile-name">{baseNames[b]}</span>
            </label>
          ))}
        </div>
        {layerKeys
          .filter((k) => (k === 'current' ? p.editing : k === 'places' || admin))
          .map((k) => (
            <label className="fm-layer" key={k}>
              <span className={'fm-swatch fm-' + k} />
              {layerNames[k][0]}
              <input
                type="checkbox"
                checked={layers[k] !== false}
                onChange={(e) => setLayers((prev) => ({ ...prev, [k]: e.target.checked }))}
              />
            </label>
          ))}
        {admin && <small>שבילי הסקר הם נתוני ניווט. כברירת מחדל הם מוסתרים, ורק מנהלים יכולים להציג אותם.</small>}
        <small>{base === 'aerial' ? 'מפ״י · תצלום אוויר מ־2015 · כשני מטר לפיקסל' :
          base === 'satellite' ? 'צילום לוויין · כעשרה מטרים לפיקסל. שנת הצילום מופיעה בתחתית המפה.' :
          'מפת דרכים · OpenStreetMap'}</small>
      </MapPanel>
    ) : place ? (
      <MapPanel title={place.name} onClose={close}>
        <PlaceDetails
          key={place.id}
          place={place}
          showTrails={admin}
          trails={p.trails}
          onFocus={() => p.onFocus([place])}
          onRoute={() => {
            setRouteTo(place.id);
            setRouteFrom(p.here && place.id !== '' ? HERE : '');
            setSelection('route');
          }}
          onTrail={(id) => pick({ kind: 'trail', id })}
          onEdit={p.editing && p.onEditPlace ? () => run(() => p.onEditPlace?.(place)) : undefined}
        />
      </MapPanel>
    ) : path ? (
      <MapPanel title={path.trail.name} onClose={close}>
        <TrailDetails
          path={path}
          places={p.places}
          trails={p.trails}
          onFocus={() => p.onFocus(path.points)}
          onEdit={p.editing && p.onEditTrail ? () => run(() => p.onEditTrail?.(path.trail)) : undefined}
        />
      </MapPanel>
    ) : (
      p.panel
    );
  const [lift, setLift] = useState(0);
  useEffect(() => {
    const el = panelRef.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) {
      setLift(0);
      return;
    }
    const measure = () =>
      setLift(getComputedStyle(el).bottom === '0px' ? Math.max(0, parent.clientHeight - el.offsetTop) : 0);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [!!panel]);
  return (
    <AppScreen className={'farm-map-workspace' + (p.toolbar ? ' map-home-framing' : '')} variant="plain">
      {p.toolbar ? (
        <header className={'fm-header' + (p.editing ? ' fm-header-edit' : '')}>{p.toolbar}</header>
      ) : (
        <h1 className="k-sr">מפת החווה</h1>
      )}
      <div
        className={'fm-viewport' + (panel ? ' fm-with-panel' : '') + (p.dock ? ' fm-with-dock' : '')}
        onKeyDown={(e) => {
          if (panel && e.key === 'Escape' && !e.defaultPrevented) {
            e.stopPropagation();
            close();
          }
        }}
      >
        <div className="fm-map-host">
          {p.renderMap({
            selected: place?.id,
            selectedTrail: path?.trail.id,
            onPlace: (id) => pick({ kind: 'place', id }),
            onTrail: (id) => pick({ kind: 'trail', id }),
            panelOpen: !!panel,
            panelRef,
            layers: shownLayers,
            route: routePoints,
            routeAccess,
            heading: compass && !locked ? heading : null,
            rotationLocked: locked,
            northToken,
            onBearing: setBearing,
            onManualRotate: manualMove,
            onManualPan: manualMove,
            base,
          })}
        </div>
        {!p.toolbar && (
          <>
            <MapSearch places={p.places} trails={admin && (p.editing || trailsOn) ? p.trails : []} onSelect={pick} />
              <button
                className="fm-viewswitch"
                title="שכבות המפה"
                aria-label="שכבות המפה"
                aria-expanded={selection === 'layers'}
                onClick={(e) => {
                  if (selection === 'layers') close();
                  else {
                    returnFocus.current = e.currentTarget;
                    setSelection('layers');
                  }
                }}
              >
                <Glyph kind="layers" size={19} />
              </button>
              <button
                className="fm-directions"
                title="מסלול בחווה"
                aria-label="מסלול בחווה"
                aria-expanded={selection === 'route'}
                onClick={(e) => {
                  if (selection === 'route') close();
                  else {
                    returnFocus.current = e.currentTarget;
                    setSelection('route');
                  }
                }}
              >
                <Glyph kind="route" size={19} />
              </button>
            {Math.abs(((bearing + 180) % 360) - 180) > 0.5 && (
              <button
                className="fm-north"
                title="צפון למעלה"
                aria-label="החזרת המפה לצפון"
                onClick={() => { endCompass(); setNorthToken((n) => n + 1); }}
              >
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" style={{ transform: 'rotate(' + bearing + 'deg)' }}>
                  <path d="M12 2l4 10h-8z" fill="#c0392b" />
                  <path d="M12 22l-4-10h8z" fill="#8a8f89" />
                </svg>
              </button>
            )}
            {compassNote && <p className="fm-compass-note" role="status" onClick={() => setCompassNote('')}>{compassNote}</p>}
            <div className="fm-rail">
              {p.onLocate && (
                <button
                  className="fm-icon fm-locate"
                  title="המיקום שלי"
                  aria-label="המיקום שלי"
                  aria-pressed={compass}
                  onClick={() => void locateClick()}
                >
                  <LocateGlyph state={compass ? 'compass' : locateStep === 1 && p.here ? 'located' : 'idle'} />
                </button>
              )}
              <button
                className="fm-icon fm-fit"
                title="מבט על החווה"
                aria-label="מבט על החווה"
                onClick={() => { endCompass(); setLocateStep(0); run(p.onHome); }}
              >
                <Glyph kind="fit" />
              </button>
            </div>
            {p.onToggleEdit && (
              <button
                className={'fm-editpill' + (p.editing ? ' fm-icon-active' : '') + (p.dock ? ' fm-editpill-up' : '')}
                style={lift ? {bottom: lift + 8} : undefined}
                aria-label={p.editing ? (p.dock ? 'חזרה למפה' : 'סיום עריכה') : 'עריכה למנהלים'}
                aria-pressed={!!p.editing}
                onClick={() => run(p.onToggleEdit)}
              >
                <Icon name={p.editing ? 'check' : 'edit'} size={16} />
                <span>{p.editing ? (p.dock ? 'חזרה למפה' : 'סיום עריכה') : 'עריכה למנהלים'}</span>
              </button>
            )}
            {p.editing && !panel && p.onOpenTools && (
              <button className="fm-btn fm-tools" onClick={() => run(p.onOpenTools)}>
                <Icon name="sliders" size={17} />
                כלי עריכה
              </button>
            )}
          </>
        )}
        {panel && (
          <div className="fm-sheet" ref={panelRef}>
            {panel}
          </div>
        )}
        {p.dock && <div className="fm-dock">{p.dock}</div>}
        {p.hint && <div className="fm-hint">{p.hint}</div>}
        {p.notice && (
          <div className="fm-notice" role="status">
            {p.notice}
          </div>
        )}
      </div>
    </AppScreen>
  );
}
