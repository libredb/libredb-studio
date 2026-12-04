/**
 * The most rows one console run, and one monitoring read, takes: a run stops reading at this bound and answers what it
 * read, with the bound marked as applied (`boundApplied`). Studio's own default query limit, of equal value, which the
 * legacy provider read; the package holds its own since it imports nothing from Studio.
 */
export const DEFAULT_QUERY_LIMIT = 500;
