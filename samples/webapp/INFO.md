# Acme inventory

An internal inventory and purchasing app, about 150,000 lines of TypeScript.
Next.js 15 serves the pages and the API, Drizzle queries Postgres, and a worker
in `src/jobs/` syncs stock from suppliers every 5 minutes.

## Conventions

- Handlers in `src/api/` call services in `src/services/`. Only services query
  the database.
- `src/lib/cache.ts` wraps every cached read. Don't suggest a second cache.
- `src/lib/legacy-sku.ts` looks unused, but suppliers still send the old format.

## Measurements

- CI: 18 minutes at the median, about 60 runs a day. Browser tests take 11 minutes.
- The inventory page: 2.4 seconds at p75. It loads every warehouse.
- The supplier sync: 4 GB of memory at peak.
