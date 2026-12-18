const result = await Bun.build({
  entrypoints: ['./extension.ts', './prefs.ts'],
  outdir: './dist',
  target: 'browser',
  external: ['gi://*', 'resource://*'],
});

if (!result.success) {
  console.error('Build failed:');
  for (const message of result.logs) {
    console.error(message);
  }
  process.exit(1);
} else {
  console.log('Extension compiled successfully to dist/ via Bun!');
}
