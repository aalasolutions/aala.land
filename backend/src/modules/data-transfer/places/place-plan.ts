import type { PlaceAnswerDto } from '../dto/place-answer.dto';

export const PLACE_LEVELS = ['city', 'locality', 'asset'] as const;

export type PlaceLevel = (typeof PLACE_LEVELS)[number];

export type SuggestionKind = 'saved' | 'reference' | 'file';

export interface PlaceSuggestion {
  id: string;
  kind: SuggestionKind;
  name: string;
  // Reference cities only.
  population?: number;
}

export type GivenAnswer = PlaceAnswerDto;

export type PlaceAnswer = Omit<PlaceAnswerDto, 'questionId'>;

export interface PlaceQuestion {
  id: string;
  level: PlaceLevel;
  name: string;
  parent: string;
  rows: number;
  suggestions: PlaceSuggestion[];
  answer: PlaceAnswer | null;
}

export interface NewPlaceList {
  total: number;
  // The first NEW_PLACES_LISTED by name.
  places: { name: string; parent: string }[];
}

export interface NewPlaces {
  cities: NewPlaceList;
  localities: NewPlaceList;
  assets: NewPlaceList;
}

export interface PlacePlan {
  questions: PlaceQuestion[];
  // Rows counted in willAdd that wait for an unanswered question.
  waitingRows: number;
  newPlaces: NewPlaces;
}

export const NEW_PLACES_LISTED = 50;

export function emptyPlacePlan(): PlacePlan {
  return {
    questions: [],
    waitingRows: 0,
    newPlaces: {
      cities: { total: 0, places: [] },
      localities: { total: 0, places: [] },
      assets: { total: 0, places: [] },
    },
  };
}
