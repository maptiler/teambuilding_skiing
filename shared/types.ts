// Response shapes of the JSON API (API_BASE_PATH in constants.ts, /api/*).
import type { InviteStatus, ShiftRole, VehicleKind } from './constants';
import type { Recipe } from './schema';

export type RegistrationState = 'scheduled' | 'open' | 'closed';

/**
 * A person as attendees see them: an opaque id (never someone else's email), named through People. Managers' own
 * endpoints use emails instead.
 */
export type PersonId = string;

export interface Me {
  email: string;
  /** Display name: the nickname from the employee list, else one's own nickname, first name or email before "@". */
  name: string;
  /** My person id, as other answers name me. */
  id: PersonId;
  /** True when the employee list gives me a nickname. The questionnaire no longer asks for one; names come from the list. */
  listNickname: boolean;
  picture?: string;
  isManager: boolean;
  onInviteList: boolean;
  authMode: 'google' | 'access' | 'dev';
}

export interface Participant {
  email: string;
  nickname: string | null;
  going: 'yes' | 'no' | 'maybe' | null; // "maybe" only on older registrations
  arrive: string | null;
  depart: string | null;
  activities: string[];
  skipassDays: 0 | 1 | 2 | null; // ski pass from MapTiler, days (0 = none)
  homePlace: string | null;
  homeLon: number | null;
  homeLat: number | null;
  travelMode: 'ride' | 'car' | null;
  carSeats: number | null;
  roofBox: boolean;
  licence: boolean | null;
  vanDriver: boolean;
  diet: string[];
  allergy: string;
  drinks: string[];
  ladiesRoom: boolean | null;
  snores: boolean;
  gearNote: string;
  step: number;
  submittedAt: string | null;
  updatedAt: string;
}

export interface Room { id: string; name: string; building: string; floor: string; beds: number; extraBeds: number; ladiesOnly: boolean }
export interface Meal {
  id: string; day: string; slot: string; dish: string;
  needCook: number; needClean: number; baseServings: number; vegetarianOption: boolean; veganOption: boolean;
  /** The chef's menu (blank until written). A chef's change waits for a manager to sync the ingredients. */
  menu?: string; menuChangedBy?: string | null; menuChangedAt?: string | null; menuSyncedAt?: string | null;
  /** The chef's recipe: a link, or typed text with the number of servings it makes (see recipeSchema). */
  recipeUrl?: string | null; recipeText?: string | null; recipeServings?: number | null;
}

/** A chef's menu change the managers still have to sync (ingredients are not regenerated automatically). */
export interface MenuChange { mealId: string; day: string; slot: string; menu: string; changedBy: string; changedAt: string }
export interface Vehicle { id: string; kind: VehicleKind; name: string; seats: number; owner: PersonId | null; fromPlace: string }
export interface GearItem { id: string; name: string; source: 'brno' | 'swiss'; carrier: PersonId | null }
export interface Place { name: string; lon: number; lat: number }

export interface Trip {
  id: string;
  name: string;
  place: string;
  startDate: string;
  days: string[];
  registrationOpens: string;
  registrationCloses: string;
  registrationOverride: 'open' | 'closed' | null;
  registration: RegistrationState;
  rooms: Room[];
  meals: Meal[];
  vehicles: Vehicle[];
  gear: GearItem[];
  places: Record<string, Place>;
}

export interface Shift { mealId: string; email: string; role: ShiftRole }

/** One line of a chef's menu shopping table (empty lines have item '' and qty null). */
/**
 * A meal with a recipe and the managers' shopping list for it (free text). `fromLines`: never saved as text yet, so
 * the text is made from the older shopping lines (item, quantity, unit, shop), which saving then replaces.
 */
export interface ShoppingMenu { mealId: string; day: string; slot: string; menu: string; chef: string | null; eaters: number; text: string; fromLines: boolean }
/**
 * What one chef gave during registration, for the Shopping page: the meal, the chef (name), the recipe (name, link
 * or typed text with servings; `name` is its title, also for older menus without a recipe) and the head count
 * expected for that meal.
 */
export interface ChefInput { mealId: string; day: string; slot: string; chef: string | null; recipe: Recipe | null; name: string; eaters: number }

export interface ShoppingRow { shop: string; item: string; unit: string; qty: number; mealIds: string[] }

export interface Overview {
  /** The three invitation statuses (see inviteStatus): invite list and anyone else who has answered. */
  invited: number;
  going: number;
  notGoing: number;
  missingShifts: number;
  withoutBed: number;
  withoutSeat: number;
  menuChanges: MenuChange[];
}

/** A meal's crew as person ids (named through People). */
export interface KitchenSlot extends Meal { chef: PersonId[]; cooks: PersonId[]; cleaners: PersonId[] }
export interface Kitchen { slots: KitchenSlot[]; missing: { person: PersonId; needs: ('cook' | 'clean')[] }[] }

/** Display names for everyone on the invite list or registered: person id -> name (see worker/services/people.ts). */
export type People = Record<PersonId, string>;
/** Wished roommates or travel companions: person ids, or names as typed. */
export interface Wishes { people: string[] }
/** Colleagues who picked me as a roommate or as a travel companion (person ids, named through People). */
export interface WishedBy { roommates: PersonId[]; ride: PersonId[] }

/** My seat in one direction: the vehicle, who drives and who else rides (names). */
export interface RideLeg { vehicleId: string; name: string; kind: VehicleKind; isDriver: boolean; driver: string | null; others: string[] }
export interface MyRide { to: RideLeg | null; back: RideLeg | null }

export interface BedTaken { roomId: string; bedIndex: number; person: PersonId }
/** A free bed held for a wished roommate (forPerson) in the room of the person who wished for them (byPerson). */
export interface BedHold { roomId: string; bedIndex: number; forPerson: PersonId; byPerson: PersonId }

/** Where someone is in registering (managers' Attendees page). */
export type AttendeeStatus = 'registered' | 'inProgress' | 'notGoing';
/** One person registering, as the managers see them: answers in short plus kitchen shifts and bed. */
export interface AttendeeRow {
  /** Display name (managers' pages show only this for now). */
  name: string;
  email: string; firstName: string; lastName: string; nickname: string | null; invited: boolean;
  status: AttendeeStatus; submittedAt: string | null; arrive: string | null; depart: string | null; homePlace: string | null;
  travelMode: 'ride' | 'car' | null; carSeats: number | null; vanDriver: boolean;
  /** chef: chef of at least one meal; cook: any cooking shift (chef or helper); clean: a cleaning shift. */
  chef: boolean; cook: boolean; clean: boolean; shifts: number; room: string | null; diet: string[]; allergy: string;
  going: 'yes' | 'no' | 'maybe' | null; activities: string[]; skipassDays: 0 | 1 | 2 | null;
}

/** "Update my Excel" for the managers: whether it is set up, the sheet, and how the last runs went (ISO times). */
export interface ExcelStatus { enabled: boolean; sheetUrl: string | null; lastWrittenAt: string | null; lastCheckedAt: string | null; lastError: string | null }
/** Result of pressing "Update my Excel": written, or nothing had changed since the last write. */
export interface ExcelSyncResult extends ExcelStatus { outcome: 'written' | 'unchanged' }
/** One Google call of the set-up check, with Google's reason when it failed. */
export interface ExcelCheckStep { step: string; ok: boolean; detail: string }
/** GET /manager/excel/check: which secrets are set (never their values) and whether each Google call works. */
export interface ExcelCheck {
  secrets: { GOOGLE_SHEET_ID: boolean; GOOGLE_DRIVE_FOLDER_ID: boolean; GOOGLE_SERVICE_ACCOUNT_KEY: 'ok' | 'invalid' | 'missing' };
  serviceAccount: string | null;
  sheetId: string | null;
  folderId: string | null;
  steps: ExcelCheckStep[];
}

/** A row of the Invitations page: someone on the employee list, or (onList false) someone who answered without being on it. */
export interface EmployeeRow { email: string; firstName: string; lastName: string; nickname: string | null; active: boolean; onList: boolean; status: InviteStatus }

/** How many people going start in each pickup group (no names: attendees see counts only). */
export interface StartGroupCount { key: string; name: string; count: number }
/** People going per travel group (the route stop where they join), with the towns they start from. */
export interface TravelGroupCount { key: string; name: string; count: number; towns: { name: string; count: number }[] }

/** One person going, as the transport planner needs them. */
/** rideTo: the seat on the seating plan for the way to Scuol (vehicle and whether driving), or none yet. */
export interface TransportPerson {
  email: string; name: string; homePlace: string | null; travelMode: 'ride' | 'car' | null;
  carSeats: number | null; roofBox: boolean; licence: boolean | null; vanDriver: boolean;
  rideTo: { kind: VehicleKind; name: string; driver: boolean } | null;
}
export interface TransportGroup { key: string; name: string; lon: number | null; lat: number | null; members: TransportPerson[] }
export interface Transport { groups: TransportGroup[]; noStart: TransportPerson[] }

/** A person on the seating plan: who they are, their travel group and whether they may drive a van. */
/** A departure area of the parking lot: a travel group (the route stop where people join the convoy). */
export interface SeatArea { key: string; name: string }
/** rideWith: names of the colleagues this person would like to travel with (from the questionnaire). */
export interface SeatPerson { email: string; name: string; area: SeatArea | null; travelMode: 'ride' | 'car' | null; licence: boolean | null; vanDriver: boolean; rideWith: string[] }
/** A vehicle on the seating plan: slots[0] is the driver's seat, then front to back; extra = people beyond its size. */
export interface SeatingVehicle {
  id: string; kind: VehicleKind; name: string; seats: number; ownerEmail: string | null; fromPlace: string;
  /** Where it is parked: a van's starting place, an own car's owner's starting place. */
  area: SeatArea | null;
  slots: (SeatPerson | null)[]; extra: SeatPerson[];
}
/** The seating plan for one direction: vehicles with who sits in them, people still without a seat, and how many travel on their own. */
export interface Seating { direction: 'to' | 'back'; vehicles: SeatingVehicle[]; waiting: SeatPerson[]; onOwn: number; areas: SeatArea[] }
