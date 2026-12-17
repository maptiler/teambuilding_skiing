import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ParticipantPatch, Recipe } from '../../shared/schema';
import type { RoomSleep } from '../../shared/rooms';
import type { ShiftRole } from '../../shared/constants';
import type { ChefInput, ExcelStatus, ExcelSyncResult, WishedBy, Wishes, AttendeeRow, Seating, ShoppingMenu, BedHold, BedTaken, MyRide, EmployeeRow, Kitchen, Me, Overview, Participant, People, PersonId, StartGroupCount, Transport, TravelGroupCount, Trip } from '../../shared/types';
import { api, ApiError } from './client';

const noRetryOnAuth = (n: number, e: unknown) => !(e instanceof ApiError && [401, 403].includes(e.status)) && n < 2;

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), retry: noRetryOnAuth });
/** My person id: how other answers (beds, crews, gear, holds) name me. */
export const useMyId = () => useMe().data?.id;
export const useTrip = () => useQuery({ queryKey: ['trip'], queryFn: () => api<Trip>('/trip') });
export const useMyParticipant = () => useQuery({ queryKey: ['participant'], queryFn: () => api<Participant>('/me/participant') });

/**
 * Saves questionnaire answers. `save(patch)` or `save(current => patch)` applies the change to the cache at once
 * (so the next click, even a fast one, builds on it), then sends it. Saves run one after another (scope); only the
 * last server answer is written back, and on error the answers are reloaded from the server.
 */
export function useSaveParticipant() {
  const qc = useQueryClient();
  const m = useMutation({
    mutationKey: ['participant'],
    scope: { id: 'participant' },
    mutationFn: (patch: ParticipantPatch) => api<Participant>('/me/participant', { method: 'PATCH', body: patch }),
    onSuccess: (p, patch) => {
      if (qc.isMutating({ mutationKey: ['participant'] }) <= 1) qc.setQueryData(['participant'], p);
      // Not going any more frees my bed, shifts, seats and own car on the server: reload what showed them.
      if (patch.going !== undefined) {
        for (const key of ['myShifts', 'kitchen', 'beds', 'bedHolds', 'myRide', 'startGroups', 'travelGroups', 'm']) void qc.invalidateQueries({ queryKey: [key] });
      }
      // An own car's departure place is a starting place for everyone (trip.places), and groups count people.
      else if (['travelMode', 'homePlace', 'homeLon', 'homeLat'].some((k) => k in patch)) {
        for (const key of ['trip', 'startGroups', 'travelGroups']) void qc.invalidateQueries({ queryKey: [key] });
      }
      // A new nickname is my name everywhere (header, people lists).
      if (patch.nickname !== undefined) for (const key of ['me', 'people']) void qc.invalidateQueries({ queryKey: [key] });
    },
    onError: () => qc.invalidateQueries({ queryKey: ['participant'] }),
  });
  const save = (update: ParticipantPatch | ((current: Participant) => ParticipantPatch)) => {
    const current = qc.getQueryData<Participant>(['participant']);
    if (!current) return;
    const patch = typeof update === 'function' ? update(current) : update;
    void qc.cancelQueries({ queryKey: ['participant'] }); // an in-flight reload must not overwrite the new answer
    qc.setQueryData<Participant>(['participant'], { ...current, ...patch } as Participant);
    m.mutate(patch);
  };
  return { ...m, save };
}

export function useSubmit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<Participant>('/me/submit', { method: 'POST' }),
    onSuccess: (p) => qc.setQueryData(['participant'], p),
  });
}

export function useStartOver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<Participant>('/me/participant', { method: 'DELETE' }),
    // Show the empty questionnaire at once, then refetch everything (shifts, beds, menus, rides).
    onSuccess: (p) => { qc.setQueryData(['participant'], p); return qc.invalidateQueries(); },
  });
}

export const useOverview = () => useQuery({ queryKey: ['m', 'overview'], queryFn: () => api<Overview>('/manager/overview') });
export const useKitchen = () => useQuery({ queryKey: ['m', 'kitchen'], queryFn: () => api<Kitchen>('/manager/kitchen') });
export const useSeating = (direction: 'to' | 'back') =>
  useQuery({ queryKey: ['m', 'seating', direction], queryFn: () => api<Seating>(`/manager/seating?direction=${direction}`) });
export const useTransport = () => useQuery({ queryKey: ['m', 'transport'], queryFn: () => api<Transport>('/manager/transport') });
export const useShoppingMenus = () => useQuery({ queryKey: ['m', 'shoppingMenus'], queryFn: () => api<ShoppingMenu[]>('/manager/shopping/menus') });
/** A manager places someone (person id or email) in a bed, or (bed null) out of theirs; confirm: snorer override. */
export const useManagerSetBed = () =>
  useWrite((v: { person: string; bed: { roomId: string; bedIndex: number } | null; confirm?: boolean }) =>
    api('/manager/beds', { method: 'PUT', body: v }), [['beds'], ['bedHolds'], ['m']]);
/** Save a meal's shopping list (free text). */
export const useSaveShoppingText = () =>
  useWrite(({ mealId, text }: { mealId: string; text: string }) =>
    api(`/manager/shopping/menus/${encodeURIComponent(mealId)}/text`, { method: 'PUT', body: { text } }), [['m', 'shoppingMenus'], ['m', 'excel']]);
/** What each chef gave during registration, meal by meal, with the expected head count (Shopping page). */
export const useShoppingChefs = () => useQuery({ queryKey: ['m', 'shoppingChefs'], queryFn: () => api<ChefInput[]>('/manager/shopping/chefs') });
export const useExcelStatus = () => useQuery({ queryKey: ['m', 'excel'], queryFn: () => api<ExcelStatus>('/manager/excel') });
/** "Update my Excel": write the trip's Google Sheet now; the status shown comes back with the answer. */
export function useSyncExcel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<ExcelSyncResult>('/manager/excel/sync', { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['m', 'excel'] }),
  });
}
export const useAttendees = () => useQuery({ queryKey: ['m', 'attendees'], queryFn: () => api<AttendeeRow[]>('/manager/attendees') });
/** Everyone's answers, for a manager changing someone's attendance (loaded when the dialog opens). */
export const useManagerParticipants = (enabled = true) =>
  useQuery({ queryKey: ['m', 'participants'], queryFn: () => api<Participant[]>('/manager/participants'), enabled });
/**
 * A manager changes someone's answers. Not going frees their bed, shifts, seats and own car, and an own car or a start
 * place changes the starting places, so everything is reloaded afterwards.
 */
export function useManagerSaveParticipant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ email, patch }: { email: string; patch: ParticipantPatch }) =>
      api<Participant>(`/manager/participants/${encodeURIComponent(email)}`, { method: 'PATCH', body: patch }),
    onSuccess: () => qc.invalidateQueries(),
  });
}
export const useEmployees = () => useQuery({ queryKey: ['m', 'employees'], queryFn: () => api<EmployeeRow[]>('/manager/employees') });

/** Clear the whole imported invite list (answers already given stay). */
export function useClearEmployees() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ removed: number }>('/manager/employees', { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['m'] }),
  });
}

export function useImportEmployees() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (employees: { email: string; firstName: string; lastName: string; nickname?: string | null }[]) =>
      api<{ imported: number; skipped: number; deactivated: number }>('/manager/employees/import', { method: 'POST', body: { employees } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['m'] }),
  });
}

export function useUpdateTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { registrationOpens?: string; registrationCloses?: string; registrationOverride?: 'open' | 'closed' | null }) =>
      api('/manager/trip', { method: 'PATCH', body: patch }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['trip'] }),
  });
}

export async function logout(accessMode: boolean) {
  const r = await api<{ accessLogout: string | null }>('/auth/logout', { method: 'POST' });
  window.location.href = accessMode && r.accessLogout ? r.accessLogout : import.meta.env.BASE_URL;
}

// ---- Questionnaire steps 2-6 ----

export const usePeople = () => useQuery({ queryKey: ['people'], queryFn: () => api<People>('/people') });
/** People going per pickup group. Refetched when my start place changes (the key includes it). */
export const useStartGroups = (mine: string) => useQuery({ queryKey: ['startGroups', mine], queryFn: () => api<StartGroupCount[]>('/start-groups') });
/** People going per travel group. Refetched when my start place changes (the key includes it). */
export const useTravelGroups = (mine: string) => useQuery({ queryKey: ['travelGroups', mine], queryFn: () => api<TravelGroupCount[]>('/travel-groups') });
/** Everyone invited, as person ids (named through usePeople): what the roommate and ride pickers offer. */
export const useInvited = () => useQuery({ queryKey: ['invited'], queryFn: () => api<PersonId[]>('/invited') });
export const useKitchenCrews = () => useQuery({ queryKey: ['kitchen'], queryFn: () => api<Kitchen>('/kitchen') });
export const useBeds = () => useQuery({ queryKey: ['beds'], queryFn: () => api<BedTaken[]>('/beds') });
export const useMyRide = () => useQuery({ queryKey: ['myRide'], queryFn: () => api<MyRide>('/me/ride') });
/** Per room, how many sleepers snore and how many do not (refreshed with the beds). */
export const useRoomSleep = () => useQuery({ queryKey: ['beds', 'sleep'], queryFn: () => api<Record<string, RoomSleep>>('/room-sleep') });
export const useBedHolds = () => useQuery({ queryKey: ['bedHolds'], queryFn: () => api<BedHold[]>('/bed-holds') });
export const useMyShifts = () => useQuery({ queryKey: ['myShifts'], queryFn: () => api<{ mealId: string; role: ShiftRole }[]>('/me/shifts') });
/** Who picked me as a roommate or travel companion. */
export const useWishedBy = () => useQuery({ queryKey: ['wishedBy'], queryFn: () => api<WishedBy>('/me/wished-by') });
export const useMyRoommates = () => useQuery({ queryKey: ['roommates'], queryFn: () => api<Wishes>('/me/roommates') });

/** Mutation that refreshes the given queries afterwards (also on error, so the screen shows the server's truth). */
function useWrite<V, R>(fn: (v: V) => Promise<R>, refresh: string[][]) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => Promise.all(refresh.map((queryKey) => qc.invalidateQueries({ queryKey }))) });
}

export const useMoveSeat = () =>
  useWrite((move: { direction: 'to' | 'back'; email: string; vehicleId: string | null; seatIndex: number | null }) => api('/manager/seats', { method: 'PUT', body: move }),
    [['m', 'seating'], ['m', 'transport'], ['m', 'overview'], ['myRide']]);
export const useMoveVehicle = () =>
  useWrite(({ id, area }: { id: string; area: string }) => api(`/manager/vehicles/${encodeURIComponent(id)}`, { method: 'PATCH', body: { area } }), [['m', 'seating'], ['trip'], ['myRide']]);
export const useMenuSynced = () =>
  useWrite((mealId: string) => api(`/manager/meals/${mealId}/synced`, { method: 'POST' }), [['m', 'overview'], ['m', 'kitchen']]);
export const useSetMenu = () =>
  useWrite(({ mealId, menu }: { mealId: string; menu: string }) => api(`/meals/${mealId}/menu`, { method: 'PUT', body: { menu } }), [['kitchen'], ['trip'], ['m', 'kitchen'], ['m', 'overview']]);
export const useSetRecipe = () =>
  useWrite(({ mealId, recipe }: { mealId: string; recipe: Recipe | null }) => api(`/meals/${mealId}/recipe`, { method: 'PUT', body: recipe }), [['kitchen'], ['trip'], ['m', 'kitchen'], ['participant']]);
export const useSetShifts = () =>
  useWrite((shifts: { mealId: string; role: ShiftRole }[]) => api('/me/shifts', { method: 'PUT', body: { shifts } }), [['myShifts'], ['kitchen'], ['participant']]);
export const useSetBed = () =>
  useWrite((bed: { roomId: string; bedIndex: number } | null) => api('/me/bed', { method: 'PUT', body: bed }), [['beds'], ['bedHolds']]);
export const useMyRideMates = () => useQuery({ queryKey: ['rideMates'], queryFn: () => api<Wishes>('/me/ridemates') });
export const useSetRideMates = () =>
  useWrite((people: string[]) => api('/me/ridemates', { method: 'PUT', body: { people } }), [['rideMates'], ['m', 'seating']]);
export const useSetRoommates = () =>
  useWrite((people: string[]) => api('/me/roommates', { method: 'PUT', body: { people } }), [['roommates'], ['bedHolds']]);
export const useSetGear = () =>
  useWrite((itemIds: string[]) => api('/me/gear', { method: 'PUT', body: { itemIds } }), [['trip']]);
