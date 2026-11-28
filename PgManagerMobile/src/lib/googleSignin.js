// Google Sign-In is a native module: it works in development/EAS builds but
// NOT in Expo Go. Load it defensively so the rest of the app (email login)
// still works in Expo Go.
let GoogleSignin = null;
try {
    // eslint-disable-next-line global-require
    GoogleSignin = require('@react-native-google-signin/google-signin').GoogleSignin;
} catch (e) {
    GoogleSignin = null;
}

const WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;

export const isGoogleConfigured = () =>
    !!GoogleSignin && !!WEB_CLIENT_ID && !WEB_CLIENT_ID.includes('YOUR_');

export const configureGoogleSignIn = () => {
    if (!isGoogleConfigured()) return;
    GoogleSignin.configure({
        // Must be the *Web* OAuth client ID — the same one entered in
        // Supabase Dashboard → Authentication → Providers → Google.
        webClientId: WEB_CLIENT_ID,
        scopes: ['profile', 'email'],
        offlineAccess: false,
    });
};

/** Opens the Google account picker and returns the Google ID token. */
export const getGoogleIdToken = async () => {
    if (!GoogleSignin) {
        throw new Error('Google Sign-In is not available in Expo Go. Use a development build (npx expo run:android).');
    }
    if (!WEB_CLIENT_ID || WEB_CLIENT_ID.includes('YOUR_')) {
        throw new Error('Google Sign-In is not configured. Set EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID in .env');
    }
    await GoogleSignin.hasPlayServices();
    try {
        await GoogleSignin.signOut(); // clear cached account so the picker always shows
    } catch (e) {
        // ignore
    }
    const userInfo = await GoogleSignin.signIn();
    if (userInfo?.type === 'cancelled') return null;
    const idToken = userInfo?.data?.idToken || userInfo?.idToken;
    if (!idToken) throw new Error('No Google token received');
    return idToken;
};

export const googleSignOut = async () => {
    if (!GoogleSignin) return;
    try {
        await GoogleSignin.signOut();
    } catch (e) {
        // ignore
    }
};
