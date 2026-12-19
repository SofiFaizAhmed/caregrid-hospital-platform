import { configureStore } from '@reduxjs/toolkit'
import authReducer from './authSlice.js'
import bedsReducer from './bedsSlice.js'

export const store = configureStore({
  reducer: {
    auth: authReducer,
    beds: bedsReducer,
  },
})
