/** Trial 22 at dusk through a lens (struck-pile-film.ts `dusk lens`), for film.ps1, which passes only the work folder. */
process.argv[3] = 'dusk'
process.argv[4] = 'lens'
await import('./struck-pile-film.ts')
