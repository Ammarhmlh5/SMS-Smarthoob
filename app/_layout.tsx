import { useEffect, useRef } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { View, ActivityIndicator, StyleSheet, Text, Pressable } from 'react-native';
import {
  Cairo_400Regular,
  Cairo_600SemiBold,
  Cairo_700Bold,
} from '@expo-google-fonts/cairo';
import { useFrameworkReady } from '@/hooks/useFrameworkReady';
import { AuthProvider, useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { colors, fonts } from '@/constants/theme';
import { ShareIntentProvider, useShareIntentContext } from 'expo-share-intent';

SplashScreen.preventAutoHideAsync();

function RootNavigator() {
  const { session, loading, accountAccess, accessError, refreshAccess } = useAuth();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();
  const handledShareIntent = useRef(false);
  const segments = useSegments();
  const router = useRouter();

  const inAuthGroup = segments[0] === 'login';

  useEffect(() => {
    if (loading) return;
    if (!session && !inAuthGroup) {
      router.replace('/login');
    } else if (session && inAuthGroup) {
      router.replace('/');
    }
  }, [session, loading, inAuthGroup, router]);

  useEffect(() => {
    if (!hasShareIntent) {
      handledShareIntent.current = false;
      return;
    }
    if (!shareIntent.files?.length) {
      resetShareIntent();
      return;
    }
    if (session && !handledShareIntent.current) {
      handledShareIntent.current = true;
      router.replace('/direct-send');
    }
  }, [hasShareIntent, shareIntent.files, resetShareIntent, session, router]);

  if (loading) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.primary[700]} />
      </View>
    );
  }

  if (session && accountAccess?.account_status === 'suspended') {
    return (
      <View style={styles.accessBlocked}>
        <Text style={styles.accessTitle}>الحساب موقوف</Text>
        <Text style={styles.accessMessage}>
          {accountAccess.status_reason || 'تواصل مع مدير النظام لمراجعة حالة الحساب.'}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void refreshAccess();
          }}
          style={styles.accessButton}
        >
          <Text style={styles.accessButtonText}>إعادة التحقق</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void supabase.auth.signOut();
          }}
          style={styles.signOutButton}
        >
          <Text style={styles.signOutButtonText}>تسجيل الخروج</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      {session && accessError ? (
        <View style={styles.accessWarning}>
          <Text style={styles.accessWarningText}>
            تعذر تحديث حالة الحساب. تظل العمليات المحلية متاحة، لكن الإرسال يتطلب التحقق من الخادم.
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void refreshAccess();
            }}
          >
            <Text style={styles.accessWarningAction}>إعادة التحقق</Text>
          </Pressable>
        </View>
      ) : null}
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.neutral[50] } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="direct-send" />
        <Stack.Screen name="login" />
        <Stack.Screen name="+not-found" />
      </Stack>
    </View>
  );
}

export default function RootLayout() {
  useFrameworkReady();

  const [fontsLoaded, fontError] = useFonts({
    [fonts.regular]: Cairo_400Regular,
    [fonts.semibold]: Cairo_600SemiBold,
    [fonts.bold]: Cairo_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <ShareIntentProvider options={{ resetOnBackground: false }}>
      <AuthProvider>
        <RootNavigator />
        <StatusBar style="dark" />
      </AuthProvider>
    </ShareIntentProvider>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.neutral[50],
  },
  accessBlocked: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    backgroundColor: colors.neutral[50],
    gap: 14,
  },
  flex: {
    flex: 1,
  },
  accessWarning: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.warning[500] + '20',
  },
  accessWarningText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 18,
    color: colors.neutral[800],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  accessWarningAction: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    color: colors.primary[800],
  },
  accessTitle: {
    fontFamily: fonts.bold,
    fontSize: 24,
    color: colors.neutral[900],
    textAlign: 'center',
    writingDirection: 'rtl',
  },
  accessMessage: {
    maxWidth: 420,
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 24,
    color: colors.neutral[600],
    textAlign: 'center',
    writingDirection: 'rtl',
  },
  accessButton: {
    marginTop: 8,
    borderRadius: 12,
    paddingHorizontal: 22,
    paddingVertical: 12,
    backgroundColor: colors.primary[700],
  },
  accessButtonText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    color: colors.neutral[0],
  },
  signOutButton: {
    padding: 10,
  },
  signOutButtonText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    color: colors.neutral[600],
  },
});
