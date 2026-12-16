# Repository Guidelines

## Local Verification Commands

Before committing or opening a pull request, run the frontend verification checks locally:

```bash
npm run lint
npm test
npm run build
```

- `npm run lint`: Runs `oxlint --deny-warnings`; both lint errors and warnings fail the check.
- `npm test`: Runs the Node.js TypeScript test suite (`node --test tests/*.test.ts`).
- `npm run build`: Runs strict TypeScript project-reference typechecking (`tsc -b`, covering `src/`, `vite.config.ts`, and `tests/**/*.ts`) followed by the Vite production build.

## Privacy and Security Checks

- Never commit personal financial data, statements, backups, or secrets. Use synthetic fixtures only.
- Run privacy guard unit tests with `python3 -m unittest discover -s tests -p 'test_privacy.py' -v`.
