import { REGIONS, type Region } from '@shared/constants/regions';
import { plainCellText } from '@shared/utils/name-normalization.util';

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
  const wanted = key(cells.region);
  const matches = (region: Region) =>
    region.country === cells.country &&
    (key(region.code) === wanted || key(region.name) === wanted);
  const held = active.find(matches);
  if (held) return { code: held.code };
  return {
    reason: REGIONS.some(matches)
      ? REGION_NOT_ACTIVE_REASON
      : REGION_NOT_IN_COUNTRY_REASON,
  };
}

function key(text: string): string {
  return plainCellText(text).toLowerCase();
}
