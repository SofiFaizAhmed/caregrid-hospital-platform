import { useSelector } from 'react-redux'
import { Navigate } from 'react-router-dom'
import { getDefaultRouteForRole } from '../utils/roleRouting.js'

function SignupPage() {
  const { accessToken, user } = useSelector((state) => state.auth)

  if (accessToken && user) {
    const targetRoute = getDefaultRouteForRole(user.role)
    if (targetRoute !== '/login') {
      return <Navigate to={targetRoute} replace />
    }
  }

  return <Navigate to="/login?portal=user&mode=signup" replace />
}

export default SignupPage
