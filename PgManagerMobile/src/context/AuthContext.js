import React, { createContext, useState, useEffect, useContext, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { getGoogleIdToken, googleSignOut } from '../lib/googleSignin';

const AuthContext = createContext();

// Same user shape the screens used before: { id, name, email, phoneNumber, pgName, role }
const buildUserData = (user, profile) => {
    if (!user) return null;
    const meta = user.user_metadata || {};
    return {
        id: user.id,
        email: profile?.email ?? user.email,
        name: profile?.name ?? meta.name ?? meta.full_name ?? '',
        phoneNumber: profile?.phone_number ?? meta.phone_number ?? '',
        pgName: profile?.pg_name ?? meta.pg_name ?? 'My PG',
        role: profile?.role ?? 'User',
    };
};

const authErrorMessage = (error, fallback) => {
    const msg = error?.message || fallback;
    if (/Invalid login credentials/i.test(msg)) return 'Invalid email or password';
    if (/Email not confirmed/i.test(msg)) return 'Please confirm your email first. Check your inbox for the verification code.';
    if (/User already registered/i.test(msg)) return 'An account with this email already exists';
    if (/Network request failed|Failed to fetch/i.test(msg)) return 'Network error. Please check your internet connection.';
    return msg;
};

export const AuthProvider = ({ children }) => {
    const [session, setSession] = useState(null);
    const [userData, setUserData] = useState(null);
    const [isLoading, setIsLoading] = useState(true);

    const loadProfile = useCallback(async (user) => {
        if (!user) {
            setUserData(null);
            return;
        }
        const { data: profile, error } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', user.id)
            .maybeSingle();
        if (error) console.error('Error loading profile:', error.message);
        setUserData(buildUserData(user, profile));
    }, []);

    useEffect(() => {
        let mounted = true;

        supabase.auth.getSession().then(async ({ data: { session: current } }) => {
            if (!mounted) return;
            setSession(current);
            await loadProfile(current?.user);
            if (mounted) setIsLoading(false);
        });

        const { data: { subscription } } = supabase.auth.onAuthStateChange((event, newSession) => {
            setSession(newSession);
            // Don't await Supabase calls inside this callback (can deadlock) — defer instead.
            if (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'SIGNED_OUT') {
                setTimeout(() => loadProfile(newSession?.user), 0);
            }
        });

        return () => {
            mounted = false;
            subscription.unsubscribe();
        };
    }, [loadProfile]);

    // ---------- email / password ----------

    const login = async (email, password) => {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) return { success: false, message: authErrorMessage(error, 'Login failed') };
        return { success: true };
    };

    // Returns { success, needsVerification } — needsVerification is true when
    // "Confirm email" is enabled in Supabase (user must enter the emailed code).
    const signup = async ({ email, password, name, pgName }) => {
        const { data, error } = await supabase.auth.signUp({
            email: email.trim(),
            password,
            options: { data: { name: name?.trim() || null, pg_name: pgName?.trim() || 'My PG' } },
        });
        if (error) return { success: false, message: authErrorMessage(error, 'Sign up failed') };

        // Supabase returns a user with no identities when the email is already registered
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
            return { success: false, message: 'An account with this email already exists' };
        }
        return { success: true, needsVerification: !data.session };
    };

    const verifyEmail = async (email, code) => {
        const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'email' });
        if (error) return { success: false, message: authErrorMessage(error, 'Verification failed') };
        return { success: true };
    };

    const resendVerification = async (email) => {
        const { error } = await supabase.auth.resend({ type: 'signup', email: email.trim() });
        if (error) return { success: false, message: authErrorMessage(error, 'Could not resend code') };
        return { success: true };
    };

    // ---------- forgot password (code based — no deep links needed) ----------

    const sendPasswordReset = async (email) => {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim());
        if (error) return { success: false, message: authErrorMessage(error, 'Could not send reset code') };
        return { success: true };
    };

    const resetPassword = async (email, code, newPassword) => {
        const { error: verifyError } = await supabase.auth.verifyOtp({
            email: email.trim(),
            token: code.trim(),
            type: 'recovery',
        });
        if (verifyError) return { success: false, message: authErrorMessage(verifyError, 'Invalid or expired code') };

        const { error } = await supabase.auth.updateUser({ password: newPassword });
        if (error) return { success: false, message: authErrorMessage(error, 'Could not update password') };
        return { success: true };
    };

    // ---------- Google ----------

    const googleLogin = async () => {
        try {
            const idToken = await getGoogleIdToken();
            if (!idToken) return { success: false, cancelled: true };
            const { error } = await supabase.auth.signInWithIdToken({ provider: 'google', token: idToken });
            if (error) return { success: false, message: authErrorMessage(error, 'Google login failed') };
            return { success: true };
        } catch (error) {
            if (error?.code === 'SIGN_IN_CANCELLED' || error?.code === '12501') {
                return { success: false, cancelled: true };
            }
            console.error('Google login error:', error);
            return { success: false, message: error?.message || String(error) };
        }
    };

    // ---------- session / profile ----------

    const logout = async () => {
        await googleSignOut();
        const { error } = await supabase.auth.signOut();
        if (error) await supabase.auth.signOut({ scope: 'local' });
        setSession(null);
        setUserData(null);
    };

    const updateProfile = async (pgName, name, phoneNumber) => {
        if (!session?.user) return { success: false, message: 'Not logged in' };
        if (!pgName || !pgName.trim()) return { success: false, message: 'PG name is required' };

        const changes = { pg_name: pgName.trim(), name: name ?? null };
        if (phoneNumber !== null && phoneNumber !== undefined) changes.phone_number = phoneNumber;

        const { data: profile, error } = await supabase
            .from('profiles')
            .update(changes)
            .eq('id', session.user.id)
            .select('*')
            .single();
        if (error) return { success: false, message: error.message || 'Update failed' };

        setUserData(buildUserData(session.user, profile));
        return { success: true };
    };

    // Deletes the auth user + all rooms/tenants (database function delete_my_account)
    const deleteProfile = async () => {
        const { error } = await supabase.rpc('delete_my_account');
        if (error) return { success: false, message: error.message || 'Delete failed' };
        await googleSignOut();
        await supabase.auth.signOut({ scope: 'local' });
        setSession(null);
        setUserData(null);
        return { success: true };
    };

    return (
        <AuthContext.Provider value={{
            userToken: session?.access_token ?? null,
            session,
            userData,
            isLoading,
            login,
            signup,
            verifyEmail,
            resendVerification,
            sendPasswordReset,
            resetPassword,
            googleLogin,
            logout,
            updateProfile,
            deleteProfile,
        }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => useContext(AuthContext);
