# Matroom

Matroom is a wrestling-focused social app with an Expo/React Native client, an Express API, and Dockerized PostgreSQL and Redis services.

## Project status

Matroom is an active local-development prototype. The main account, video, and social flows are implemented; messaging and production hosting are not.

### Implemented

- Email/password registration and sign-in; account profiles store weight class, school, and season record.
- A vertical video feed with MP4/MOV uploads, captions, authenticated playback, and profile-owned video removal. Playback speed can be cycled between normal, 0.75x, 0.5x, and 0.25x across clips.
- Per-account likes and dislikes, comments, and share counts. Commenters are labeled by school when available. The device share menu shares a caption and video ID.
- A Community screen lets wrestlers find public profiles by school or weight class, follow or unfollow them, and see follower/following totals. Account email addresses are not exposed.
- Users can block accounts from Community, clips, and comments. Blocking hides profiles and clips in both directions, prevents further interactions, removes mutual follows, and supports unblocking from Profile without notifying the blocked user.
- A King of the Hill leaderboard. Each account has one nomination and can move it to another video. The owner earns one permanent badge the first time each distinct video reaches #1; accumulated badges appear on their profile. Three animated sample leaders appear until real nominations exist.
- A daily top-three leaderboard for nominated videos uploaded during the current UTC day, with persistent in-app alerts when a clip enters the top three or first wins King of the Hill.
- The navigation bar can be docked to the top, bottom, left, or right screen edge from Profile settings; the choice is saved on the device.
- Video uploads are analyzed with Vertex AI Gemini before publishing. Clearly unrelated clips are rejected; uncertain clips and analysis failures remain private in an admin review queue.
- Docker Compose services for the API, PostgreSQL, and Redis. Video files persist in the `videos_data` volume.
- Video storage can use the local Docker volume for development or a Google Cloud Storage bucket for Cloud Run.

### Current limitations

- Messages is a placeholder.
- Achievement alerts are in-app only; device push notifications are not configured.
- Automatic video analysis requires Google Cloud Storage and Vertex AI configuration. Without them, uploads remain unpublished in the review queue.
- King of the Hill sample cards are demo data, not playable clips.
- Shared captions and video IDs are not deep links.
- Sign-in has no email verification or password recovery.
- Cloud Run still requires production PostgreSQL configuration and a Cloud Storage bucket with access granted to the service account. Redis is optional in production; the current app does not use it for application data.

## Technology

- Mobile: Expo, React Native, TypeScript, Expo Go
- API: Node.js 22+, Express, TypeScript
- Data: PostgreSQL and Redis
- Local infrastructure: Docker Compose

## Setup

### Requirements

- Docker Desktop (or Docker Engine with the Compose plugin)
- Node.js 22.13 or newer and npm
- Expo Go on a physical device, or an iOS/Android simulator

### Start the API and data services

1. Copy the root `.env.example` to `.env`. Its credentials are development defaults; change them before exposing the services.
2. From the repository root, start the stack:

   ```sh
   docker compose up --build -d
   ```

3. Check that the services are healthy:

   ```sh
   docker compose ps
   ```

   The API health endpoint is <http://localhost:3000/api/health>. It reports PostgreSQL and Redis status.

### Start the mobile app

1. Copy `apps/mobile/.env.example` to `apps/mobile/.env`.
2. Set `EXPO_PUBLIC_API_URL`:
   - Physical device on the same Wi-Fi: use your computer's LAN IP, for example `http://192.168.1.25:3000`.
   - Simulator: use the API address reachable from that simulator.
3. Install dependencies and start Expo:

   ```sh
   npm install
   npm run dev:mobile
   ```

4. Open the project in Expo Go by scanning the QR code. Sign in or create an account, then use the Feed and Profile tabs.

The Expo app runs on the host rather than in Docker so it can connect to simulators and physical devices.

## Features and data

- Video uploads accept MP4 or MOV clips up to 60 seconds and 100 MB. Captions are optional.
- PostgreSQL stores account profiles, video metadata, reactions, nominations, comments, and share counts. Redis is used for local health checks but is optional in production.
- The daily leaderboard ranks today's UTC uploads by current nomination count, with the King of the Hill tie-break order. Alerts are deduplicated per video and UTC day for daily top-three entries, and once per winning video for King of the Hill.
- Video moderation uses Gemini video understanding to classify clips as wrestling-related, unrelated, or uncertain. Only confidently related uploads publish automatically; unrelated clips are discarded, while uncertain or unavailable analysis requires admin approval.
- Uploaded video files are stored in the Compose `videos_data` volume. `docker compose down` preserves the volumes.
- To use Google Cloud Storage instead, set `VIDEO_STORAGE_DRIVER=gcs` and `GCS_BUCKET` to the bucket name. Grant the API's runtime service account permission to create, read, and delete objects in that bucket. The API uses Google Application Default Credentials; do not put a service-account key in the repository.
- Switching an existing deployment to GCS does not copy files from `videos_data`; migrate those files to the bucket with their existing filenames before switching the database/API over.
- On Cloud Run, the API listens on the platform-provided `PORT`. Set `DATABASE_URL` to a Secret Manager-backed Cloud SQL connection URL and attach the Cloud SQL instance to the service. `REDIS_URL` can be omitted.
- **Do not run `docker compose down -v`** unless you intend to delete the database, cache, and uploaded videos.

To run the API directly on the host, start only PostgreSQL and Redis with `docker compose up -d postgres redis`, then run `npm run dev:api` in a separate terminal.

## Development checks

From the repository root:

```sh
npm run typecheck
npm run build --workspace @matroom/api
```

Run the API integration tests against a local PostgreSQL database:

```powershell
docker compose up -d postgres
$env:DATABASE_URL = "postgresql://matroom:change-this-local-password@localhost:5432/matroom"
npm run test --workspace @matroom/api
```

For mobile bundle validation:

```sh
npm exec --workspace @matroom/mobile -- expo export --platform ios
```

## Continuous integration and deployment

The GitHub Actions workflow at `.github/workflows/ci-cd.yml` runs workspace typechecks and API integration tests on every push and pull request. Successful pushes to `main` deploy the API to Google Cloud Run and smoke-test its `/api/health` URL. The workflow uses GitHub OIDC/Google Workload Identity Federation; do not store service-account key files in GitHub.

Configure these GitHub repository variables before enabling deployment:

| Variable | Value for the inspected project |
| --- | --- |
| `GCP_PROJECT_ID` | `rize-final` |
| `GCP_REGION` | `us-central1` |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Full resource name for a provider restricted to this repository's `main` branch (not yet created) |
| `GCP_DEPLOYER_SERVICE_ACCOUNT` | Email for a dedicated deployment identity (not yet created) |
| `GCP_RUNTIME_SERVICE_ACCOUNT` | `matroom-api@rize-final.iam.gserviceaccount.com` |
| `GCS_BUCKET` | `rize-final-matroom-videos` |
| `GCP_DATABASE_SECRET` | `matroom-database-url` |
| `CLOUD_SQL_INSTANCE` | `rize-final:us-central1:rize-final-matroom-db` |

Grant the deployer service account `roles/run.admin`, `roles/cloudbuild.builds.editor`, `roles/artifactregistry.writer`, and `roles/serviceusage.serviceUsageConsumer`; grant it `roles/iam.serviceAccountUser` on the runtime service account. Bind the GitHub Workload Identity principal to the deployer service account with `roles/iam.workloadIdentityUser`, restricted to this repository and the `refs/heads/main` ref. Grant the runtime service account `roles/secretmanager.secretAccessor` on the database secret and `roles/storage.objectAdmin` on the video bucket; enable `roles/cloudsql.client` if using Cloud SQL. Enable Cloud Run, Cloud Build, Artifact Registry, Secret Manager, IAM Credentials, and Cloud SQL Admin (when applicable) APIs in the project. Set up Workload Identity Federation to trust this repository and its `main` branch. The first successful `main` deployment publishes the actual service URL in the GitHub Actions run summary; the workflow fails its smoke test unless that URL returns a healthy API response.

The existing Cloud Run API is <https://matroom-api-lfzccft6va-uc.a.run.app>; its `/api/health` endpoint returned a healthy response during this review. The verified project already has its Cloud Run service, PostgreSQL instance, database secret, and video bucket. The missing piece for automated GitHub deployment is Workload Identity Federation and the corresponding GitHub repository variables. The mobile app must use the API URL as `EXPO_PUBLIC_API_URL`.

### Configure video moderation and admin review

The Cloud Run deployment sets `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION=global`, and `VERTEX_AI_MODEL` (defaults to `gemini-3.8-flash`). Enable the Vertex AI API and grant the Cloud Run runtime service account `roles/aiplatform.user`. The Vertex AI service agent also needs read access to the video bucket so Gemini can analyze the private `gs://` upload; grant it `roles/storage.objectViewer` on that bucket. Keep the bucket private. Gemini analysis incurs Vertex AI usage charges for uploads.

Create the moderator's Matroom account, then promote it using an authorized database session:

```sql
UPDATE app_users SET is_admin = TRUE WHERE email = lower('admin@example.com');
```

Admins see the Review tab in the mobile app. Approving a clip publishes it to the feed; rejecting it removes its stored file. If Vertex AI is unavailable or cannot confidently classify a clip, the upload remains pending rather than being published. For local analysis, use a private GCS bucket and set `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, and `VERTEX_AI_MODEL` in `.env`; local-disk-only uploads go to the review queue because Vertex AI cannot read local files.

Sprint review and retrospective: [docs/sprint-review-retrospective.md](./docs/sprint-review-retrospective.md).

## AI tool usage

GitHub Copilot in VS Code was used as an AI development assistant throughout the project. It assisted with Docker/Compose setup, account and profile flows, video upload/feed work, social interactions, King of the Hill, Expo troubleshooting, and documentation.

Changes were checked with the TypeScript checks, API builds, Expo iOS bundle exports, Docker health checks, and focused API integration checks for uploads, ownership, reactions, comments, shares, and nominations. These checks do not replace manual testing on a device or a security review before production deployment.
