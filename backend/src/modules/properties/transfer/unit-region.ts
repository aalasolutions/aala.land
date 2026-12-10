import { REGIONS, type Region } from '@shared/constants/regions';
import { placeKey } from '../../data-transfer/places/place-name';

export const REGION_HEADER = 'Region';

export const REGION_NOT_ACTIVE_REASON =
  'This region is not active for your company.';
export const REGION_NOT_IN_COUNTRY_REASON =
  'Region not found in this country. Check both cells.';

export type RegionOutcome = { code: string } | { reason: string };

// Only an active region is ever returned; the full list only chooses the message.
export function resolveUnitRegion(
  cells: { country: string; region: string },
  active: Region[],
): RegionOutcome {
  const wanted = placeKey(cells.region);
  const matches = (region: Region) =>
    region.country === cells.country &&
    (placeKey(region.code) === wanted || placeKey(region.name) === wanted);
  const held = active.find(matches);
  if (held) return { code: held.code };
  return {
    reason: REGIONS.some(matches)
      ? REGION_NOT_ACTIVE_REASON
      : REGION_NOT_IN_COUNTRY_REASON,
  };
}
