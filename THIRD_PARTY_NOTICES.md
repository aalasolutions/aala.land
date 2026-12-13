# Third-party notices

## GeoNames city data

- File: `backend/src/database/reference/cities500.tsv.gz`
- Source: [GeoNames](https://www.geonames.org/), `cities500` from the [GeoNames export](https://download.geonames.org/export/dump/), snapshot 2026-12-03
- License: [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/) (CC BY 4.0)
- Modified: some columns were removed, other names were filtered to Latin and Arabic script and deduplicated, and the rows were reformatted and compressed by `backend/scripts/build-city-reference.mjs`. No rows were removed.

The data is provided "as is" without warranty or any representation of accuracy, timeliness or completeness.

The data file stays under CC BY 4.0 and is not covered by this repository's own license. GeoNames does not endorse this project.
