export const AI_MODEL = "claude-opus-5-6";

// Claude Opus 5.6 defaults to "medium"; stated here so a change is deliberate.
export const AI_EFFORT = "medium";

// Ceiling for one reply; an Evaluation's JSON stays well under it.
export const AI_MAX_TOKENS = 16000;

// Next.js only accepts a numeric literal for route maxDuration.
export const AI_ROUTE_MAX_DURATION = 120;
