// Floor plans of the house in Scuol (from the house's room plan) and where each bookable room sits on them.
// Areas are percentages of the image: [left, top, width, height]. Room ids match seed/trip-template.json.
import altbauGround from '../../assets/plans/altbau-ground.png';
import altbauUp from '../../assets/plans/altbau-up.png';
import neubauGround from '../../assets/plans/neubau-ground.png';
import neubauUp from '../../assets/plans/neubau-up.png';

export interface FloorPlan { src: string; width: number; height: number; areas: Record<string, [number, number, number, number]> }

/** Keyed by `${building}|${floor}` as in the rooms table. */
export const FLOOR_PLANS: Record<string, FloorPlan> = {
  'Neubau|ground': { src: neubauGround, width: 631, height: 333, areas: { manader: [53.1, 9, 19, 19.5] } },
  'Neubau|up': {
    src: neubauUp, width: 656, height: 505,
    areas: {
      capricorn: [9.6, 26.3, 29.7, 19.8],
      champatsch: [38.9, 10.9, 35.5, 20.4], // the dormitory spans both buildings; also on the Altbau ground plan
      uors: [9.5, 66.3, 16.2, 19.8],
      muantanella: [25.9, 66.3, 15.5, 19.8],
      tschiervi: [41.9, 66.3, 15.2, 19.8],
      chamuotsch: [57.6, 66.3, 16.3, 19.8],
    },
  },
  'Altbau|ground': {
    src: altbauGround, width: 689, height: 461,
    areas: { champatsch: [4.1, 3.9, 27.6, 19.5], lavetscha: [32.2, 48.8, 20.3, 21.7], stuva: [54.9, 52.1, 23.5, 31.2] },
  },
  'Altbau|up': {
    src: altbauUp, width: 485, height: 463,
    areas: {
      arina: [25.2, 18.4, 18.6, 22.7],
      ajuz: [57.3, 18.4, 32.4, 35.6],
      jon: [14.8, 50.1, 15.7, 30.9],
      madlain: [31, 52.5, 21, 29],
      lischana: [52.6, 56.2, 38.1, 40],
    },
  },
};
