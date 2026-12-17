import { useState } from 'react';
import { Badge, Button, ButtonGroup, Card, Stack, Table } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { withoutRestrictions } from '../../../shared/constants';
import type { AttendeeRow, AttendeeStatus } from '../../../shared/types';
import { useAttendees } from '../../api/hooks';
import { SortableTh } from '../../components/SortableTh';
import { EditAttendance } from './EditAttendance';
import { ATTENDEE_COLUMNS, sortAttendees, type AttendeeColumn, type SortDir } from '../../lib/attendeeSort';

const FILTERS = ['all', 'registered', 'inProgress', 'notGoing'] as const;
type Filter = (typeof FILTERS)[number];
const STATUS_BADGE: Record<AttendeeStatus, string> = { registered: 'success', inProgress: 'warning', notGoing: 'secondary' };

/** Column titles (i18n keys), in the order of ATTENDEE_COLUMNS. */
const COLUMN_TITLE: Record<AttendeeColumn, string> = {
  name: 'm.attName', status: 'm.attStatusCol', registeredOn: 'm.attRegisteredOn', days: 'm.attDays', from: 'm.attFrom',
  travel: 'm.attTravel', room: 'm.attRoom', chef: 'm.attChef', kitchen: 'm.attKitchen', diet: 'm.attDiet',
};

/** Everyone who has started registering, by name (or by the column clicked), with their answers in short. */
export function Attendees() {
  const { t } = useTranslation();
  const list = useAttendees();
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<{ col: AttendeeColumn; dir: SortDir }>({ col: 'name', dir: 'asc' });
  // Whose answers the manager is changing (the edit dialog is open while set).
  const [editing, setEditing] = useState<AttendeeRow | null>(null);
  if (!list.data) return null;
  const sortBy = (col: AttendeeColumn) => setSort((s) => ({ col, dir: s.col === col && s.dir === 'asc' ? 'desc' : 'asc' }));
  const rows = list.data;
  const count = (f: Filter) => (f === 'all' ? rows.length : rows.filter((r) => r.status === f).length);
  const shown = sortAttendees(filter === 'all' ? rows : rows.filter((r) => r.status === filter), sort.col, sort.dir);
  // A day not answered yet shows as "?" next to the one that is ("Sat – ?").
  const day = (v: string | null) => (v ? t(`m.daysShort.${v}`, { defaultValue: v }) : '?');
  // "27 Nov" (en-GB: day before month, never the ambiguous 11/27).
  const date = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  return (
    <Stack gap={3}>
      <div className="d-flex align-items-center gap-3 flex-wrap mb-2">
        <h1 className="h3 mb-0 me-auto">{t('m.nav.attendees')}</h1>
        {/* Same size as the other pages' header buttons (Export), so it lines up with them. */}
        <ButtonGroup aria-label={t('m.attFilter')}>
          {FILTERS.map((f) => (
            <Button key={f} variant={filter === f ? 'primary' : 'outline-primary'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t(f === 'all' ? 'm.attAll' : `m.attStatus.${f}`)} <span className="opacity-75">{count(f)}</span>
            </Button>
          ))}
        </ButtonGroup>
      </div>
      <Card>
        {shown.length === 0 ? <Card.Body>{t('m.attEmpty')}</Card.Body> : (
          <Table hover responsive className="mb-0 mgr-table attendee-table align-middle">
            <thead>
              <tr>
                {/* Every title sorts by its column (a button, so the keyboard works too); again reverses. */}
                {ATTENDEE_COLUMNS.map((col) => <SortableTh key={col} label={t(COLUMN_TITLE[col])} on={sort.col === col} dir={sort.dir} onSort={() => sortBy(col)} />)}
                <th><span className="visually-hidden">{t('m.attActions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.email} className={r.status === 'notGoing' ? 'text-body-secondary' : undefined}>
                  {/* The name everyone sees (no email: only the Employees page shows those); the registration date next to the badge. */}
                  <td className="text-nowrap"><Name r={r} /></td>
                  <td><Badge bg={STATUS_BADGE[r.status]}>{t(`m.attStatus.${r.status}`)}</Badge></td>
                  {/* When the registration was submitted; the time shows on hover. */}
                  <td title={r.status === 'registered' && r.submittedAt ? t('m.attSubmittedOn', { date: new Date(r.submittedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) }) : undefined}>
                    {r.status === 'registered' && r.submittedAt ? date(r.submittedAt) : <span className="text-body-secondary">—</span>}
                  </td>
                  {r.status === 'notGoing' ? <td colSpan={7} /> : (
                    <>
                      <td className="text-nowrap">{r.arrive || r.depart ? `${day(r.arrive)} – ${day(r.depart)}` : '—'}</td>
                      <td>{r.homePlace || '—'}</td>
                      <td><Travel r={r} /></td>
                      <td>{r.room ?? (r.status === 'registered' ? <Badge bg="warning">{t('m.attNoBed')}</Badge> : '—')}</td>
                      <td>{r.chef ? <Badge bg="primary">{t('m.attYes')}</Badge> : <span className="text-body-secondary">{t('m.attNo')}</span>}</td>
                      <td><Kitchen r={r} /></td>
                      <td className="small attendee-diet" title={diet(t, r) || undefined}>{diet(t, r) || '—'}</td>
                    </>
                  )}
                  <td className="text-end">
                    <Button size="sm" variant="outline-primary" aria-label={t('m.attEditLabel', { name: r.name })} onClick={() => setEditing(r)}>{t('m.attEdit')}</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <EditAttendance email={editing?.email ?? null} name={editing?.name ?? ''} onHide={() => setEditing(null)} />
    </Stack>
  );
}

/** The name everyone sees (nickname only; the list is ordered by it). */
function Name({ r }: { r: AttendeeRow }) {
  return <span className="fw-semibold">{r.name}</span>;
}

function Travel({ r }: { r: AttendeeRow }) {
  const { t } = useTranslation();
  if (r.travelMode === 'car') return <>{t('m.attCar', { count: (r.carSeats ?? 4) - 1 })}</>;
  if (r.travelMode === 'ride') return <>{t(r.vanDriver ? 'm.attVan' : 'm.attLift')}</>;
  return <>—</>;
}

/** How many kitchen shifts the person has; a registered person still missing a required one is flagged. */
function Kitchen({ r }: { r: AttendeeRow }) {
  const { t } = useTranslation();
  const missing = [!r.cook && t('m.attCooking'), !r.clean && t('m.attCleaning')].filter(Boolean).join(', ');
  return (
    <>
      <span className="small">{t('m.attShiftCount', { count: r.shifts })}</span>
      {missing && r.status === 'registered' && <Badge bg="warning" className="ms-2">{t('m.attMissing', { what: missing })}</Badge>}
    </>
  );
}

function diet(t: (k: string) => string, r: AttendeeRow) {
  const diets = withoutRestrictions(r.diet) ? [] : r.diet.map((d) => t(`diets.${d}`));
  return [...diets, r.allergy].filter(Boolean).join(', ');
}
