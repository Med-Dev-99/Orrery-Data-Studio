# Vendor avatars

These PNG files are the GitHub organisation avatars of vendors that no openly licensed icon set carries (Confluent,
Redpanda, Snowplow, Atlan, Collibra and others). Each one is the vendor's own logo as published on its GitHub
organisation page, downloaded by `npm run brand:icons -- --fetch` (see `GITHUB` in `apps/web/scripts/brand-icons.ts`
for the product → organisation mapping, checked by hand).

Unlike the rest of the repository they are **not** covered by the MIT licence and are not openly licensed. They are
trademarks of their respective owners, included only to identify each vendor's product in the studio (nominative use),
and do not imply endorsement. To ship without them, delete this folder and the `GITHUB` entries; those products fall
back to a monogram.
