export const env = {
  /** The API in /functions is served from the dashboard's own address. */
  apiUrl: (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/$/, ''),
  appName: import.meta.env.VITE_APP_NAME || 'M.Power Engineering Admin',
};
