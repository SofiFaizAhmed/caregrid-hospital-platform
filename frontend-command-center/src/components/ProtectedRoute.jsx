import { useSelector } from 'react-redux'
import { Navigate } from 'react-router-dom'
import {
  canRoleAccessRoute,
  getDefaultRouteForRole,
} from '../utils/roleRouting.js'

function ProtectedRoute({ requiredArea = 'staff', children }) {
  const { accessToken, user } = useSelector((state) => state.auth)

  if (!accessToken || !user) {
    return <Navigate to="/login" replace />
  }

  if (!canRoleAccessRoute(user.role, requiredArea)) {
    const fallbackRoute = getDefaultRouteForRole(user.role)
    return <Navigate to={fallbackRoute} replace />
  }

  return children
}

export default ProtectedRoute
