import React, { useState } from 'react';
import {
    View,
    Text,
    TextInput,
    TouchableOpacity,
    StyleSheet,
    ActivityIndicator,
    Alert,
    KeyboardAvoidingView,
    Platform,
    ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { COLORS } from '../constants/theme';
import { isSupabaseConfigured } from '../lib/supabase';

// Screen modes
const MODE = {
    LOGIN: 'login',
    SIGNUP: 'signup',
    VERIFY: 'verify', // enter the code emailed after sign-up (only when "Confirm email" is on)
    FORGOT: 'forgot', // request a password reset code
    RESET: 'reset',   // enter reset code + new password
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const LoginScreen = () => {
    const {
        login, signup, verifyEmail, resendVerification,
        sendPasswordReset, resetPassword, googleLogin,
    } = useAuth();

    const [mode, setMode] = useState(MODE.LOGIN);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [name, setName] = useState('');
    const [pgName, setPgName] = useState('');
    const [code, setCode] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [loading, setLoading] = useState(false);

    const switchMode = (next) => {
        setMode(next);
        setPassword('');
        setConfirmPassword('');
        setCode('');
    };

    const validEmail = () => {
        if (!EMAIL_RE.test(email.trim())) {
            Alert.alert('Error', 'Please enter a valid email address');
            return false;
        }
        return true;
    };

    const validNewPassword = () => {
        if (password.length < 6) {
            Alert.alert('Error', 'Password must be at least 6 characters');
            return false;
        }
        if (password !== confirmPassword) {
            Alert.alert('Error', 'Passwords do not match');
            return false;
        }
        return true;
    };

    const run = async (fn) => {
        setLoading(true);
        try {
            return await fn();
        } finally {
            setLoading(false);
        }
    };

    // ---------- handlers ----------

    const handleLogin = async () => {
        if (!email || !password) {
            Alert.alert('Error', 'Please enter email and password');
            return;
        }
        if (!validEmail()) return;
        const result = await run(() => login(email, password));
        if (!result.success) {
            if (/confirm your email/i.test(result.message)) {
                Alert.alert('Email not verified', result.message);
                switchMode(MODE.VERIFY);
            } else {
                Alert.alert('Login Failed', result.message);
            }
        }
    };

    const handleSignup = async () => {
        if (!email || !password || !pgName.trim()) {
            Alert.alert('Error', 'Please enter email, PG name and password');
            return;
        }
        if (!validEmail() || !validNewPassword()) return;

        const result = await run(() => signup({ email, password, name, pgName }));
        if (!result.success) {
            Alert.alert('Sign Up Failed', result.message);
            return;
        }
        if (result.needsVerification) {
            switchMode(MODE.VERIFY);
            Alert.alert('Verify your email', `We sent a verification code to ${email.trim()}. Enter it to activate your account.`);
        }
        // Otherwise the user is already logged in and the app switches to the dashboard.
    };

    const handleVerify = async () => {
        if (!code.trim()) {
            Alert.alert('Error', 'Please enter the verification code');
            return;
        }
        const result = await run(() => verifyEmail(email, code));
        if (!result.success) Alert.alert('Verification Failed', result.message);
    };

    const handleResend = async () => {
        if (!validEmail()) return;
        const result = await run(() => resendVerification(email));
        Alert.alert(result.success ? 'Code sent' : 'Error', result.success ? `A new code was sent to ${email.trim()}` : result.message);
    };

    const handleSendReset = async () => {
        if (!validEmail()) return;
        const result = await run(() => sendPasswordReset(email));
        if (!result.success) {
            Alert.alert('Error', result.message);
            return;
        }
        switchMode(MODE.RESET);
        Alert.alert('Check your email', `If an account exists for ${email.trim()}, a reset code has been sent.`);
    };

    const handleResetPassword = async () => {
        if (!code.trim()) {
            Alert.alert('Error', 'Please enter the reset code');
            return;
        }
        if (!validNewPassword()) return;
        const result = await run(() => resetPassword(email, code, password));
        if (!result.success) {
            Alert.alert('Reset Failed', result.message);
        } else {
            Alert.alert('Success', 'Your password has been updated.');
        }
    };

    const handleGoogleLogin = async () => {
        const result = await run(() => googleLogin());
        if (!result.success && !result.cancelled) {
            Alert.alert('Google Login Failed', result.message);
        }
    };

    // ---------- UI pieces ----------

    const emailInput = (
        <TextInput
            style={styles.input}
            placeholder="Email"
            placeholderTextColor={COLORS.textSecondary}
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoComplete="email"
            autoCorrect={false}
        />
    );

    const passwordInput = (placeholder = 'Password') => (
        <View style={styles.passwordRow}>
            <TextInput
                style={[styles.input, styles.passwordInput]}
                placeholder={placeholder}
                placeholderTextColor={COLORS.textSecondary}
                value={password}
                onChangeText={setPassword}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
            />
            <TouchableOpacity style={styles.eyeButton} onPress={() => setShowPassword(!showPassword)}>
                <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={22} color={COLORS.textSecondary} />
            </TouchableOpacity>
        </View>
    );

    const confirmPasswordInput = (
        <TextInput
            style={styles.input}
            placeholder="Confirm Password"
            placeholderTextColor={COLORS.textSecondary}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            autoCorrect={false}
        />
    );

    const codeInput = (placeholder) => (
        <TextInput
            style={styles.input}
            placeholder={placeholder}
            placeholderTextColor={COLORS.textSecondary}
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            maxLength={10}
        />
    );

    const primaryButton = (label, onPress, color) => (
        <TouchableOpacity
            style={[styles.button, color && { backgroundColor: color }]}
            onPress={onPress}
            disabled={loading}
        >
            {loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{label}</Text>}
        </TouchableOpacity>
    );

    const link = (label, onPress, extraStyle) => (
        <TouchableOpacity style={[styles.linkButton, extraStyle]} onPress={onPress} disabled={loading}>
            <Text style={styles.linkText}>{label}</Text>
        </TouchableOpacity>
    );

    const titles = {
        [MODE.LOGIN]: 'PgManager Login',
        [MODE.SIGNUP]: 'Create Account',
        [MODE.VERIFY]: 'Verify Email',
        [MODE.FORGOT]: 'Forgot Password',
        [MODE.RESET]: 'Reset Password',
    };

    return (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.container}>
            <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                <View style={styles.card}>
                    <Text style={styles.title}>{titles[mode]}</Text>

                    {!isSupabaseConfigured && (
                        <View style={styles.warningBox}>
                            <Text style={styles.warningText}>
                                Supabase is not configured. Add EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY to .env and restart Expo.
                            </Text>
                        </View>
                    )}

                    {mode === MODE.LOGIN && (
                        <>
                            {emailInput}
                            {passwordInput()}
                            {primaryButton('Login', handleLogin)}
                            {link('Forgot password?', () => switchMode(MODE.FORGOT), { marginTop: 15 })}

                            <View style={styles.orDivider}>
                                <View style={styles.orLine} />
                                <Text style={styles.orText}>OR</Text>
                                <View style={styles.orLine} />
                            </View>

                            <TouchableOpacity style={styles.googleButton} onPress={handleGoogleLogin} disabled={loading}>
                                <Ionicons name="logo-google" size={20} color="#DB4437" />
                                <Text style={styles.googleButtonText}>Sign in with Google</Text>
                            </TouchableOpacity>

                            {link('New here? Create an account', () => switchMode(MODE.SIGNUP), { marginTop: 20 })}
                        </>
                    )}

                    {mode === MODE.SIGNUP && (
                        <>
                            <TextInput
                                style={styles.input}
                                placeholder="Your Name"
                                placeholderTextColor={COLORS.textSecondary}
                                value={name}
                                onChangeText={setName}
                            />
                            <TextInput
                                style={styles.input}
                                placeholder="PG Name"
                                placeholderTextColor={COLORS.textSecondary}
                                value={pgName}
                                onChangeText={setPgName}
                            />
                            {emailInput}
                            {passwordInput()}
                            {confirmPasswordInput}
                            {primaryButton('Create Account', handleSignup)}
                            {link('Already have an account? Login', () => switchMode(MODE.LOGIN), { marginTop: 20 })}
                        </>
                    )}

                    {mode === MODE.VERIFY && (
                        <>
                            <Text style={styles.helpText}>
                                Enter the verification code sent to your email.
                            </Text>
                            {emailInput}
                            {codeInput('Verification Code')}
                            {primaryButton('Verify', handleVerify)}
                            {link('Resend code', handleResend, { marginTop: 15 })}
                            {link('Back to Login', () => switchMode(MODE.LOGIN), { marginTop: 15 })}
                        </>
                    )}

                    {mode === MODE.FORGOT && (
                        <>
                            <Text style={styles.helpText}>
                                Enter your account email. We'll send you a code to reset your password.
                            </Text>
                            {emailInput}
                            {primaryButton('Send Reset Code', handleSendReset, COLORS.secondary)}
                            {link('I already have a code', () => switchMode(MODE.RESET), { marginTop: 15 })}
                            {link('Back to Login', () => switchMode(MODE.LOGIN), { marginTop: 15 })}
                        </>
                    )}

                    {mode === MODE.RESET && (
                        <>
                            {emailInput}
                            {codeInput('Reset Code')}
                            {passwordInput('New Password')}
                            {confirmPasswordInput}
                            {primaryButton('Update Password', handleResetPassword)}
                            {link('Back to Login', () => switchMode(MODE.LOGIN), { marginTop: 20 })}
                        </>
                    )}
                </View>
            </ScrollView>
        </KeyboardAvoidingView>
    );
};

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: COLORS.background,
    },
    scroll: {
        flexGrow: 1,
        justifyContent: 'center',
        padding: 20,
    },
    card: {
        backgroundColor: COLORS.white,
        padding: 20,
        borderRadius: 10,
        elevation: 5,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 4,
    },
    title: {
        fontSize: 24,
        fontWeight: 'bold',
        marginBottom: 20,
        textAlign: 'center',
        color: COLORS.primary,
    },
    input: {
        borderWidth: 1,
        borderColor: '#ddd',
        padding: 15,
        borderRadius: 8,
        marginBottom: 15,
        fontSize: 16,
        color: COLORS.text,
    },
    passwordRow: {
        position: 'relative',
        justifyContent: 'center',
    },
    passwordInput: {
        paddingRight: 50,
    },
    eyeButton: {
        position: 'absolute',
        right: 12,
        top: 14,
        padding: 2,
    },
    button: {
        backgroundColor: COLORS.primary,
        padding: 15,
        borderRadius: 8,
        alignItems: 'center',
    },
    buttonText: {
        color: '#fff',
        fontSize: 16,
        fontWeight: 'bold',
    },
    linkButton: {
        alignItems: 'center',
    },
    linkText: {
        color: COLORS.primary,
        textDecorationLine: 'underline',
    },
    orDivider: {
        flexDirection: 'row',
        alignItems: 'center',
        marginVertical: 15,
    },
    orLine: {
        flex: 1,
        height: 1,
        backgroundColor: COLORS.border,
    },
    orText: {
        width: 40,
        textAlign: 'center',
        color: COLORS.textSecondary,
        fontWeight: 'bold',
    },
    googleButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        borderWidth: 1,
        borderColor: '#ddd',
        backgroundColor: COLORS.white,
        padding: 14,
        borderRadius: 8,
    },
    googleButtonText: {
        fontSize: 16,
        fontWeight: '600',
        color: '#333',
    },
    helpText: {
        color: COLORS.textSecondary,
        marginBottom: 15,
        textAlign: 'center',
    },
    warningBox: {
        backgroundColor: '#FFF3E0',
        borderRadius: 8,
        padding: 10,
        marginBottom: 15,
    },
    warningText: {
        color: COLORS.warning,
        fontSize: 12,
    },
});

export default LoginScreen;
