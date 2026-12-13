import type { DeepPartial, EntityManager, Repository } from 'typeorm';
import { getRegionByCode } from '@shared/constants/regions';
import { Asset } from '../../properties/entities/asset.entity';
import { City } from '../../locations/entities/city.entity';
import { Locality } from '../../locations/entities/locality.entity';
import { unique } from '../import-validation';
import {
  NEW_PLACES_LISTED,
  type NewPlaceList,
  type PlacePlan,
  type PlaceQuestion,
} from './place-plan';
import { placePath } from './place-resolver';
import { compare, type Place } from './suggestions';

// Parents whose cached child lists go stale once the transaction commits.
export interface CreatedPlaces {
  regionCodes: string[];
  cityIds: string[];
  localityIds: string[];
}

interface PlaceTree {
  assets: Place[];
  localities: Place[];
  cities: Place[];
}

function placeTree(assets: Place[]): PlaceTree {
  const distinct = unique(assets);
  const localities = unique(distinct.map((asset) => asset.parent!));
  const cities = unique(localities.map((locality) => locality.parent!));
  return { assets: distinct, localities, cities };
}

// Places resolved without an id are inserted once each on the same transaction, parents first.
export async function createMissingPlaces(
  assets: Place[],
  companyId: string,
  manager: EntityManager,
): Promise<CreatedPlaces> {
  const tree = placeTree(assets);
  const common = (place: Place) => ({
    name: place.name,
    createdByCompanyId: companyId,
  });
  const newCities = await createPlaces<City>(
    tree.cities,
    manager.getRepository(City),
    (city) => ({
      ...common(city),
      regionCode: city.parent!.id!,
      country: getRegionByCode(city.parent!.id!)!.country,
    }),
  );
  const newLocalities = await createPlaces<Locality>(
    tree.localities,
    manager.getRepository(Locality),
    (locality) => ({ ...common(locality), cityId: locality.parent!.id! }),
  );
  const newAssets = await createPlaces<Asset>(
    tree.assets,
    manager.getRepository(Asset),
    (asset) => ({ ...common(asset), localityId: asset.parent!.id! }),
  );
  return {
    regionCodes: parentIds(newCities),
    cityIds: parentIds(newLocalities),
    localityIds: parentIds(newAssets),
  };
}

// A waiting row may still turn out a duplicate, so its places are not counted as new yet.
export function placePlan(
  assets: Place[],
  questions: PlaceQuestion[],
): PlacePlan {
  const ready = assets.filter((asset) => !asset.waiting);
  const tree = placeTree(ready);
  return {
    questions,
    waitingRows: assets.length - ready.length,
    newPlaces: {
      cities: newPlaceList(tree.cities),
      localities: newPlaceList(tree.localities),
      assets: newPlaceList(tree.assets),
    },
  };
}

// Sorted, so parallel commits insert shared places in the same order.
async function createPlaces<T extends { id: string }>(
  places: Place[],
  repository: Repository<T>,
  toEntity: (place: Place) => DeepPartial<T>,
): Promise<Place[]> {
  const missing = places
    .filter((place) => !place.id)
    .map((place) => ({ place, order: `${place.parent!.id}|${place.key}` }))
    .sort((a, b) => compare(a.order, b.order))
    .map(({ place }) => place);
  const saved = await repository.save(
    missing.map((place) => repository.create(toEntity(place))),
  );
  saved.forEach((entity, index) => {
    missing[index].id = entity.id;
  });
  return missing;
}

function parentIds(places: Place[]): string[] {
  return unique(places.map((place) => place.parent!.id!));
}

function newPlaceList(places: Place[]): NewPlaceList {
  const missing = places
    .filter((place) => !place.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    total: missing.length,
    places: missing.slice(0, NEW_PLACES_LISTED).map((place) => ({
      name: place.name,
      parent: placePath(place.parent!),
    })),
  };
}
