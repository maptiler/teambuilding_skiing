import { useEffect, useState } from 'react';
import { Alert, Button, Form, Modal, Stack } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { ACTIVITIES, ARRIVE, GOING, MAX_CAR_SEATS, SKIPASS_DAYS } from '../../../shared/constants';
import type { ParticipantPatch } from '../../../shared/schema';
import type { Participant } from '../../../shared/types';
import { useManagerParticipants, useManagerSaveParticipant, useTrip } from '../../api/hooks';
import { errorText } from '../../lib/errors';
import { Choice, dayAnswer, skipassAnswer, toggle } from '../questionnaire/fields';
import { StartPlaceField } from '../questionnaire/StartPlaceField';

/** The answers a manager can change here: attendance (step 1) and travel (step 2), as the person answered them. */
const FIELDS = ['going', 'arrive', 'depart', 'activities', 'skipassDays', 'homePlace', 'homeLon', 'homeLat', 'travelMode', 'carSeats', 'roofBox', 'licence', 'vanDriver'] as const;

/** Only what differs from the saved answers is sent, so nothing else is touched. */
function changes(before: Participant, after: Participant): ParticipantPatch {
  const patch: Record<string, unknown> = {};
  for (const k of FIELDS) if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) patch[k] = after[k];
  return patch as ParticipantPatch;
}

/**
 * A manager fills in or corrects someone's attendance and travel answers (any time, also with registration closed),
 * e.g. for people who told the organisers instead of the app. Changes are kept in the dialog until saved; the server
 * applies the same rules as the questionnaire (own car on the seating plan, not going frees bed, shifts and seats).
 */
export function EditAttendance({ email, name, onHide }: { email: string | null; name: string; onHide: () => void }) {
  const { t } = useTranslation();
  const list = useManagerParticipants(!!email);
  const trip = useTrip();
  const save = useManagerSaveParticipant();
  const saved = email ? list.data?.find((p) => p.email === email) : undefined;
  const [draft, setDraft] = useState<Participant | null>(null);
  useEffect(() => { setDraft(saved ?? null); save.reset(); }, [email, saved?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: ParticipantPatch) => setDraft((d) => (d ? ({ ...d, ...patch } as Participant) : d));

  const patch = saved && draft ? changes(saved, draft) : {};
  const dirty = Object.keys(patch).length > 0;
  const giveUp = saved?.going === 'yes' && draft?.going !== 'yes';
  const submit = () => { if (email && dirty) save.mutate({ email, patch }, { onSuccess: onHide }); };

  return (
    <Modal show={!!email} onHide={onHide} size="lg" centered>
      <Modal.Header closeButton><Modal.Title as="h2" className="h5">{t('m.editTitle', { name })}</Modal.Title></Modal.Header>
      <Modal.Body>
        {!draft || !trip.data ? (list.isError ? <Alert variant="danger">{errorText(t, list.error)}</Alert> : t('common.loading')) : (
          <Stack gap={3}>
            <p className="small mb-0">{t('m.editLead')}</p>
            <Choice label={t('q.going')} value={draft.going} options={GOING.map((v) => [v, t(`q.${v}`)])} onChange={(v) => set({ going: v as (typeof GOING)[number] })} />
            {giveUp && <Alert variant="warning" className="mb-0">{t('m.editGiveUp')}</Alert>}
            {saved?.going !== draft.going && saved?.submittedAt && <p className="small mb-0">{t('m.editResubmit')}</p>}
            {draft.going === 'yes' && (
              <>
                <Choice label={t('q.arrive')} value={draft.arrive} options={ARRIVE.map((v) => [v, dayAnswer(t, v)])} onChange={(v) => set({ arrive: v as (typeof ARRIVE)[number] })} />
                <Choice label={t('q.depart')} value={draft.depart} options={['Wed', 'own'].map((v) => [v, dayAnswer(t, v)])} onChange={(v) => set({ depart: v as 'Wed' | 'own' })} />
                <Form.Group>
                  <Form.Label className="fw-semibold">{t('q.activities')}</Form.Label>
                  <div className="d-flex gap-3 flex-wrap">
                    {ACTIVITIES.map((a) => (
                      <Form.Check key={a} id={`edit-act-${a}`} label={t(`activities.${a}`)} checked={draft.activities.includes(a)}
                        onChange={() => set({ activities: toggle(draft.activities as (typeof ACTIVITIES)[number][], a) })} />
                    ))}
                  </div>
                </Form.Group>
                <Choice label={t('q.skipass')} value={draft.skipassDays == null ? null : String(draft.skipassDays)}
                  options={[1, 2, 0].map((d) => [String(d), skipassAnswer(t, d)])} onChange={(d) => set({ skipassDays: Number(d) as (typeof SKIPASS_DAYS)[number] })} />
                {/* Keyed by person, so the typed text starts from their saved place. */}
                <StartPlaceField key={email} p={draft} trip={trip.data} save={set} />
                <Choice label={t('q.travelMode')} value={draft.travelMode} options={[['ride', t('q.modeRide')], ['car', t('q.modeCar')]]}
                  onChange={(v) => set(v === 'car' ? { travelMode: 'car', licence: true, vanDriver: false } : { travelMode: 'ride' })} />
                {draft.travelMode === 'car' ? (
                  <Form.Group controlId="edit-seats">
                    <Form.Label className="fw-semibold">{t('q.carSeats')}</Form.Label>
                    <div className="d-flex align-items-center gap-3 flex-wrap">
                      <Form.Select style={{ width: 110 }} value={draft.carSeats ?? MAX_CAR_SEATS} onChange={(e) => set({ carSeats: Number(e.target.value) })}>
                        {Array.from({ length: MAX_CAR_SEATS - 1 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>{`1+${n - 1}`}</option>)}
                      </Form.Select>
                      <Form.Check type="switch" id="edit-roof" className="mb-0" label={t('q.roofBox')} checked={draft.roofBox} onChange={(e) => set({ roofBox: e.target.checked })} />
                    </div>
                  </Form.Group>
                ) : (
                  <>
                    <Choice label={t('q.licence')} value={draft.licence == null ? null : draft.licence ? 'yes' : 'no'} options={[['yes', t('q.yes')], ['no', t('q.no')]]}
                      onChange={(v) => set(v === 'yes' ? { licence: true } : { licence: false, vanDriver: false })} />
                    {draft.licence && <Form.Check type="switch" id="edit-van" label={t('q.vanDriver')} checked={draft.vanDriver} onChange={(e) => set({ vanDriver: e.target.checked })} />}
                  </>
                )}
              </>
            )}
            {save.isError && <Alert variant="danger" className="mb-0">{errorText(t, save.error)}</Alert>}
          </Stack>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onHide}>{t('common.cancel')}</Button>
        <Button variant={giveUp ? 'danger' : 'primary'} disabled={!dirty || save.isPending} onClick={submit}>{t('m.editSave')}</Button>
      </Modal.Footer>
    </Modal>
  );
}
