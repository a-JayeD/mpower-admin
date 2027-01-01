const apiUrl = import.meta.env.VITE_API_URL;
if (!apiUrl) throw new Error('Missing VITE_API_URL. Set it in Render (or .env.local) and rebuild.');

export const env = {
  /** Address of the API service (server/). Set at build time. */
  apiUrl: apiUrl.replace(/\/$/, ''),
  appName: import.meta.env.VITE_APP_NAME || 'M.Power Engineering Admin',
};
