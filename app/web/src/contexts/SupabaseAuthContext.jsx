import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';

import { supabase } from '@/lib/customSupabaseClient';
import { useToast } from '@/components/ui/use-toast';

const AuthContext = createContext(undefined);

export const AuthProvider = ({ children }) => {
  const { toast } = useToast();

  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  const handleSession = useCallback(async (session) => {
    setSession(session);
    setUser(session?.user ?? null);
    setLoading(false);
  }, []);

  useEffect(() => {
    const getSession = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      handleSession(session);
    };

    getSession();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        handleSession(session);
      }
    );

    return () => subscription.unsubscribe();
  }, [handleSession]);

  const signUp = useCallback(async (email, password, options) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options,
    });

    if (error) {
      // The backend answers with codes, not prose, and deliberately gives the SAME answer whether an
      // address is taken or the account was created - otherwise the sign-up form becomes a way to
      // enumerate who already has an account.
      const known = {
        unavailable:
          'That email or username is not available. Try a different one.',
        too_many_attempts:
          'Too many attempts from this connection. Wait a few minutes and try again.',
        invite_required:
          'Plutus is invite-only for now. Check the invite code you were sent.',
      };
      const msg = known[error.error] || known[error.message]
        || (error.status === 400
              ? 'Check the email address and use a password of at least 10 characters.'
              : null)
        || error.message
        || 'Something went wrong. Please try again.';

      toast({ variant: 'destructive', title: 'Could not create account',
              description: msg });
    }

    return { data, error };
  }, [toast]);

  const signIn = useCallback(async (emailOrUsername, password) => {
    // Username or email - both go straight to the backend.
    const identifier = emailOrUsername;

    const { data, error } = await supabase.auth.signInWithPassword({
      email: identifier,
      password,
    });

    if (error && error.message !== 'Email not confirmed') {
      const msg = error.error === 'too_many_attempts'
        ? `Too many sign-in attempts. Try again in about ${
            Math.ceil((error.retry_after_seconds || 900) / 60)} minutes.`
        : error.error === 'password_reset_required'
          // An admin locked the account after a sign-in from
          // a new place. Only shown when the password was right.
          ? 'For your safety this account was locked after an unusual sign-in. Contact support for a new password.'
        : error.error === 'invalid_credentials'
          // One message for both a wrong password and an unknown account.
          ? 'Incorrect email/username or password.'
          : (error.message || 'Something went wrong. Please try again.');

      toast({ variant: 'destructive', title: 'Could not sign in', description: msg });
    }

    return { data, error };
  }, [toast]);

  const signOut = useCallback(async () => {
    const { error } = await supabase.auth.signOut();

    if (error) {
      toast({
        variant: "destructive",
        title: "Sign out Failed",
        description: error.message || "Something went wrong",
      });
    }

    return { error };
  }, [toast]);

  const deleteAccount = useCallback(async () => {
    if (!user) {
      return { error: { message: 'No user logged in' } };
    }

    try {
      // Delete user data from Supabase Note: Deleting from auth.users requires admin privileges We'll
      // delete the profile and related data first
      const { error: profileError } = await supabase
        .from('profiles')
        .delete()
        .eq('id', user.id);

      if (profileError) {
        throw profileError;
      }

      // Sign out after deletion
      await signOut();

      return { error: null };
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Account Deletion Failed",
        description: error.message || "Something went wrong",
      });
      return { error };
    }
  }, [user, signOut, toast]);

  const value = useMemo(() => ({
    user,
    session,
    loading,
    signUp,
    signIn,
    signOut,
    deleteAccount,
  }), [user, session, loading, signUp, signIn, signOut, deleteAccount]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
