# El-Batal Express — Admin Dashboard

لوحة الإدارة المركزية لمنظومة البطل إكسبريس.

## Repository layout

- `dashboard/`: React + TypeScript + Vite web dashboard.
- `functions/`: Firebase Cloud Functions (Node.js 22).
- `firestore.rules` / `storage.rules`: Firebase security rules.
- `firebase.json`: Firebase Hosting, Functions, Rules and Emulator configuration.
- `.github/workflows/`: build, test, security analysis and deployment workflows.

## Local development

Requirements: Node.js 24 for the dashboard, Node.js 22 for Cloud Functions, npm, and Firebase CLI for emulator workflows.

```bash
cd dashboard
npm install
npm run dev
```

Dashboard checks:

```bash
cd dashboard
npm run lint
npm run typecheck
npm run build
```

Cloud Functions checks:

```bash
cd functions
npm ci
npm test
```

Firebase Emulator configuration is defined in `firebase.json`. Use a demo project ID for local emulator tests; do not point destructive tests at production.

## Environment and secrets

- Dashboard Firebase configuration is provisioned through `firebase-applet-config.json` and optional `VITE_*` build variables.
- `VITE_*` values are public and are embedded in the browser bundle. Never put private API keys, service-account JSON, or signing secrets in them.
- The production reCAPTCHA Enterprise site key is supplied as the GitHub Actions variable `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`.
- Cloud Functions secrets must be stored in Google Secret Manager and declared with Firebase Functions parameters. Do not commit local `.env` files or credentials.
- Keep Firebase project IDs, database IDs, and deployment targets explicit when running CLI commands.

## Quality and security controls

- Dashboard lint, TypeScript and production build checks run in GitHub Actions.
- Cloud Functions compile and test workflows run for changes to `functions/`.
- Firebase Rules are tested in the Emulator before the rules workflow can deploy them.
- CodeQL scans JavaScript and TypeScript.
- Dependabot and the dependency audit workflow monitor npm and GitHub Actions dependencies.
- A React error boundary displays a recoverable Arabic fallback if the dashboard UI crashes.

## Production operations that require cloud-console access

Some production controls cannot be safely enabled by changing repository files alone:

1. **Firestore scheduled backups:** verify or create the daily schedule in the Firebase / Google Cloud project, then perform a restore drill into a separate database. See [Firestore backup runbook](docs/operations/firestore-backups.md).
2. **App Check enforcement:** the dashboard initializes App Check when its reCAPTCHA Enterprise site key is configured. Before enforcing App Check on callable Functions, initialize and verify App Check in every client app (merchant, captain and dashboard), then enable enforcement service by service. Enabling enforcement prematurely can block legitimate app traffic.
3. **Monitoring destination:** the UI error boundary and Firebase route integration are present, but a Sentry project/DSN or an approved web telemetry destination must be provisioned before external error reporting can be configured.

## Admin authorization

Admin authorization files and policies are intentionally outside the scope of the current production-readiness changes. Do not modify Firestore/Storage admin authorization rules, admin allowlists, custom-claim logic, or admin validators as part of this work.
