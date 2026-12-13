# Sprint review and retrospective

## Review scope

This review captures the current project baseline because no sprint dates, ticket list, or acceptance metrics are recorded in the repository. It distinguishes implemented behavior from deployment work that still depends on external GCP configuration.

## Sprint goal

Deliver a usable wrestling-focused social app prototype with an Expo mobile client, an API backed by PostgreSQL, and a repeatable path from code changes to a tested cloud deployment.

## Delivered

- Implemented account registration, sign-in, session handling, wrestler profiles, video feed/upload/playback, reactions, comments, sharing, and King of the Hill nominations.
- Added local Docker Compose infrastructure for the API, PostgreSQL, and Redis.
- Added an optional Google Cloud Storage video-storage path and Cloud Run-compatible API configuration.
- Added API integration tests for health checks and the registration/login/logout lifecycle.
- Added GitHub Actions checks for workspace typechecking and API tests on pushes and pull requests.
- Added a main-branch Cloud Run deployment job using GitHub OIDC, followed by a live health-check smoke test.
- Confirmed the existing Cloud Run API is healthy at <https://matroom-api-lfzccft6va-uc.a.run.app>; the target project also contains the database, secret, and video bucket.
- Added this review and the follow-up actions below.

## Not completed / known gaps

- The live service is healthy, but automated GitHub deployment is not activated until Workload Identity Federation and repository variables are configured.
- The integration test suite has not been run locally because Docker Desktop is unavailable in this environment; GitHub Actions runs it with a PostgreSQL service.
- Messaging remains a placeholder; sample leaderboard clips are demo data; shared content is not deep-linked; account email verification and password recovery are not implemented.
- No device-level acceptance results, sprint velocity, or issue-tracker outcomes are available to report.

## Retrospective

### What went well

- The project has a clear separation between the Expo client, Express API, and local data services.
- Docker Compose gives contributors a reproducible local API/database setup.
- GCS-backed video persistence and optional Redis support provide a reasonable starting point for Cloud Run without committing cloud credentials.
- The CI workflow gates production deployment on tests and checks the deployed health endpoint instead of treating a completed deploy command as proof of service health.

### What could be improved

- Capture sprint goals, acceptance criteria, and ticket outcomes before sprint work begins so reviews can report verifiable outcomes.
- Add further API coverage for profile, video upload/storage, and social workflows.
- Document ownership and monitoring expectations for production database backups, migrations, Cloud Run revisions, and alerts.
- Validate the mobile app against a deployed API on physical iOS and Android devices before calling a release complete.

## Action items

1. Configure a GitHub Workload Identity Federation provider and deployment service account restricted to this repository's `main` branch.
2. Set the required GitHub repository variables, reusing the existing Cloud Run service, database, Secret Manager secret, and GCS bucket.
3. Merge a change to `main`, confirm the workflow deployment and smoke test succeed, and record the published Cloud Run URL here and in the project README.
4. Define the next sprint's measurable acceptance criteria, including device testing and coverage targets for the remaining API flows.
5. Prioritize a messaging design and implement deep links, email verification, and password recovery as separate tracked features.
