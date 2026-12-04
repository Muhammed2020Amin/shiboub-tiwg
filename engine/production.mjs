#!/usr/bin/env node
// Opt-in entry: the normal studio.mjs command remains the development runtime.
process.env.STUDIO_RUNTIME = 'production';
process.env.NODE_ENV = 'production';
await import('./studio.mjs');
