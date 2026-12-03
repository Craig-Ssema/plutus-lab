import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/SupabaseAuthContext';

// Signed-out visitors go to Sign in, and come back here afterwards.
const ProtectedRoute = ({ children }) => {
  const { session, loading } = useAuth();
  const location = useLocation();

  if (loading) return null;
  if (!session) return <Navigate to="/signin" replace state={{ from: location.pathname + location.search }} />;
  return children;
};

export default ProtectedRoute;
