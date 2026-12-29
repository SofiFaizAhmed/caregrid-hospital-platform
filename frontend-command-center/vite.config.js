import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ command, mode }) => {
  if (command === 'build' && (process.env.RENDER === 'true' || process.env.CAREGRID_HOSTED === 'true')) {
    const env = loadEnv(mode, process.cwd(), 'VITE_')
    const api = URL.parse(env.VITE_API_BASE_URL)
    if (!api || api.protocol !== 'https:' || api.origin !== env.VITE_API_BASE_URL.replace(/\/+$/, '') ||
        ['localhost', '127.0.0.1', '[::1]'].includes(api.hostname)) {
      throw new Error('Set VITE_API_BASE_URL to the hosted HTTPS API origin.')
    }
    const flags = ['VITE_LOCAL_PRACTICE', 'VITE_QUICK_PRACTICE', 'VITE_PRACTICE_TRIPS', 'VITE_ENABLE_STAFF_INVITATIONS']
    if (flags.some(key => env[key] === 'true')) {
      throw new Error('Disable practice features and invitations before hosting.')
    }
    if (Object.keys(env).some(key => /SECRET|PASSWORD|TOKEN|PRIVATE_KEY|API_KEY|DATABASE_URL/.test(key))) {
      throw new Error('Remove secrets from public VITE_ variables.')
    }
  }
  return {
    plugins: [react()],
    server: { port: 5174, strictPort: true },
  }
})
