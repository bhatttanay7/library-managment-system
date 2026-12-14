# Publish LMS on Render

This guide deploys the React website and Fastify API together as one Render web service, with a separate Render PostgreSQL database. The included `render.yaml` defines both services, builds the Vite app, initializes the schema, and connects the app to the database.

## Before you start

1. Create a GitHub account if you do not already have one.
2. Install Git, then open PowerShell in the project folder: `C:\Users\bhatt\Desktop\LMS`.
3. Make sure your local `.env` is not tracked or uploaded. It contains local credentials; Render will ask for the production admin email and password during setup. Never put passwords or database URLs in `render.yaml` or commit `.env`.
4. Choose your database plan before deployment. The Blueprint currently uses Render's free database plan for a trial. Free Render Postgres expires after 30 days; after its 14-day recovery window, Render deletes the database and its data. For a persistent live library, change `plan: free` under `databases` in `render.yaml` to a paid plan shown in your Render dashboard before creating the Blueprint. Render may charge for paid services.

## 1. Push the project to GitHub

Create an empty GitHub repository, then run these commands from the project folder. Replace the URL with your repository's URL:

```powershell
git init
git add .
git status
git commit -m "Prepare LMS for Render"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
git push -u origin main
```

Before committing, inspect `git status` and confirm `.env` is not listed. The repository should contain `render.yaml`, `package.json`, `package-lock.json`, `server/`, and `src/`.

## 2. Create the Render services from the Blueprint

1. Sign in at [Render](https://dashboard.render.com/).
2. Select **New** → **Blueprint**.
3. Connect GitHub if asked, then choose the repository you just pushed and its `main` branch.
4. Render reads the root `render.yaml` and shows one web service and one PostgreSQL database. Review the plans and pricing before continuing. If you want persistent data, make the paid database plan change described above first.
5. When prompted, enter the admin email and a strong password of at least 10 characters. These become `ADMIN_EMAIL` and `ADMIN_PASSWORD` on Render. Render generates `JWT_SECRET` automatically. Keep these credentials private.
6. Select **Apply** to create and deploy the Blueprint.

The `DATABASE_URL` is linked to the database's private connection string automatically. Do not paste your local pgAdmin connection details into Render. The web service runs `npm run db:init` before starting the server. This creates or updates tables and seeds the admin, default theme/menu, and starter catalog while retaining existing records. Do not use `npm run db:reset` on a live database.

## 3. Wait for the first deployment

1. Open the web service in the Render dashboard and select **Events** or **Logs**.
2. Wait for `npm ci`, `npm run build`, database initialization, and the start command to finish successfully.
3. Render checks `/api/health`. When the service is **Live**, open its `https://...onrender.com` URL.
4. Sign in with the admin email and password entered during Blueprint setup. Register a separate member account to check the member flow.
5. Confirm the book catalog loads and that the admin can open **Loan board** and manage requests. The website and API share the same service URL.

## 4. Keep the deployment updated

Push changes to the connected branch to trigger a new Render deployment:

```powershell
git add .
git commit -m "Describe your change"
git push
```

Render rebuilds the frontend and restarts the server. Database initialization runs on each deployment and is designed to be safe to repeat. It also updates the seeded admin password from the current `ADMIN_PASSWORD` value, so changing that variable changes the admin login password.

## Troubleshooting

- **Build fails at `npm ci`:** Make sure `package-lock.json` is committed and matches `package.json`; run `npm install` locally, then commit the updated lockfile.
- **Deployment exits during startup or database initialization:** Check the web service logs and confirm the database service is available and `DATABASE_URL` is present in the web service environment.
- **Health check fails:** The web service must start successfully and listen on Render's `PORT`. The app reads that port automatically; inspect the startup logs for the first error.
- **Admin login fails:** In the Render web service's **Environment** settings, check `ADMIN_EMAIL` and `ADMIN_PASSWORD`, save any correction, then redeploy. The password must have at least 10 characters.
- **The free site takes a while to open:** Free web services spin down after 15 minutes idle and can take about a minute to start again. A paid web service does not spin down.
- **Need a custom domain:** Add it under the web service's **Settings** → **Custom Domains**, then follow Render's DNS instructions. Render provisions HTTPS for configured domains.
- **Need data to persist beyond a trial:** Upgrade the database before its expiration. Free Render Postgres expires after 30 days and has a 14-day recovery window before deletion.

## Render documentation

- [Blueprints and `render.yaml`](https://render.com/docs/blueprint-spec)
- [Create a Render Postgres database](https://render.com/docs/postgresql-creating-connecting)
- [Render free instance limitations](https://render.com/docs/free)
- [Set environment variables](https://render.com/docs/configure-environment-variables)
- [Add a custom domain](https://render.com/docs/custom-domains)
