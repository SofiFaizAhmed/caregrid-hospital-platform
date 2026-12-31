import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import './index.css'
import { store } from './store/store.js'

// The local preview API allows one browser origin. Keep links and hashes intact.
if (
  import.meta.env.DEV &&
  window.location.hostname === 'localhost' &&
  (import.meta.env.VITE_LOCAL_PRACTICE === 'true' ||
    (window.location.port === '5184' && import.meta.env.VITE_API_BASE_URL === 'http://127.0.0.1:8011'))
) {
  const url = new URL(window.location.href)
  url.hostname = '127.0.0.1'
  window.location.replace(url.href)
} else {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <Provider store={store}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </Provider>
    </StrictMode>
  )
}
