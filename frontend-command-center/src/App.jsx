import { lazy, Suspense } from 'react'
import { useSelector } from 'react-redux'
import { Navigate, Route, Routes } from 'react-router-dom'
import ProtectedRoute from './components/ProtectedRoute.jsx'
import HospitalsPage from './pages/HospitalsPage.jsx'
import LoginPage from './pages/LoginPage.jsx'
import SignupPage from './pages/SignupPage.jsx'
import { getDefaultRouteForRole } from './utils/roleRouting.js'

const DashboardPage = lazy(() => import('./pages/DashboardPage.jsx'))

function RoleAwareRedirect() {
  const { accessToken, user } = useSelector((state) => state.auth)
  if (!accessToken || !user) {
    return <Navigate to="/login" replace />
  }
  return <Navigate to={getDefaultRouteForRole(user.role)} replace />
}

function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route path="/hospitals" element={<HospitalsPage />} />
      <Route
        path="/home"
        element={
          <ProtectedRoute requiredArea="public">
            <HospitalsPage signedIn />
          </ProtectedRoute>
        }
      />
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute requiredArea="staff">
            <Suspense fallback={<p role="status" className="p-4">Opening workspace…</p>}>
              <DashboardPage />
            </Suspense>
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<RoleAwareRedirect />} />
    </Routes>
  )
}

export default App
