import { useSelector } from 'react-redux'
import { Navigate, Route, Routes } from 'react-router-dom'
import ProtectedRoute from './components/ProtectedRoute.jsx'
import DashboardPage from './pages/DashboardPage.jsx'
import GuestHospitalsPage from './pages/GuestHospitalsPage.jsx'
import LoginPage from './pages/LoginPage.jsx'
import SignupPage from './pages/SignupPage.jsx'
import UserHomePage from './pages/UserHomePage.jsx'
import { getDefaultRouteForRole } from './utils/roleRouting.js'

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
      <Route path="/hospitals" element={<GuestHospitalsPage />} />
      <Route
        path="/home"
        element={
          <ProtectedRoute requiredArea="public">
            <UserHomePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute requiredArea="staff">
            <DashboardPage />
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<RoleAwareRedirect />} />
    </Routes>
  )
}

export default App
