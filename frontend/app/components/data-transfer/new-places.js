import Component from '@glimmer/component';
import { formatNumber } from 'land/helpers/format-number';

const LEVELS = [
  { id: 'cities', unit: 'new city', plural: 'new cities' },
  { id: 'localities', unit: 'new locality', plural: 'new localities' },
  { id: 'assets', unit: 'new asset', plural: 'new assets' },
];

// The shared places an import would create; renders nothing when there are none.
export default class DataTransferNewPlacesComponent extends Component {
  get levels() {
    return LEVELS.flatMap(({ id, unit, plural }) => {
      const list = this.args.newPlaces?.[id];
      if (!list?.total) return [];
      const { total, places } = list;
      return {
        id,
        title: formatNumber([total], { unit, plural }),
        places,
        note:
          places.length < total
            ? `Showing the first ${formatNumber([places.length])} of ${formatNumber([total])}.`
            : null,
      };
    });
  }
}
