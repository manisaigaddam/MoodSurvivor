# Deploying The MoodSurvivor UI

This folder is now the only frontend that should be deployed.

## Required environment variable

Create a `.env` file locally or set the platform environment variable:

```env
VITE_SERVER_URL=http://YOUR_BACKEND_DOMAIN_OR_IP:3000
```

Use `.env.example` as the template.

## Local test

```bash
npm install
npm run build
npm run preview
```

## Static hosting platforms

Any static host works because this is a Vite React app.

Typical build settings:

- Build command: `npm run build`
- Output directory: `dist`

## Important

- The backend and WebSocket server still run from the `vps` app.
- `VITE_SERVER_URL` must point to that backend.
- Do not commit a real `.env` file with your deployed server URL if you want the repo to stay generic.
