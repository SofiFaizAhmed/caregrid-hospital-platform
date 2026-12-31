import { configureStore } from '@reduxjs/toolkit'
import authReducer from './authSlice.js'
import bedsReducer from './bedsSlice.js'
import opdReducer from './opdSlice.js'

export const store = configureStore({
  // Login actions and session state contain credentials. Keep them out of extension history.
  devTools: false,
  reducer: {
    auth: authReducer,
    beds: bedsReducer,
    opd: opdReducer,
  },
})
